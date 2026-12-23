import { describe, expect, it } from 'vitest';
import type { TimelineEvent } from '@shared/types';
import {
  LANE_BARS,
  layoutTimeline,
  timelineSpan,
  timelineTicks,
  timelineTone,
} from '@renderer/lib/timelineView';

const NOW = new Date(2026, 11, 15, 12, 0).getTime();
const HOUR = 3_600_000;

function event(id: number, over: Partial<TimelineEvent> = {}): TimelineEvent {
  return {
    key: `queue:${id}`,
    kind: 'queue',
    characterId: id,
    characterName: `Pilot ${id}`,
    place: null,
    start: null,
    end: new Date(NOW + id * HOUR).toISOString(),
    ...over,
  };
}

describe('timelineSpan', () => {
  it('starts at local midnight and covers whole days, today included', () => {
    expect(timelineSpan('day', NOW)).toEqual({
      start: new Date(2026, 11, 15).getTime(),
      end: new Date(2026, 11, 16).getTime(),
    });
    expect(timelineSpan('week', NOW).end).toBe(new Date(2026, 11, 22).getTime());
    expect(timelineSpan('month', NOW).end).toBe(new Date(2027, 0, 14).getTime());
  });

  it('ticks on local midnights across both clock changes', () => {
    // Whatever zone this runs in, every week of the year must tick on midnight.
    for (let week = 0; week < 52; week += 1) {
      const now = new Date(2026, 0, 1 + week * 7, 12).getTime();
      const ticks = timelineTicks('week', timelineSpan('week', now));
      expect(ticks).toHaveLength(7);
      for (const tick of ticks) expect(new Date(tick.time).getHours()).toBe(0);
    }
  });

  it('thins the ticks to suit the span', () => {
    expect(timelineTicks('day', timelineSpan('day', NOW)).map((t) => t.percent)).toEqual([
      0, 25, 50, 75,
    ]);
    expect(timelineTicks('month', timelineSpan('month', NOW))).toHaveLength(6);
  });
});

describe('layoutTimeline', () => {
  const day = timelineSpan('day', NOW);

  it('clips a bar that began before the span and starts an undated one at now', () => {
    const [queues] = layoutTimeline(
      [
        event(6, { start: new Date(2026, 11, 1).toISOString() }),
        event(7, { end: new Date(NOW + 6 * HOUR).toISOString() }),
      ],
      day,
      NOW,
    );
    expect(queues!.bars.map((b) => [b.left, b.width])).toEqual([
      [0, 75],
      [50, 25],
    ]);
  });

  it('counts what ends later without drawing it, and drops what is over', () => {
    const [queues] = layoutTimeline([event(1), event(500), event(-1)], day, NOW);
    expect(queues).toMatchObject({ running: 2, ending: 1, hidden: 0, hiddenUntil: null });
    expect(queues!.bars.map((b) => b.event.characterId)).toEqual([1]);
  });

  it('folds all but the soonest until the lane is opened', () => {
    const events = [5, 3, 1, 4, 2].map((id) => event(id));
    const [folded] = layoutTimeline(events, day, NOW);
    expect(folded!.bars.map((b) => b.event.characterId)).toEqual([1, 2, 3]);
    expect(folded!.bars).toHaveLength(LANE_BARS);
    expect(folded).toMatchObject({ hidden: 2, hiddenUntil: event(5).end });

    const [open] = layoutTimeline(events, day, NOW, new Set(['queue'] as const));
    expect(open!.bars).toHaveLength(5);
    expect(open).toMatchObject({ hidden: 0, hiddenUntil: null });
  });

  it('keeps empty lanes, and puts both den timers in one', () => {
    const lanes = layoutTimeline(
      [event(1, { kind: 'den-reinforced' }), event(2, { kind: 'den-operation' })],
      day,
      NOW,
    );
    expect(lanes.map((l) => [l.id, l.running])).toEqual([
      ['queue', 0],
      ['fatigue', 0],
      ['clone-jump', 0],
      ['den', 2],
    ]);
  });
});

it('warns only about queues that end soon', () => {
  expect(timelineTone(event(72), NOW)).toBe('queue-soon');
  expect(timelineTone(event(73), NOW)).toBe('queue');
  expect(timelineTone(event(1, { kind: 'fatigue' }), NOW)).toBe('fatigue');
});
