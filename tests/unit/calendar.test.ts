import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayKey,
  daysInRange,
  dayStart,
  gridRange,
  MAX_CALENDAR_DAYS,
  periodRange,
  stepPeriod,
} from '@shared/calendar';

describe('calendar days', () => {
  it('steps over month, year and leap-day boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('visits every day of a year once, clock changes included', () => {
    const days = daysInRange({ from: '2026-01-01', to: '2026-12-31' });
    expect(new Set(days).size).toBe(365);
    for (const day of days) expect(dayKey(dayStart(day))).toBe(day);
  });

  it('rejects anything that is not a day key', () => {
    expect(() => dayStart('yesterday')).toThrow();
  });
});

describe('calendar periods', () => {
  it('starts weeks on Monday, with Sunday last', () => {
    const week = { from: '2026-12-14', to: '2026-12-20' };
    expect(periodRange('week', '2026-12-14')).toEqual(week);
    expect(periodRange('week', '2026-12-20')).toEqual(week);
  });

  it('pads a month grid to whole weeks, within the request limit', () => {
    expect(periodRange('month', '2026-12-15')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(gridRange('month', '2026-12-15')).toEqual({ from: '2026-11-30', to: '2027-01-03' });
    for (let month = 1; month <= 12; month++) {
      const days = daysInRange(gridRange('month', `2026-${String(month).padStart(2, '0')}-10`));
      expect(days.length % 7).toBe(0);
      expect(days.length).toBeLessThanOrEqual(MAX_CALENDAR_DAYS);
    }
  });

  it('steps to the first day of a period, or to today when it is in there', () => {
    const today = '2026-12-15';
    expect(stepPeriod('month', today, 1, today)).toBe('2027-01-01');
    expect(stepPeriod('month', '2027-01-20', -1, today)).toBe(today);
    expect(stepPeriod('week', today, 1, today)).toBe('2026-12-21');
  });
});
