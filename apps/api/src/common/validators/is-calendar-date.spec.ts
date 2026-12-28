import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isCalendarDate } from './is-calendar-date';

describe('isCalendarDate', () => {
  it('accepts real days', () => {
    for (const d of ['2026-12-31', '2028-02-29']) assert.equal(isCalendarDate(d), true, d);
  });

  it('refuses days that do not exist and other ISO forms', () => {
    for (const d of ['2026-02-31', '2026-13-45', '2027-02-29', '2026-W05', '20261220', '2026-12-20T10:00:00Z', '', null, 5]) {
      assert.equal(isCalendarDate(d), false, String(d));
    }
  });
});
