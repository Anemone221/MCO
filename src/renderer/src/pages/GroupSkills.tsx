import { memo, useDeferredValue, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { GroupSkillLevel } from '@shared/types';
import { mco } from '../lib/ipc';
import { useMcoData } from '../lib/useMcoData';
import { romanLevel } from '../lib/format';
import {
  diffGroupSkills,
  filterSkillRows,
  sortSkillRows,
  type SkillDiffRow,
  type SkillDiffSort,
  type SkillDiffSortKey,
  type SkillDiffView,
} from '../lib/groupSkillDiff';
import SortHeader from '../components/SortHeader';
import { useCharacterContextMenu } from '../components/useCharacterContextMenu';

/** Remembered per viewer: whether SP toward an unfinished level counts. */
const PARTIAL_KEY = 'mco-group-skills-partial';

const VIEWS: Array<{ id: SkillDiffView; label: string }> = [
  { id: 'differences', label: 'Differences' },
  { id: 'same', label: 'Same' },
  { id: 'all', label: 'All' },
];

function loadPartial(): boolean {
  try {
    return localStorage.getItem(PARTIAL_KEY) === 'on';
  } catch {
    return false;
  }
}

function storePartial(on: boolean): void {
  try {
    localStorage.setItem(PARTIAL_KEY, on ? 'on' : 'off');
  } catch {
    // Only a convenience; the toggle still works for this visit.
  }
}

/** A comparison value (hundredths of a level) as "IV" or "IV +62%". */
function formatValue(value: number): string {
  if (value === 0) return '—';
  const percent = value % 100;
  return `${romanLevel(Math.floor(value / 100))}${percent > 0 ? ` +${percent}%` : ''}`;
}

function cellTitle(cell: GroupSkillLevel | null): string {
  if (!cell) return 'Not injected';
  const sp = `${cell.sp.toLocaleString()} SP`;
  return cell.spToNext === null
    ? sp
    : `${sp} · ${cell.spToNext.toLocaleString()} SP to ${romanLevel(cell.level + 1)}`;
}

function cellClass(value: number, reference: number): string {
  if (value < reference) return 'skill-matrix__cell skill-matrix__cell--behind';
  if (value > reference) return 'skill-matrix__cell skill-matrix__cell--ahead';
  return 'skill-matrix__cell';
}

/** Memoized: a 90-member group has tens of thousands of cells, and filtering only moves rows. */
const SkillRow = memo(function SkillRow({
  row,
  memberIds,
}: {
  row: SkillDiffRow;
  memberIds: number[];
}) {
  return (
    <tr data-testid={`group-skill-row-${row.skillTypeId}`}>
      <td className="skill-matrix__name">{row.name}</td>
      <td className="muted">{row.groupName ?? '—'}</td>
      <td className="num">{formatValue(row.min)}</td>
      <td className="num">{formatValue(row.max)}</td>
      <td className="num muted">{row.differs ? (row.max - row.min) / 100 : '—'}</td>
      {row.cells.map((cell, i) => (
        <td
          key={memberIds[i]}
          className={cellClass(row.values[i] ?? 0, row.reference)}
          title={cellTitle(cell)}
        >
          {cell ? romanLevel(cell.level) : '—'}
          {cell && cell.percent > 0 && (
            <span className="skill-matrix__partial"> +{cell.percent}%</span>
          )}
        </td>
      ))}
    </tr>
  );
});

export default function GroupSkills() {
  const params = useParams<{ id: string }>();
  const groupId = Number(params.id);
  const [query, setQuery] = useSearchParams();
  const requestedRef = Number(query.get('ref')) || null;

  const [countPartial, setCountPartial] = useState(loadPartial);
  const [view, setView] = useState<SkillDiffView>('differences');
  const [search, setSearch] = useState('');
  const [skillGroup, setSkillGroup] = useState('');
  const [sort, setSort] = useState<SkillDiffSort>({ key: 'spread', dir: 'desc' });
  const deferredSearch = useDeferredValue(search);

  const { data, error, loading, reload, setError } = useMcoData(
    async () => {
      const [comparison, sde, tags, groups] = await Promise.all([
        mco.groups.skillComparison(groupId),
        mco.sde.status(),
        mco.tags.list(),
        mco.groups.list(),
      ]);
      return { comparison, sde, tags, groups };
    },
    { deps: [groupId], onCharactersChanged: ['sync'] },
  );
  const comparison = data?.comparison ?? null;

  const { openMenu, menuElement } = useCharacterContextMenu({
    tags: data?.tags ?? [],
    groups: data?.groups ?? [],
    onChanged: reload,
    onError: setError,
  });

  const diff = useMemo(
    () =>
      comparison ? diffGroupSkills(comparison, { referenceId: requestedRef, countPartial }) : null,
    [comparison, requestedRef, countPartial],
  );
  const memberIds = useMemo(() => diff?.members.map((m) => m.characterId) ?? [], [diff]);
  const skillGroups = useMemo(
    () =>
      [...new Set(diff?.rows.flatMap((r) => r.groupName ?? []) ?? [])].sort((a, b) =>
        a.localeCompare(b),
      ),
    [diff],
  );
  const rows = useMemo(
    () =>
      diff
        ? sortSkillRows(
            filterSkillRows(diff.rows, { view, search: deferredSearch, group: skillGroup }),
            sort,
            diff.members,
          )
        : [],
    [diff, view, deferredSearch, skillGroup, sort],
  );

  function pickReference(id: string): void {
    const next = new URLSearchParams(query);
    if (id) next.set('ref', id);
    else next.delete('ref');
    setQuery(next, { replace: true });
  }

  function toggleSort(key: SkillDiffSortKey): void {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'name' || key === 'group' ? 'asc' : 'desc' },
    );
  }

  const sortHeader = (key: 'name' | 'group' | 'min' | 'max' | 'spread', label: string) => (
    <SortHeader
      label={label}
      active={sort.key === key}
      dir={sort.dir}
      numeric={key !== 'name' && key !== 'group'}
      className={key === 'name' ? 'skill-matrix__name' : undefined}
      title={key === 'spread' ? 'Levels between the lowest and the highest member' : undefined}
      onSort={() => toggleSort(key)}
      testId={`group-skills-sort-${key}`}
    />
  );

  const referenceName =
    diff?.members.find((m) => m.characterId === diff.referenceId)?.characterName ??
    'the highest in the group';

  return (
    <section className="page page--fill">
      <div className="toolbar">
        <h2>
          <Link to={`/groups/${groupId}`} className="back-link">
            ← {comparison?.groupName ?? 'Group'}
          </Link>
          {' · Compare skills'}
        </h2>
        <div className="toolbar__actions">
          <label
            className="sheet-toggle"
            title="Treat SP trained toward an unfinished level as a difference, not only whole levels"
          >
            <input
              type="checkbox"
              checked={countPartial}
              onChange={(e) => {
                storePartial(e.target.checked);
                setCountPartial(e.target.checked);
              }}
              data-testid="group-skills-partial"
            />{' '}
            Count partial training
          </label>
          <button type="button" className="ghost" onClick={() => void reload()} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <div className="error-box" data-testid="group-skills-error">
          {error}
        </div>
      )}
      {data && !data.sde.hasSkillData && (
        <div className="config-banner">
          Static data has no skill data yet, so partial training can't be shown. Import it from the
          banner at the top of the Roster page.
        </div>
      )}
      {diff && diff.withoutData.length > 0 && (
        <p className="muted skill-matrix__note" data-testid="group-skills-no-data">
          No skill data yet, so not compared: {diff.withoutData.join(', ')}
        </p>
      )}

      {diff &&
        (diff.members.length < 2 ? (
          <div className="empty-state" data-testid="group-skills-empty">
            <h3>Two members with skill data are needed to compare</h3>
            <p>
              Add characters on the <Link to={`/groups/${groupId}`}>group page</Link>, or wait for
              their first skill sync.
            </p>
          </div>
        ) : (
          <>
            <div className="filter-bar">
              <div className="tab-bar tab-bar--inline" role="tablist" aria-label="Show">
                {VIEWS.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    role="tab"
                    aria-selected={v.id === view}
                    className={`tab${v.id === view ? ' tab--active' : ''}`}
                    onClick={() => setView(v.id)}
                    data-testid={`group-skills-view-${v.id}`}
                  >
                    {v.label} ({diff.counts[v.id]})
                  </button>
                ))}
              </div>
              <input
                type="search"
                placeholder="Filter skills…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                data-testid="group-skills-search"
              />
              <select
                value={skillGroup}
                onChange={(e) => setSkillGroup(e.target.value)}
                aria-label="Skill group"
                data-testid="group-skills-group"
              >
                <option value="">All skill groups</option>
                {skillGroups.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <label className="muted">
                Compare against{' '}
                <select
                  value={diff.referenceId ?? ''}
                  onChange={(e) => pickReference(e.target.value)}
                  data-testid="group-skills-reference"
                >
                  <option value="">Highest in group</option>
                  {diff.members.map((m) => (
                    <option key={m.characterId} value={m.characterId}>
                      {m.characterName}
                    </option>
                  ))}
                </select>
              </label>
              <span className="filter-bar__count">{rows.length} skills</span>
            </div>

            {rows.length === 0 ? (
              <p className="muted" data-testid="group-skills-none">
                {view === 'differences' && diff.counts.differences === 0
                  ? `All ${diff.members.length} members have the same skills at the same levels.`
                  : 'No skills match.'}
              </p>
            ) : (
              <div className="table-scroll">
                <table className="data-table skill-matrix" data-testid="group-skills-table">
                  <thead>
                    <tr>
                      {sortHeader('name', 'Skill')}
                      {sortHeader('group', 'Group')}
                      {sortHeader('min', 'Min')}
                      {sortHeader('max', 'Max')}
                      {sortHeader('spread', 'Spread')}
                      {diff.members.map((m) => {
                        const active = sort.key === m.characterId;
                        return (
                          <th
                            key={m.characterId}
                            className="skill-matrix__member"
                            aria-sort={
                              active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined
                            }
                            onContextMenu={(e) => openMenu(e, m.characterId, m.characterName)}
                            data-testid={`group-skills-member-${m.characterId}`}
                          >
                            <Link to={`/character/${m.characterId}`} title={m.characterName}>
                              {m.characterName}
                            </Link>
                            <button
                              type="button"
                              className="sort-button plain"
                              onClick={() => toggleSort(m.characterId)}
                              title={`${m.characterName} is behind ${referenceName} on ${m.behind} skill(s). Click to sort by this character.`}
                              aria-label={`Sort by ${m.characterName}, behind on ${m.behind}`}
                            >
                              {m.behind === 0 ? '—' : `−${m.behind}`}
                              {active && (
                                <span className="sort-arrow">{sort.dir === 'asc' ? '▲' : '▼'}</span>
                              )}
                            </button>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <SkillRow key={row.skillTypeId} row={row} memberIds={memberIds} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ))}
      {menuElement}
    </section>
  );
}
