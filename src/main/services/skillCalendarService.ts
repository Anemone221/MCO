import type { SkillCalendarDay, SkillCalendarDayDetail } from '@shared/types';
import { addDays, dayKey, dayStart, MAX_CALENDAR_DAYS } from '@shared/calendar';
import {
  countQueueFinishes,
  listQueueFinishDetails,
  listQueueFinishes,
  type FinishWindow,
} from '../db/repositories/skills';

/**
 * A moment in the form ESI writes `finish_date` (whole seconds, `Z`), so the
 * stored text compares correctly: `…:00Z` sorts *after* `…:00.000Z`.
 */
function esiTimestamp(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

/**
 * The stored-date window for a span of local days, clipped to what is still to
 * come. ESI keeps finished entries in a queue until the player edits it, so a
 * past day could only ever show an arbitrary subset of what finished on it.
 */
function finishWindow(from: string, to: string, now: number): FinishWindow {
  const nextSecond = (Math.floor(now / 1000) + 1) * 1000;
  return {
    from: esiTimestamp(Math.max(dayStart(from).getTime(), nextSecond)),
    before: esiTimestamp(dayStart(addDays(to, 1)).getTime()),
  };
}

/**
 * How many skills finish on each local day from `from` to `to` (inclusive).
 * Days with nothing on them are left out. Counts only: 90 characters with full
 * queues hold thousands of entries, and the grid needs none of them — the
 * entries of one day come from {@link buildSkillCalendarDay} when it is opened.
 */
export function buildSkillCalendar(
  from: string,
  to: string,
  now: number = Date.now(),
): SkillCalendarDay[] {
  if (to < from || to > addDays(from, MAX_CALENDAR_DAYS - 1)) {
    throw new Error(`Calendar range must be 1 to ${MAX_CALENDAR_DAYS} days`);
  }
  const days = new Map<string, { skills: number; characters: Set<number> }>();
  for (const finish of listQueueFinishes(finishWindow(from, to, now))) {
    const key = dayKey(new Date(finish.finishDate));
    let day = days.get(key);
    if (!day) {
      day = { skills: 0, characters: new Set() };
      days.set(key, day);
    }
    day.skills += 1;
    day.characters.add(finish.characterId);
  }
  return [...days].map(([day, { skills, characters }]) => ({
    day,
    skillCount: skills,
    characterCount: characters.size,
  }));
}

/** The first `limit` skills still to finish on one local day, soonest first. */
export function buildSkillCalendarDay(
  day: string,
  limit: number,
  now: number = Date.now(),
): SkillCalendarDayDetail {
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`Invalid limit: ${limit}`);
  const window = finishWindow(day, day, now);
  return { day, total: countQueueFinishes(window), entries: listQueueFinishDetails(window, limit) };
}
