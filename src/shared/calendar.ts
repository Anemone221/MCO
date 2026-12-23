/**
 * Day arithmetic for the Dashboard's skill calendar. Days are `YYYY-MM-DD` keys
 * in the machine's *local* time zone, like every other time the app shows.
 * Shared because the renderer lays the grid out and the main process buckets
 * into it: one definition of "a day" keeps the two from disagreeing at midnight.
 *
 * All steps go through `new Date(y, m, d)`, never `+ 24h`, so the 23- and
 * 25-hour days around a clock change still count as one day each.
 */

export type CalendarView = 'day' | 'week' | 'month';

/** An inclusive span of days. */
export interface DayRange {
  from: string;
  to: string;
}

/** Most days one calendar request may span: a month grid is at most 6 weeks. */
export const MAX_CALENDAR_DAYS = 42;

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The local day a moment falls on. */
export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Local midnight at the start of a day. Throws on anything but a day key. */
export function dayStart(day: string): Date {
  const match = DAY_KEY.exec(day);
  if (!match) throw new Error(`Not a calendar day: ${day}`);
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

export function addDays(day: string, count: number): string {
  const date = dayStart(day);
  return dayKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() + count));
}

/** The day, Monday-first week, or calendar month that contains `day`. */
export function periodRange(view: CalendarView, day: string): DayRange {
  if (view === 'day') return { from: day, to: day };
  const date = dayStart(day);
  if (view === 'week') {
    const from = addDays(day, -((date.getDay() + 6) % 7));
    return { from, to: addDays(from, 6) };
  }
  return {
    from: dayKey(new Date(date.getFullYear(), date.getMonth(), 1)),
    to: dayKey(new Date(date.getFullYear(), date.getMonth() + 1, 0)),
  };
}

/** The days drawn for a period: a month is padded out to whole weeks. */
export function gridRange(view: CalendarView, day: string): DayRange {
  const period = periodRange(view, day);
  if (view !== 'month') return period;
  return { from: periodRange('week', period.from).from, to: periodRange('week', period.to).to };
}

/** Every day of a range, in order. */
export function daysInRange({ from, to }: DayRange): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

/**
 * The day to select after stepping one period back or forward: today when the
 * new period contains it, otherwise the period's first day.
 */
export function stepPeriod(
  view: CalendarView,
  day: string,
  direction: -1 | 1,
  today: string,
): string {
  const { from, to } = periodRange(view, day);
  const next = periodRange(view, direction === 1 ? addDays(to, 1) : addDays(from, -1));
  return next.from <= today && today <= next.to ? today : next.from;
}
