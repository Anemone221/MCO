import type { WalletTrend, WalletTrendChange, WalletTrendDay } from '@shared/types';

/** One character's last balance reading of a UTC day. */
export interface BalanceReading {
  characterId: number;
  day: string;
  balance: number;
}

/** How far back the Dashboard's trend looks. */
export const TREND_DAYS = 90;
const MONTH_DAYS = 30;

/** `day` moved by `count` days, in UTC like the stored days. */
export function shiftUtcDay(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Daily fleet totals up to `today`. A character that didn't sync on a day keeps
 * its last known balance, so a closed app or an expired login reads as flat
 * rather than as ISK vanishing. `readings` must be in day order and may start
 * before the window; those only supply the opening balances.
 */
export function buildBalanceTrend(readings: readonly BalanceReading[], today: string): WalletTrend {
  const first = readings[0];
  if (!first) return { days: [], today: null, month: null };

  const earliest = shiftUtcDay(today, -(TREND_DAYS - 1));
  const start = first.day > earliest ? first.day : earliest;
  const monthAgo = shiftUtcDay(today, -MONTH_DAYS);
  const monthBase = monthAgo > start ? monthAgo : start;
  const yesterday = shiftUtcDay(today, -1);

  const balances = new Map<number, number>();
  const snapshots = new Map<string, Map<number, number>>();
  const days: WalletTrendDay[] = [];
  let next = 0;
  for (let day = start; day <= today; day = shiftUtcDay(day, 1)) {
    for (; next < readings.length && readings[next]!.day <= day; next += 1) {
      balances.set(readings[next]!.characterId, readings[next]!.balance);
    }
    let totalIsk = 0;
    for (const balance of balances.values()) totalIsk += balance;
    days.push({ day, totalIsk });
    if (day === yesterday || day === monthBase) snapshots.set(day, new Map(balances));
  }

  const changeSince = (sinceDay: string): WalletTrendChange | null => {
    const before = snapshots.get(sinceDay);
    if (!before || sinceDay >= today) return null;
    let isk = 0;
    for (const [characterId, balance] of before) isk += (balances.get(characterId) ?? 0) - balance;
    return { sinceDay, isk };
  };

  return { days, today: changeSince(yesterday), month: changeSince(monthBase) };
}
