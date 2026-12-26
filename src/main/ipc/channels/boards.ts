import { IpcChannel } from '@shared/ipc';
import { buildLocationBoard } from '../../services/locationService';
import { buildNearestBoard } from '../../services/proximityService';
import { buildDashboardSummary } from '../../services/dashboardService';
import { buildAttention } from '../../services/attentionService';
import { buildTimeline } from '../../services/timelineService';
import { buildWalletTrend } from '../../services/walletTrendService';
import { buildSkillCalendar, buildSkillCalendarDay } from '../../services/skillCalendarService';
import { buildWalletSummary } from '../../services/walletService';
import { buildMiningSummary } from '../../services/miningService';
import { buildMercenaryBoard } from '../../services/mercenaryService';
import { handle } from '../handle';

/**
 * Pages whose entire IPC surface is reading a board: they share a file rather
 * than taking one each. When a board grows a mutation — a filter the main
 * process has to persist, an action on a row — give it its own module and move
 * its reads across with it.
 */
export function registerBoardChannels(): void {
  handle(IpcChannel.locationBoard, () => buildLocationBoard());
  handle(
    IpcChannel.locationNearest,
    (_event, solarSystemId: number, includeJumpClones: boolean | null) =>
      buildNearestBoard(solarSystemId, includeJumpClones === true),
  );
  handle(IpcChannel.dashboardSummary, () => buildDashboardSummary());
  handle(IpcChannel.dashboardSkillCalendar, (_event, from: string, to: string) =>
    buildSkillCalendar(from, to),
  );
  handle(IpcChannel.dashboardSkillCalendarDay, (_event, day: string, limit: number) =>
    buildSkillCalendarDay(day, limit),
  );
  handle(IpcChannel.dashboardAttention, () => buildAttention());
  handle(IpcChannel.dashboardTimeline, () => buildTimeline());
  handle(IpcChannel.dashboardWalletTrend, () => buildWalletTrend());
  handle(IpcChannel.walletSummary, () => buildWalletSummary());
  handle(IpcChannel.miningSummary, (_event, days: number | null) => buildMiningSummary(days));
  handle(IpcChannel.mercenaryBoard, () => buildMercenaryBoard());
}
