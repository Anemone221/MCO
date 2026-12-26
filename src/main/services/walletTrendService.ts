import type { WalletTrend } from '@shared/types';
import { listWalletHistory } from '../db/repositories/characterWallet';
import { buildBalanceTrend, shiftUtcDay, TREND_DAYS } from '../wallet/balanceTrend';

/** Total wallet ISK by day, from the balances past syncs stored. No ESI calls. */
export function buildWalletTrend(now: Date = new Date()): WalletTrend {
  const today = now.toISOString().slice(0, 10);
  return buildBalanceTrend(listWalletHistory(shiftUtcDay(today, -(TREND_DAYS - 1))), today);
}
