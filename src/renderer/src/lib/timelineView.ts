import { addDays, type CalendarView, dayKey, dayStart } from '@shared/calendar';
import type { TimelineEvent, TimelineEventKind } from '@shared/types';

/**
 * Layout of the Dashboard timeline: which events a window shows, where each bar
 * sits, and what is folded away. Pure, so it is tested without a DOM.
 */

export type TimelineLaneId = 'queue' | 'fatigue' | 'clone-jump' | 'den';

export const TIMELINE_LANES: ReadonlyArray<{
  id: TimelineLaneId;
  label: string;
  /** What one running event is, after a count: "71 training". */
  running: string;
}> = [
  { id: 'queue', label: 'Skill queues', running: 'training' },
  { id: 'fatigue', label: 'Jump fatigue', running: 'fatigued' },
  { id: 'clone-jump', label: 'Clone jumps', running: 'on cooldown' },
  { id: 'den', label: 'Mercenary Dens', running: 'on a timer' },
];

const LANE_OF: Record<TimelineEventKind, TimelineLaneId> = {
  queue: 'queue',
  fatigue: 'fatigue',
  'clone-jump': 'clone-jump',
  'den-reinforced': 'den',
  'den-operation': 'den',
};

/** Days each view spans, today included. */
export const TIMELINE_DAYS: Record<CalendarView, number> = { day: 1, week: 7, month: 30 };

/** Bars a lane shows before the rest fold into one line. */
export const LANE_BARS = 3;

/** The time on screen, in epoch milliseconds; `end` is exclusive. */
export interface TimelineSpan {
  start: number;
  end: number;
}

/**
 * Today's local midnight onwards. Not the calendar week: everything here lies
 * ahead, and a Monday-first week would be empty by Sunday.
 */
export function timelineSpan(view: CalendarView, now: number): TimelineSpan {
  const today = dayKey(new Date(now));
  return {
    start: dayStart(today).getTime(),
    end: dayStart(addDays(today, TIMELINE_DAYS[view])).getTime(),
  };
}

/** Where a moment falls in the span, 0-100, clamped to its edges. */
export function timelinePercent(time: number, { start, end }: TimelineSpan): number {
  return Math.min(100, Math.max(0, ((time - start) / (end - start)) * 100));
}

export interface TimelineTick {
  time: number;
  percent: number;
}

/** Column starts: every six hours, every day, or every fifth day. */
export function timelineTicks(view: CalendarView, span: TimelineSpan): TimelineTick[] {
  const first = new Date(span.start);
  const days = view === 'month' ? 5 : view === 'week' ? 1 : 0;
  const hours = view === 'day' ? 6 : 0;
  const ticks: TimelineTick[] = [];
  for (let i = 0; ; i += 1) {
    const time = new Date(
      first.getFullYear(),
      first.getMonth(),
      first.getDate() + i * days,
      i * hours,
    ).getTime();
    if (time >= span.end) return ticks;
    ticks.push({ time, percent: timelinePercent(time, span) });
  }
}

export interface TimelineBar {
  event: TimelineEvent;
  left: number;
  width: number;
}

export interface TimelineLane {
  id: TimelineLaneId;
  /** Events running now, whenever they end. */
  running: number;
  /** Those that end inside the span; only these can have a bar. */
  ending: number;
  /** Soonest to end first. */
  bars: TimelineBar[];
  /** Ending inside the span but folded away, and when the last of them does. */
  hidden: number;
  hiddenUntil: string | null;
}

/** Every lane in display order, empty ones included. */
export function layoutTimeline(
  events: readonly TimelineEvent[],
  span: TimelineSpan,
  now: number,
  expanded: ReadonlySet<TimelineLaneId> = new Set(),
): TimelineLane[] {
  return TIMELINE_LANES.map(({ id }) => {
    const running = events.filter((e) => LANE_OF[e.kind] === id && Date.parse(e.end) > now);
    const ending = running
      .filter((e) => Date.parse(e.end) < span.end)
      .sort(
        (a, b) =>
          Date.parse(a.end) - Date.parse(b.end) || a.characterName.localeCompare(b.characterName),
      );
    const shown = expanded.has(id) ? ending : ending.slice(0, LANE_BARS);
    return {
      id,
      running: running.length,
      ending: ending.length,
      bars: shown.map((event) => {
        const started = event.start === null ? NaN : Date.parse(event.start);
        const left = timelinePercent(Number.isNaN(started) ? now : started, span);
        return { event, left, width: timelinePercent(Date.parse(event.end), span) - left };
      }),
      hidden: ending.length - shown.length,
      hiddenUntil: shown.length < ending.length ? ending[ending.length - 1]!.end : null,
    };
  });
}

/** A queue ending sooner than this is drawn as a warning; the same span as the bell's. */
const QUEUE_SOON_MS = 3 * 24 * 60 * 60 * 1000;

/** The bar's colour class suffix. */
export function timelineTone(event: TimelineEvent, now: number): string {
  if (event.kind === 'queue' && Date.parse(event.end) - now <= QUEUE_SOON_MS) return 'queue-soon';
  return event.kind;
}
