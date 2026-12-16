import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addMonths,
  amountToCents,
  buildLookupContext,
  centsToAmount,
  flattenTransactions,
  formatTransaction,
  startOfMonthsAgo,
  sumAccountBalanceCents,
} from '../src/actual/format.js';

test('amount helpers convert between currency units and integer cents', () => {
  assert.equal(amountToCents(12.34), 1234);
  assert.equal(amountToCents(-0.05), -5);
  assert.equal(centsToAmount(1234), 12.34);
  assert.equal(centsToAmount(0), 0);
});

test('flattenTransactions expands split children and keeps parent id', () => {
  const transactions = [
    {
      id: 'parent',
      account: 'acct',
      date: '2026-01-10',
      amount: -1000,
      subtransactions: [
        { id: 'child1', account: 'acct', date: '2026-01-10', amount: -600, category: 'cat1' },
        { id: 'child2', account: 'acct', date: '2026-01-10', amount: -400, category: 'cat2' },
      ],
    },
    {
      id: 'simple',
      account: 'acct',
      date: '2026-01-11',
      amount: 2000,
    },
  ];
  const flat = flattenTransactions(transactions, 'acct');
  assert.equal(flat.length, 3);
  assert.equal(flat[0]?.id, 'child1');
  assert.equal(flat[0]?.parent_id, 'parent');
  assert.equal(flat[0]?.is_child, true);
  assert.equal(flat[2]?.id, 'simple');
});

test('formatTransaction resolves names and tags', () => {
  const context = buildLookupContext(
    [{ id: 'acct', name: 'Compte courant' }],
    [
      { id: 'cat', name: 'Courses', group_id: 'grp', is_income: false, hidden: false },
    ],
    [{ id: 'grp', name: 'Vie courante', is_income: false, hidden: false }],
    [{ id: 'payee', name: 'Carrefour' }],
    [{ id: 'tag', tag: 'alimentation', color: null, description: null }],
  );
  const formatted = formatTransaction(
    {
      id: 'tx',
      account: 'acct',
      date: '2026-01-10',
      amount: -2590,
      category: 'cat',
      payee: 'payee',
      notes: 'Courses #alimentation',
      cleared: true,
    },
    context,
  );
  assert.equal(formatted.account, 'Compte courant');
  assert.equal(formatted.payee, 'Carrefour');
  assert.equal(formatted.category, 'Courses');
  assert.equal(formatted.amount, -25.9);
  assert.deepEqual(formatted.tags, ['alimentation']);
});

test('sumAccountBalanceCents includes every transaction and expands splits', () => {
  const transactions = [
    { id: '1', account: 'acct', date: '2026-01-01', amount: 5000 },
    { id: '2', account: 'acct', date: '2026-01-02', amount: -1200 },
    { id: '3', account: 'acct', date: '2026-12-17', amount: 155716 },
    {
      id: '4',
      account: 'acct',
      date: '2026-01-03',
      amount: -1000,
      subtransactions: [
        { id: '4a', account: 'acct', date: '2026-01-03', amount: -600 },
        { id: '4b', account: 'acct', date: '2026-01-03', amount: -400 },
      ],
    },
  ];
  assert.equal(sumAccountBalanceCents(transactions, 'acct'), 158516);
});

test('date helpers handle month boundaries', () => {
  assert.equal(addMonths('2026-01-15', 2), '2026-03-15');
  assert.equal(addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(startOfMonthsAgo(0, new Date(2026, 10, 15)), '2026-11-01');
  assert.equal(startOfMonthsAgo(2, new Date(2026, 10, 15)), '2026-09-01');
});
