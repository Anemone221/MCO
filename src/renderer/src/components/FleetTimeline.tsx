import { useState } from 'react';
import { Link } from 'react-router-dom';
import { type CalendarView, dayKey } from '@shared/calendar';
import type { TimelineEvent, TimelineEventKind } from '@shared/types';
import { mco } from '../lib/ipc';
import { formatDate, formatDayLabel, formatTimeUntil } from '../lib/format';
import {
  layoutTimeline,
  TIMELINE_DAYS,
  TIMELINE_LANES,
  type TimelineLaneId,
  timelinePercent,
  timelineSpan,
  timelineTicks,
  timelineTone,
} from '../lib/timelineView';
import { useMcoData } from '../lib/useMcoData';
import { useNow } from '../lib/useNow';

const VIEWS: ReadonlyArray<{ id: CalendarView; label: string }> = [
  { id: 'day', label: 'Today' },
  { id: 'week', label: `${TIMELINE_DAYS.week} days` },
  { id: 'month', label: `${TIMELINE_DAYS.month} days` },
];

const VIEW_STORAGE_KEY = 'mco.dashboard.timelineView';

/** How an event's end reads on its bar, before the time left. */
const ENDING: Record<TimelineEventKind, string> = {
  queue: 'queue ends',
  fatigue: 'clear',
  'clone-jump': 'ready',
  'den-reinforced': 'reinforcement ends',
  'den-operation': 'operation expires',
};

function loadView(): CalendarView {
  try {
    const stored = localStorage.getItem(VIEW_STORAGE_KEY);
    return VIEWS.find((v) => v.id === stored)?.id ?? 'week';
  } catch {
    return 'week';
  }
}

function tickLabel(view: CalendarView, time: number): string {
  const date = new Date(time);
  return view === 'day'
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : formatDayLabel(dayKey(date));
}

function barLabel(event: TimelineEvent): string {
  const who = event.place ? `${event.characterName} · ${event.place}` : event.characterName;
  return `${who} · ${ENDING[event.kind]} ${formatTimeUntil(event.end)}`;
}

/**
 * Every timer running across the fleet, one lane per kind. A lane draws only
 * what ends inside the span and folds all but the soonest few, so 93
 * characters take no more room than three until a lane is opened.
 */
export default function FleetTimeline() {
  const now = useNow();
  const [view, setView] = useState<CalendarView>(loadView);
  const [expanded, setExpanded] = useState<ReadonlySet<TimelineLaneId>>(new Set());
  const { data: events, error } = useMcoData(() => mco.dashboard.timeline(), {
    onCharactersChanged: ['sync'],
  });

  const span = timelineSpan(view, now);
  const ticks = timelineTicks(view, span);
  const lanes = layoutTimeline(events ?? [], span, now, expanded);

  function selectView(next: CalendarView): void {
    setView(next);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // storage unavailable — the choice lasts until the page is left
    }
  }

  function toggleLane(id: TimelineLaneId): void {
    const next = new Set(expanded);
    if (!next.delete(id)) next.add(id);
    setExpanded(next);
  }

  return (
    <div className="card" data-testid="fleet-timeline">
      <div className="dashboard-card__head">
        <h3>Coming up</h3>
        <div className="tab-bar tab-bar--inline" role="tablist" aria-label="Timeline span">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={v.id === view}
              className={`tab${v.id === view ? ' tab--active' : ''}`}
              data-testid={`timeline-view-${v.id}`}
              onClick={() => selectView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}

      {events && (
        <div>
          <div className="timeline__row timeline__row--head">
            <div />
            <div className="timeline__track">
              {ticks.map((tick) => (
                <span
                  key={tick.time}
                  className="timeline__tick"
                  style={{ left: `${tick.percent}%` }}
                >
                  {tickLabel(view, tick.time)}
                </span>
              ))}
            </div>
          </div>
          {TIMELINE_LANES.map((info, index) => {
            const lane = lanes[index]!;
            const open = expanded.has(lane.id);
            const when = view === 'day' ? 'today' : `in ${TIMELINE_DAYS[view]} days`;
            return (
              <div key={lane.id} className="timeline__row" data-testid={`timeline-lane-${lane.id}`}>
                <div className="timeline__label">
                  <strong>{info.label}</strong>
                  <span className="muted">
                    {lane.running === 0
                      ? '—'
                      : `${lane.running} ${info.running} · ${lane.ending} ${
                          lane.ending === 1 ? 'ends' : 'end'
                        } ${when}`}
                  </span>
                </div>
                <div className="timeline__track">
                  {ticks.map((tick) => (
                    <span
                      key={tick.time}
                      className="timeline__line"
                      style={{ left: `${tick.percent}%` }}
                    />
                  ))}
                  <span
                    className="timeline__now"
                    style={{ left: `${timelinePercent(now, span)}%` }}
                  />
                  {lane.bars.map(({ event, left, width }) => (
                    <div key={event.key} className="timeline__slot">
                      <div
                        className={`timeline__bar timeline__bar--${timelineTone(event, now)}`}
                        style={{ left: `${left}%`, width: `${width}%` }}
                      />
                      {/* Laid over the bar, not inside it, so one a few pixels wide
                          still reads. A late starter's text hangs leftwards. */}
                      <Link
                        to={
                          event.place === null
                            ? `/character/${event.characterId}`
                            : '/mercenary-dens'
                        }
                        className="timeline__text"
                        style={left > 60 ? { right: `${100 - left - width}%` } : { left: `${left}%` }}
                        title={`${barLabel(event)}\n${formatDate(event.end)}`}
                      >
                        {barLabel(event)}
                      </Link>
                    </div>
                  ))}
                  {(lane.hidden > 0 || (open && lane.ending > 0)) && (
                    <button
                      type="button"
                      className="plain timeline__more"
                      aria-expanded={open}
                      onClick={() => toggleLane(lane.id)}
                    >
                      {open
                        ? 'Show fewer'
                        : `+${lane.hidden} more · last ${formatTimeUntil(lane.hiddenUntil)}`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
