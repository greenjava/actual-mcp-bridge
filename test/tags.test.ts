import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addTagsToNotes,
  normalizeTagName,
  parseTags,
  removeTagsFromNotes,
  renameTagInNotes,
} from '../src/actual/tags.js';

test('parseTags extracts #hashtags and ignores escaped ##', () => {
  assert.deepEqual(parseTags('Groceries #food and #holidays2026'), [
    'food',
    'holidays2026',
  ]);
  assert.deepEqual(parseTags('##not-a-tag #real'), ['real']);
  assert.deepEqual(parseTags('#double #double'), ['double']);
  assert.deepEqual(parseTags(null), []);
  assert.deepEqual(parseTags(''), []);
});

test('normalizeTagName strips leading # and rejects spaces or #', () => {
  assert.equal(normalizeTagName('#loan-mortgage'), 'loan-mortgage');
  assert.equal(normalizeTagName('  savings  '), 'savings');
  assert.throws(() => normalizeTagName('two words'));
  assert.throws(() => normalizeTagName('#'));
  assert.throws(() => normalizeTagName('bad#tag'));
});

test('addTagsToNotes preserves existing notes and avoids duplicates', () => {
  assert.equal(addTagsToNotes('March rent', ['housing']), 'March rent #housing');
  assert.equal(addTagsToNotes('Rent #housing', ['housing']), 'Rent #housing');
  assert.equal(addTagsToNotes('', ['a', 'b']), '#a #b');
  assert.equal(addTagsToNotes('Note', ['#a', 'b']), 'Note #a #b');
});

test('removeTagsFromNotes removes only the requested tags', () => {
  assert.equal(removeTagsFromNotes('Rent #housing #unpaid', ['housing']), 'Rent #unpaid');
  assert.equal(removeTagsFromNotes('#a #b', ['a', 'b']), '');
  assert.equal(removeTagsFromNotes('##housing #housing', ['housing']), '##housing');
  assert.equal(removeTagsFromNotes('no tags here', ['x']), 'no tags here');
});

test('renameTagInNotes rewrites exact hashtags only', () => {
  assert.equal(
    renameTagInNotes('Loan #loan-mortgage 2026', 'loan-mortgage', 'mortgage'),
    'Loan #mortgage 2026',
  );
  assert.equal(
    renameTagInNotes('##loan-mortgage #loan-mortgage', 'loan-mortgage', 'mortgage'),
    '##loan-mortgage #mortgage',
  );
});
