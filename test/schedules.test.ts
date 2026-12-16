import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildScheduleDate } from '../src/tools/schedules.js';

test('buildScheduleDate supports one-off and monthly recurrences', () => {
  assert.equal(buildScheduleDate({ start_date: '2026-02-05', frequency: 'once' }), '2026-02-05');
  assert.deepEqual(buildScheduleDate({ start_date: '2026-02-05', frequency: 'monthly' }), {
    frequency: 'monthly',
    interval: 1,
    start: '2026-02-05',
    endMode: 'never',
  });
});

test('buildScheduleDate validates end conditions and dates', () => {
  assert.throws(
    () =>
      buildScheduleDate({
        start_date: '2026-02-05',
        end_mode: 'after_n_occurrences',
      }),
    /end_occurrences/,
  );
  assert.throws(
    () => buildScheduleDate({ start_date: '2026-02-05', end_mode: 'on_date' }),
    /end_date/,
  );
  assert.throws(() => buildScheduleDate({ start_date: '2026-02-30' }), /valid calendar date/);

  assert.deepEqual(
    buildScheduleDate({
      start_date: '2026-02-05',
      frequency: 'monthly',
      end_mode: 'after_n_occurrences',
      end_occurrences: 24,
    }),
    {
      frequency: 'monthly',
      interval: 1,
      start: '2026-02-05',
      endMode: 'after_n_occurrences',
      endOccurrences: 24,
    },
  );
});
