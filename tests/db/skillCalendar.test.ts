import { describe, expect, it } from 'vitest';
import { ensureCharacter } from '@main/db/repositories/characters';
import { replaceQueue, type QueueRow } from '@main/db/repositories/skills';
import { buildSkillCalendar, buildSkillCalendarDay } from '@main/services/skillCalendarService';
import { useFreshProfile } from './support/profile';

const ALICE = 90000001;
const BOB = 90000002;

/** Local time on a December 2026 day, written the way ESI writes dates. */
function at(day: number, hour: number, minute = 0): string {
  return `${new Date(2026, 11, day, hour, minute).toISOString().slice(0, 19)}Z`;
}

function queue(...finishDates: Array<string | null>): QueueRow[] {
  return finishDates.map((finishDate, position) => ({
    position,
    skillTypeId: 3300,
    finishLevel: 5,
    startDate: null,
    finishDate,
  }));
}

const NOW = new Date(2026, 11, 15, 12, 0).getTime();

describe('skill calendar', () => {
  useFreshProfile();

  it('counts skills and distinct characters per local day, unfinished only', () => {
    ensureCharacter(ALICE, 'Alice');
    ensureCharacter(BOB, 'Bob');
    // Finished, finishing this instant, today, both edges of the 16th, paused.
    replaceQueue(ALICE, queue(at(14, 9), at(15, 12), at(15, 13), at(16, 0), at(16, 23, 59), null));
    replaceQueue(BOB, queue(at(16, 8), at(17, 0)));

    expect(buildSkillCalendar('2026-12-14', '2026-12-16', NOW)).toEqual([
      { day: '2026-12-15', skillCount: 1, characterCount: 1 },
      { day: '2026-12-16', skillCount: 3, characterCount: 2 },
    ]);
  });

  it('lists one day soonest first, capped, with the full total', () => {
    ensureCharacter(ALICE, 'Alice');
    ensureCharacter(BOB, 'Bob');
    replaceQueue(ALICE, queue(at(16, 0), at(16, 23, 59)));
    replaceQueue(BOB, queue(at(16, 8), at(17, 0)));

    const detail = buildSkillCalendarDay('2026-12-16', 2, NOW);

    expect(detail.total).toBe(3);
    expect(detail.entries.map((e) => [e.characterName, e.finishDate])).toEqual([
      ['Alice', at(16, 0)],
      ['Bob', at(16, 8)],
    ]);
    // No SDE in this profile: the skill is still listed, without a name.
    expect(detail.entries[0]!.skillName).toBeNull();
  });

  it('refuses a range wider than a month grid', () => {
    expect(() => buildSkillCalendar('2026-01-01', '2026-12-31', NOW)).toThrow();
    expect(() => buildSkillCalendar('2026-12-16', '2026-12-15', NOW)).toThrow();
  });

  it('stays quick with 100 full queues', () => {
    for (let c = 0; c < 100; c++) {
      ensureCharacter(ALICE + c, `Pilot ${c}`);
      replaceQueue(
        ALICE + c,
        queue(...Array.from({ length: 150 }, (_, i) => at(15 + (i % 17), 13, i % 60))),
      );
    }
    const started = performance.now();
    const days = buildSkillCalendar('2026-11-30', '2027-01-03', NOW);
    const detail = buildSkillCalendarDay('2026-12-20', 100, NOW);
    const elapsed = performance.now() - started;

    expect(days.reduce((sum, d) => sum + d.skillCount, 0)).toBe(15_000);
    expect(detail.entries).toHaveLength(100);
    console.log(`15,000 queue entries: ${elapsed.toFixed(1)} ms`);
    // Generous for a loaded CI machine; guards against a query per day or row.
    expect(elapsed).toBeLessThan(1000);
  });
});
