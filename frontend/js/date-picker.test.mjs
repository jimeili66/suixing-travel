import test from 'node:test';
import assert from 'node:assert/strict';

import { buildCalendarMonth, formatISODate, parseISODate } from './date-picker.js';

test('parseISODate validates calendar dates including leap years', () => {
  assert.deepEqual(parseISODate('2026-12-03'), { year: 2026, month: 12, day: 3 });
  assert.deepEqual(parseISODate('2024-02-29'), { year: 2024, month: 2, day: 29 });
  assert.equal(parseISODate('2026-02-29'), null);
  assert.equal(parseISODate('2026-02-30'), null);
  assert.equal(parseISODate('2026-13-01'), null);
  assert.equal(parseISODate('not-a-date'), null);
});

test('formatISODate zero-pads month and day', () => {
  assert.equal(formatISODate(2026, 4, 7), '2026-04-07');
  assert.equal(formatISODate(2026, 12, 25), '2026-12-25');
});

test('buildCalendarMonth generates 42 cells with min/max, today, and selected flags', () => {
  const month = buildCalendarMonth(2026, 12, {
    selected: '2026-12-03',
    min: '2026-12-02',
    max: '2026-12-20',
    today: '2026-12-02',
  });
  assert.equal(month.label, '2026年 12月');
  assert.equal(month.cells.length, 42);
  // Dec 1, 2026 is Tuesday -> index 0 (Sun Nov 29), index 1 (Mon Nov 30), index 2 (Tue Dec 1)
  assert.equal(month.cells[0].iso, '2026-11-29');
  assert.equal(month.cells[0].inMonth, false);
  assert.equal(month.cells[0].disabled, true);

  const dec1 = month.cells.find(cell => cell.iso === '2026-12-01');
  assert.equal(dec1.inMonth, true);
  assert.equal(dec1.disabled, true);

  const dec2 = month.cells.find(cell => cell.iso === '2026-12-02');
  assert.equal(dec2.isToday, true);
  assert.equal(dec2.disabled, false);
  assert.equal(dec2.isSelected, false);

  const dec3 = month.cells.find(cell => cell.iso === '2026-12-03');
  assert.equal(dec3.isSelected, true);
  assert.equal(dec3.disabled, false);

  const dec21 = month.cells.find(cell => cell.iso === '2026-12-21');
  assert.equal(dec21.disabled, true);
});
