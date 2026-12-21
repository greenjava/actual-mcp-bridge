import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDuplicatePayees, normalizePayeeName } from '../src/actual/payees.js';

test('normalizePayeeName applies generic normalization without locale-specific words', () => {
  assert.equal(
    normalizePayeeName('ACHAT CB CAFE EXAMPLE 05.10.26 CARTE NUMERO   309  '),
    'ACHAT CB CAFE EXAMPLE CARTE NUMERO 309',
  );
  assert.equal(normalizePayeeName('achat cb café-example 12.11.2026'), 'ACHAT CB CAFE EXAMPLE');
  assert.equal(normalizePayeeName('PAYPAL *EXAMPLE 01.01.2026 EUR'), 'PAYPAL EXAMPLE');
  assert.equal(normalizePayeeName('PAYPAL .EXAMPLE 123456'), 'PAYPAL EXAMPLE');
  assert.equal(normalizePayeeName('A.C.A. 17.02.24'), 'A C A');
  assert.equal(
    normalizePayeeName('Payment ACME GmbH 2026-01-05 CARD NUMBER 1234 USD', {
      ignoreWords: ['card number'],
    }),
    'PAYMENT ACME GMBH',
  );
  assert.equal(normalizePayeeName('123456'), '');
});

test('normalizePayeeName supports configurable ignore words and strip flags', () => {
  assert.equal(
    normalizePayeeName('ACHAT CB CAFE EXAMPLE 05.10.26 CARTE NUMERO 309', {
      ignoreWords: ['carte numero', '309'],
    }),
    'ACHAT CB CAFE EXAMPLE',
  );
  assert.equal(
    normalizePayeeName('PAYMENT SHOP 2026-01-05 123456 EUR', {
      stripDates: false,
      stripLongNumbers: false,
      stripCurrencyCodes: false,
    }),
    'PAYMENT SHOP 2026 01 05 123456 EUR',
  );
});

test('findDuplicatePayees groups normalized names, excludes transfers and suggests the most used payee', () => {
  const payees = [
    { id: 'cafe-1', name: 'ACHAT CB CAFE EXAMPLE 05.10.26' },
    { id: 'cafe-2', name: 'ACHAT CB CAFE EXAMPLE 22.11.26 CARTE NUMERO 309' },
    { id: 'cafe-3', name: 'achat cb café-example 07.12.25' },
    { id: 'paypal-1', name: 'PAYPAL *EXAMPLE 05.10.26' },
    { id: 'paypal-2', name: 'PAYPAL .EXAMPLE 12.11.26' },
    { id: 'unique', name: 'Unique Merchant' },
    { id: 'transfer-1', name: 'Transfer: Checking', transfer_acct: 'acct-1' },
    { id: 'transfer-2', name: 'Transfer: Savings', transfer_acct: 'acct-2' },
  ];
  const counts = new Map([
    ['cafe-1', 2],
    ['cafe-2', 15],
    ['cafe-3', 1],
    ['paypal-1', 4],
    ['paypal-2', 2],
    ['unique', 10],
  ]);

  const groups = findDuplicatePayees(payees, counts, {
    ignoreWords: ['carte numero', '309'],
  });
  assert.equal(groups.length, 2);

  assert.equal(groups[0]?.normalized_name, 'ACHAT CB CAFE EXAMPLE');
  assert.equal(groups[0]?.suggested_target_id, 'cafe-2');
  assert.equal(groups[0]?.suggested_target_name, 'ACHAT CB CAFE EXAMPLE 22.11.26 CARTE NUMERO 309');
  assert.equal(groups[0]?.total_transactions, 18);
  assert.equal(groups[0]?.payees.length, 3);

  assert.equal(groups[1]?.normalized_name, 'PAYPAL EXAMPLE');
  assert.equal(groups[1]?.suggested_target_id, 'paypal-1');
  assert.equal(groups[1]?.total_transactions, 6);
  assert.equal(groups[1]?.payees.length, 2);
});

test('findDuplicatePayees ignores empty normalized names and singletons', () => {
  const groups = findDuplicatePayees(
    [
      { id: '1', name: '123456' },
      { id: '2', name: '999' },
      { id: '3', name: 'Only Once 01.01.26' },
    ],
    new Map(),
  );
  assert.deepEqual(groups, []);
});
