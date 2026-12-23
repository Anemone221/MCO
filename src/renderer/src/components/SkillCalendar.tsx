import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  type CalendarView,
  dayKey,
  daysInRange,
  gridRange,
  periodRange,
  stepPeriod,
} from '@shared/calendar';
import { mco } from '../lib/ipc';
import { formatDayLabel, formatMonthLabel, formatTimeUntil, romanLevel } from '../lib/format';
import { useMcoData } from '../lib/useMcoData';
import { useNow } from '../lib/useNow';

const VIEWS: ReadonlyArray<{ id: CalendarView; label: string }> = [
  { id: 'day', label: 'Today' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
];

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const VIEW_STORAGE_KEY = 'mco.dashboard.calendarView';

/** Skills listed per step. A busy day across 90+ characters can hold hundreds. */
const LIST_STEP = 100;

/** How often counts are re-read so skills that have since finished drop off. */
const REFRESH_MS = 5 * 60_000;

function loadView(): CalendarView {
  try {
    const stored = localStorage.getItem(VIEW_STORAGE_KEY);
    return VIEWS.find((v) => v.id === stored)?.id ?? 'week';
  } catch {
    return 'week';
  }
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
}

function periodLabel(view: CalendarView, day: string): string {
  if (view === 'month') return formatMonthLabel(day.slice(0, 7));
  const { from, to } = periodRange(view, day);
  return `${formatDayLabel(from)} – ${formatDayLabel(to)}`;
}

/**
 * Which skills finish when, across every character. The grid loads per-day
 * counts only; the skills themselves are fetched for the one selected day, a
 * step at a time, so the cost doesn't grow with how full the queues are.
 */
export default function SkillCalendar() {
  const now = useNow();
  const today = dayKey(new Date(now));
  const refreshTick = Math.floor(now / REFRESH_MS);

  const [view, setView] = useState<CalendarView>(loadView);
  const [picked, setPicked] = useState(today);
  const [limit, setLimit] = useState(LIST_STEP);
  // Closing the day leaves just the grid. "Today" has no grid, so it always lists.
  const [dayOpen, setDayOpen] = useState(true);
  const showList = dayOpen || view === 'day';
  // The selected day also decides the period on screen. Past days hold nothing,
  // so a selection midnight has overtaken moves on to today.
  const selected = picked < today ? today : picked;
  const period = periodRange(view, selected);
  const grid = gridRange(view, selected);

  const counts = useMcoData(() => mco.dashboard.skillCalendar(grid.from, grid.to), {
    deps: [grid.from, grid.to, refreshTick],
    onCharactersChanged: ['sync'],
  });
  const list = useMcoData(
    async () => (showList ? mco.dashboard.skillCalendarDay(selected, limit) : null),
    { deps: [selected, limit, refreshTick, showList], onCharactersChanged: ['sync'] },
  );

  const byDay = new Map(counts.data?.map((d) => [d.day, d]));
  // While another day loads, `data` is still the previous day's.
  const detail = list.data?.day === selected ? list.data : null;
  const error = counts.error ?? list.error;

  function selectDay(day: string): void {
    setPicked(day);
    setLimit(LIST_STEP);
  }

  /** Open a day's list, or close it when it is the one already open. */
  function toggleDay(day: string): void {
    setDayOpen(!(dayOpen && day === selected));
    selectDay(day);
  }

  function selectView(next: CalendarView): void {
    setView(next);
    // "Today" means today, whatever day was open in the other views.
    if (next === 'day') selectDay(today);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // storage unavailable — the choice lasts until the page is left
    }
  }

  return (
    <div className="card" data-testid="skill-calendar">
      <div className="skill-calendar__head">
        <h3>Skills finishing</h3>
        {view !== 'day' && (
          <>
            <button
              type="button"
              className="ghost"
              aria-label="Previous period"
              disabled={period.from <= today}
              onClick={() => selectDay(stepPeriod(view, selected, -1, today))}
            >
              ‹
            </button>
            <span className="skill-calendar__period" data-testid="skill-calendar-period">
              {periodLabel(view, selected)}
            </span>
            <button
              type="button"
              className="ghost"
              aria-label="Next period"
              onClick={() => selectDay(stepPeriod(view, selected, 1, today))}
            >
              ›
            </button>
          </>
        )}
        <div className="tab-bar tab-bar--inline" role="tablist" aria-label="Calendar view">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={v.id === view}
              className={`tab${v.id === view ? ' tab--active' : ''}`}
              data-testid={`skill-calendar-view-${v.id}`}
              onClick={() => selectView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}

      {view !== 'day' && (
        <div className="skill-calendar__grid">
          {WEEKDAYS.map((name) => (
            <div key={name} className="skill-calendar__weekday">
              {name}
            </div>
          ))}
          {daysInRange(grid).map((day) => {
            const count = byDay.get(day);
            const classes = [
              'plain skill-calendar__day',
              day < period.from || day > period.to ? 'skill-calendar__day--outside' : '',
              day === today ? 'skill-calendar__day--today' : '',
              dayOpen && day === selected ? 'skill-calendar__day--selected' : '',
            ];
            return (
              <button
                key={day}
                type="button"
                className={classes.filter(Boolean).join(' ')}
                aria-pressed={dayOpen && day === selected}
                disabled={day < today}
                data-testid={`skill-calendar-day-${day}`}
                onClick={() => toggleDay(day)}
              >
                <span className="skill-calendar__date">{formatDayLabel(day)}</span>
                {count && (
                  <>
                    <span>{plural(count.skillCount, 'skill')}</span>
                    <span className="muted">{plural(count.characterCount, 'character')}</span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      )}

      {showList && (
        <div className="skill-calendar__day-head">
          <h4>
            {selected === today ? 'Today' : formatDayLabel(selected)}
            {detail && ` (${detail.total.toLocaleString()})`}
          </h4>
          {view !== 'day' && (
            <button
              type="button"
              className="ghost btn-sm"
              data-testid="skill-calendar-hide"
              onClick={() => toggleDay(selected)}
            >
              Hide
            </button>
          )}
        </div>
      )}
      {!showList ? null : detail === null ? (
        list.loading && <p className="muted">Loading…</p>
      ) : detail.entries.length === 0 ? (
        <p className="muted">
          {selected === today ? 'No more skills finish today.' : 'No skills finish on this day.'}
        </p>
      ) : (
        <div className="skill-calendar__list">
          <table className="data-table" data-testid="skill-calendar-list">
            <thead>
              <tr>
                <th>Time</th>
                <th>Character</th>
                <th>Skill</th>
                <th>Remaining</th>
              </tr>
            </thead>
            <tbody>
              {detail.entries.map((e) => (
                <tr key={`${e.characterId}-${e.position}`}>
                  <td>
                    {new Date(e.finishDate).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </td>
                  <td>
                    <Link to={`/character/${e.characterId}`}>{e.characterName}</Link>
                  </td>
                  <td>
                    {e.skillName ?? `Type ${e.skillTypeId}`} {romanLevel(e.finishLevel)}
                  </td>
                  <td>{formatTimeUntil(e.finishDate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {detail.total > detail.entries.length && (
            <button
              type="button"
              className="ghost skill-calendar__more"
              disabled={list.loading}
              onClick={() => setLimit(limit + LIST_STEP)}
            >
              Show more ({(detail.total - detail.entries.length).toLocaleString()} left)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
