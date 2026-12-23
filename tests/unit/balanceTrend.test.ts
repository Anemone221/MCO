import { describe, expect, it } from 'vitest';
import { buildBalanceTrend, TREND_DAYS } from '@main/wallet/balanceTrend';

const TODAY = '2026-12-15';

describe('buildBalanceTrend', () => {
  it('is empty without readings, and has no change on the first day', () => {
    expect(buildBalanceTrend([], TODAY)).toEqual({ days: [], today: null, month: null });
    expect(buildBalanceTrend([{ characterId: 1, day: TODAY, balance: 5 }], TODAY)).toEqual({
      days: [{ day: TODAY, totalIsk: 5 }],
      today: null,
      month: null,
    });
  });

  it('carries a balance over days without a reading', () => {
    const trend = buildBalanceTrend(
      [
        { characterId: 1, day: '2026-12-12', balance: 100 },
        { characterId: 2, day: '2026-12-12', balance: 10 },
        { characterId: 1, day: '2026-12-14', balance: 60 },
      ],
      TODAY,
    );
    expect(trend.days.map((d) => d.totalIsk)).toEqual([110, 110, 70, 70]);
    expect(trend.today).toEqual({ sinceDay: '2026-12-14', isk: 0 });
    expect(trend.month).toEqual({ sinceDay: '2026-12-12', isk: -40 });
  });

  it('counts a new character in the total but not as income', () => {
    const trend = buildBalanceTrend(
      [
        { characterId: 1, day: '2026-12-14', balance: 100 },
        { characterId: 1, day: TODAY, balance: 120 },
        { characterId: 2, day: TODAY, balance: 9_000 },
      ],
      TODAY,
    );
    expect(trend.days.at(-1)!.totalIsk).toBe(9_120);
    expect(trend.today!.isk).toBe(20);
  });

  it('opens a full window with balances read before it, and compares 30 days back', () => {
    const trend = buildBalanceTrend(
      [
        { characterId: 1, day: '2026-01-01', balance: 100 },
        { characterId: 1, day: '2026-12-01', balance: 150 },
      ],
      TODAY,
    );
    expect(trend.days).toHaveLength(TREND_DAYS);
    expect(trend.days[0]!.totalIsk).toBe(100);
    expect(trend.month).toEqual({ sinceDay: '2026-11-15', isk: 50 });
  });
});
