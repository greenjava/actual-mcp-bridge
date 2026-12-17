import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeText,
  parseAmount,
  parseDateValue,
  parseImportContent,
} from '../src/importers/parse.js';

const lbpCsv = [
  'Numéro Compte   ;0319682R036',
  'Type         ;CCP',
  'Compte tenu en  ;euros',
  'Date            ;17/12/2026',
  'Solde (EUROS)   ;2244,49',
  '',
  'Date;Libellé;Montant(EUROS)',
  '16/12/2026;"ACHAT CB Too Good To Go 15.12.26 CARTE NUMERO                309  ";-3,49',
  '14/12/2026;"ACHAT CB MAGASIN U      12.12.26 CARTE NUMERO                309  ";-174,73',
].join('\r\n');

const lbpTsv = [
  'Numéro Compte\t0319682R036',
  'Type\tCCP',
  'Date\t17/12/2026',
  '',
  'Date\tLibellé\tMontant(EUROS)',
  '15/12/2026\t"ACHAT CB BOULANGERIE PA 14.12.26 CARTE NUMERO   309  "\t-3,10',
].join('\r\n');

const ofxSample = [
  'OFXHEADER:100',
  'DATA:OFXSGML',
  'CHARSET:1252',
  '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>',
  '<STMTTRN><TRNTYPE>POS<DTPOSTED>20261216120000[0:GMT]<TRNAMT>-3.49<FITID>PV0F_NLLTX<NAME>ACHAT CB Cafe &amp; Co<MEMO>Card 309</STMTTRN>',
  '<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261215<TRNAMT>100.00<FITID>ABC123<NAME>VIR SEPA</STMTTRN>',
  '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
].join('\r\n');

test('parseImportContent parses a La Banque Postale-like CSV with preamble', () => {
  const result = parseImportContent(lbpCsv, {}, 'statement.csv');
  assert.equal(result.format, 'csv');
  assert.deepEqual(result.errors, []);
  assert.equal(result.transactions.length, 2);
  assert.deepEqual(result.transactions[0], {
    date: '2026-12-16',
    amount: -3.49,
    payee: 'ACHAT CB Too Good To Go 15.12.26 CARTE NUMERO 309',
  });
  assert.equal(result.transactions[1]?.amount, -174.73);
});

test('parseImportContent parses TSV with tab delimiter and preamble', () => {
  const result = parseImportContent(lbpTsv, {}, 'statement.tsv');
  assert.equal(result.format, 'tsv');
  assert.deepEqual(result.errors, []);
  assert.equal(result.transactions.length, 1);
  assert.equal(result.transactions[0]?.amount, -3.1);
  assert.equal(result.transactions[0]?.date, '2026-12-15');
});

test('parseImportContent handles generic comma CSV with quoted comma', () => {
  const csv = [
    'Date,Description,Amount',
    '2026-01-05,"Coffee, shop",12.50',
    '2026-01-06,Salary,1000.00',
  ].join('\n');
  const result = parseImportContent(csv, {}, 'generic.csv');
  assert.deepEqual(result.errors, []);
  assert.equal(result.transactions.length, 2);
  assert.equal(result.transactions[0]?.payee, 'Coffee, shop');
  assert.equal(result.transactions[0]?.amount, 12.5);
  assert.equal(result.transactions[1]?.amount, 1000);
});

test('parseImportContent supports debit/credit columns', () => {
  const csv = [
    'Date;Libellé;Débit;Crédit',
    '05/01/2026;Boulangerie;10,00;',
    '06/01/2026;Salaire;;1500,00',
  ].join('\n');
  const result = parseImportContent(csv, {}, 'debit-credit.csv');
  assert.deepEqual(result.errors, []);
  assert.equal(result.transactions[0]?.amount, -10);
  assert.equal(result.transactions[1]?.amount, 1500);
});

test('parseImportContent supports headerless rows with explicit column mapping', () => {
  const result = parseImportContent(
    '2026-01-05;Test payee;-1,50\n2026-01-06;Other;2.25',
    {
      format: 'csv',
      delimiter: ';',
      header_row: 0,
      columns: { date: 0, payee: 1, amount: 2 },
    },
    'noheader.csv',
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.transactions.length, 2);
  assert.equal(result.transactions[0]?.amount, -1.5);
  assert.equal(result.transactions[1]?.amount, 2.25);
});

test('parseImportContent reports invalid rows with row numbers', () => {
  const csv = [
    'Date;Libellé;Montant(EUROS)',
    '31/02/2026;Bad date;-1,00',
    '05/01/2026;Bad amount;abc',
    '06/01/2026;Good;-2,00',
  ].join('\n');
  const result = parseImportContent(csv, {}, 'invalid.csv');
  assert.equal(result.transactions.length, 1);
  assert.equal(result.errors.length, 2);
  assert.equal(result.errors[0]?.row, 2);
  assert.equal(result.errors[1]?.row, 3);
});

test('parseImportContent parses OFX SGML transactions', () => {
  const result = parseImportContent(ofxSample, {}, 'statement.ofx');
  assert.equal(result.format, 'ofx');
  assert.deepEqual(result.errors, []);
  assert.equal(result.transactions.length, 2);
  assert.deepEqual(result.transactions[0], {
    date: '2026-12-16',
    amount: -3.49,
    payee: 'ACHAT CB Cafe & Co',
    notes: 'Card 309',
    imported_id: 'PV0F_NLLTX',
  });
  assert.deepEqual(result.transactions[1], {
    date: '2026-12-15',
    amount: 100,
    payee: 'VIR SEPA',
    imported_id: 'ABC123',
  });
});

test('parseAmount handles separators, signs and parentheses', () => {
  assert.equal(parseAmount('-3,49'), -3.49);
  assert.equal(parseAmount('1.234,56'), 1234.56);
  assert.equal(parseAmount('1,234.56'), 1234.56);
  assert.equal(parseAmount('(12,50)'), -12.5);
  assert.equal(parseAmount('1 234,50 €'), 1234.5);
  assert.equal(parseAmount('12.34', '.'), 12.34);
  assert.equal(parseAmount('1.234', ','), 1234);
  assert.equal(typeof parseAmount('abc'), 'object');
});

test('parseDateValue handles common formats and rejects invalid dates', () => {
  assert.equal(parseDateValue('16/12/2026'), '2026-12-16');
  assert.equal(parseDateValue('12/16/2026', 'MM/DD/YYYY'), '2026-12-16');
  assert.equal(parseDateValue('20261216'), '2026-12-16');
  assert.equal(parseDateValue('16-12-2026', 'DD-MM-YYYY'), '2026-12-16');
  assert.equal(parseDateValue('2026-12-16T10:00:00', 'YYYY-MM-DD'), '2026-12-16');
  assert.equal(typeof parseDateValue('31/02/2026'), 'object');
});

test('decodeText falls back to windows-1252 when bytes are not UTF-8', () => {
  const buffer = Uint8Array.from([0x4c, 0x69, 0x62, 0x65, 0x6c, 0x6c, 0xe9]);
  const decoded = decodeText(buffer);
  assert.equal(decoded.text, 'Libellé');
  assert.equal(decoded.encoding, 'windows-1252');
});
