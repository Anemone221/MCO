import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { CloneBoardEntry, EsiDataStatus, ImplantInfo } from '@shared/types';
import { errorMessage, mco } from '../lib/ipc';
import { useNow } from '../lib/useNow';
import { useMcoData } from '../lib/useMcoData';
import { formatDate, formatTimeUntil } from '../lib/format';
import CharacterAvatar from '../components/CharacterAvatar';
import CriticalCloneToggle from '../components/CriticalCloneToggle';
import {
  allClones,
  type CloneAtLocation,
  cloneLocationLabel,
  cloneLocations,
  clonesAtLocation,
} from '../lib/cloneLocationView';

/** Calm, actionable copy for each non-ok ESI-data state — feature-agnostic. */
function statusLabel(status: EsiDataStatus, missingScopes: string[]): string | null {
  switch (status) {
    case 'ok':
      return null;
    case 'pending':
      return 'Not synced yet';
    case 'scope-missing':
      return `ESI scope required (${missingScopes.join(', ')}) — re-authorize it in Settings to grant it`;
    case 'login-expired':
      return 'Login expired — re-authorize it in Settings';
  }
}

function ImplantList({ implants }: { implants: ImplantInfo[] }) {
  if (implants.length === 0) return <p className="muted">No implants.</p>;
  return (
    <ul className="result-list">
      {implants.map((implant) => (
        <li key={implant.typeId}>{implant.typeName ?? `Implant ${implant.typeId}`}</li>
      ))}
    </ul>
  );
}

function CloneRow({
  entry,
  expanded,
  onToggle,
  busy,
  onSetCritical,
}: {
  entry: CloneBoardEntry;
  expanded: boolean;
  onToggle: () => void;
  busy: boolean;
  onSetCritical: (implants: ImplantInfo[], critical: boolean, label: string | null) => void;
}) {
  const label = statusLabel(entry.status, entry.missingScopes);
  // Implants can sync on tokens that predate the clones scope, so show
  // whatever synced — but only claim "no jump clones" when we could ask.
  const hasSyncedData = entry.updatedAt !== null;
  const jcCooldown =
    entry.nextCloneJumpAt !== null && new Date(entry.nextCloneJumpAt).getTime() > Date.now();

  return (
    <div className="row-list__row" data-testid={`clone-card-${entry.characterId}`}>
      <div
        className="row-list__header"
        role="button"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <span className="row-list__chevron">{expanded ? '▼' : '▶'}</span>
        <CharacterAvatar characterId={entry.characterId} />
        <span className="row-list__title">
          <Link to={`/character/${entry.characterId}`} onClick={(e) => e.stopPropagation()}>
            {entry.characterName}
          </Link>
          {entry.accountLabel && <span className="muted"> · {entry.accountLabel}</span>}
        </span>
        {label && (
          <span className={`status-pill status-pill--${entry.status}`} data-testid="clone-status">
            {label}
          </span>
        )}
        <span className="row-list__meta">
          {hasSyncedData && (
            <>
              {entry.activeCritical && (
                <span
                  className="chip chip--danger"
                  title="The active clone is wearing a critical implant set"
                  data-testid={`critical-active-${entry.characterId}`}
                >
                  Critical pod
                </span>
              )}
              {jcCooldown ? (
                <span className="chip chip--fatigue" data-testid={`jc-cooldown-${entry.characterId}`}>
                  JC {formatTimeUntil(entry.nextCloneJumpAt).replace(/^in /, '')}
                </span>
              ) : (
                <span>JC ready</span>
              )}
              <span>{entry.activeImplants.length} implants</span>
              <span>{entry.clones.length} jump clones</span>
              <span>{formatDate(entry.updatedAt)}</span>
            </>
          )}
        </span>
      </div>

      {expanded && hasSyncedData && (
        <div className="row-list__body">
          <h4 className="clone-heading">
            Active clone
            <CriticalCloneToggle
              implants={entry.activeImplants}
              critical={entry.activeCritical}
              busy={busy}
              onChange={(critical) => onSetCritical(entry.activeImplants, critical, null)}
            />
          </h4>
          <ImplantList implants={entry.activeImplants} />

          {entry.status === 'ok' && (
            <>
              <h4>Medical clone</h4>
              <p className="muted" data-testid={`med-clone-${entry.characterId}`}>
                {entry.medicalClone ? cloneLocationLabel(entry.medicalClone) : '—'}
              </p>
              {entry.clones.map((clone) => (
                <div key={clone.jumpCloneId} className="clone-block">
                  <h4 className="clone-heading">
                    <span>
                      {clone.name ?? 'Jump clone'}
                      <span className="muted"> · {cloneLocationLabel(clone)}</span>
                    </span>
                    <CriticalCloneToggle
                      implants={clone.implants}
                      critical={clone.critical}
                      busy={busy}
                      onChange={(critical) => onSetCritical(clone.implants, critical, clone.name)}
                    />
                  </h4>
                  <ImplantList implants={clone.implants} />
                </div>
              ))}
              {entry.clones.length === 0 && <p className="muted">No jump clones.</p>}
            </>
          )}
        </div>
      )}
      {expanded && !hasSyncedData && (
        <div className="row-list__body">
          <p className="muted">Nothing synced for this character yet.</p>
        </div>
      )}
    </div>
  );
}

function LocationResults({
  rows,
  busy,
  onSetCritical,
}: {
  rows: CloneAtLocation[];
  busy: boolean;
  onSetCritical: (
    characterId: number,
    implants: ImplantInfo[],
    critical: boolean,
    label: string | null,
  ) => void;
}) {
  return (
    <table className="data-table" data-testid="clones-location-table">
      <thead>
        <tr>
          <th>Character</th>
          <th>Clone</th>
          <th>Location</th>
          <th>Implants</th>
          <th>JC</th>
          <th>Account</th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 && (
          <tr>
            <td colSpan={6} className="no-matches">
              No clones at a matching location.
            </td>
          </tr>
        )}
        {rows.map((row) => {
          const cooldown =
            row.nextCloneJumpAt !== null && new Date(row.nextCloneJumpAt).getTime() > Date.now();
          return (
            <tr
              key={`${row.characterId}-${row.jumpCloneId ?? 'medical'}`}
              data-testid={`clone-at-${row.characterId}-${row.jumpCloneId ?? 'medical'}`}
            >
              <td>
                <span className="cell-name">
                  <CharacterAvatar characterId={row.characterId} />
                  <Link to={`/character/${row.characterId}`}>{row.characterName}</Link>
                </span>
              </td>
              <td>
                {row.kind === 'medical' ? (
                  <span className="muted">Medical clone</span>
                ) : (
                  (row.cloneName ?? 'Jump clone')
                )}
                {row.implants.length > 0 && (
                  <>
                    {' '}
                    <CriticalCloneToggle
                      implants={row.implants}
                      critical={row.critical}
                      busy={busy}
                      onChange={(critical) =>
                        onSetCritical(row.characterId, row.implants, critical, row.cloneName)
                      }
                    />
                  </>
                )}
              </td>
              <td>{row.location}</td>
              <td
                title={
                  row.implants.length > 0
                    ? row.implants.map((i) => i.typeName ?? `Implant ${i.typeId}`).join('\n')
                    : undefined
                }
              >
                {row.kind === 'medical' ? '—' : row.implants.length}
              </td>
              <td>
                {cooldown ? (
                  <span className="chip chip--fatigue">
                    {formatTimeUntil(row.nextCloneJumpAt).replace(/^in /, '')}
                  </span>
                ) : (
                  'Ready'
                )}
              </td>
              <td>{row.accountLabel ?? '—'}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function Clones() {
  const [search, setSearch] = useState('');
  const [locationSearch, setLocationSearch] = useState('');
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, error, loading, reload } = useMcoData(() => mco.clones.board(), {
    onCharactersChanged: ['sync', 'implants'],
  });
  const board: CloneBoardEntry[] = data ?? [];
  // Clone-jump cooldowns count down in both views; the rows read the clock.
  useNow();

  const clones = useMemo(() => allClones(board), [board]);
  const locationOptions = useMemo(() => cloneLocations(clones), [clones]);
  const atLocation = useMemo(
    () => clonesAtLocation(clones, locationSearch),
    [clones, locationSearch],
  );
  const locationActive = locationSearch.trim() !== '';

  const needsAttention = useMemo(
    () => board.filter((e) => e.status === 'scope-missing' || e.status === 'login-expired').length,
    [board],
  );

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return board.filter((entry) => {
      if (attentionOnly && entry.status !== 'scope-missing' && entry.status !== 'login-expired') {
        return false;
      }
      if (!needle) return true;
      const implantNames = [
        ...entry.activeImplants,
        ...entry.clones.flatMap((c) => c.implants),
      ].map((i) => i.typeName ?? '');
      const haystack = [entry.characterName, entry.accountLabel ?? '', ...implantNames]
        .join('\n')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [board, search, attentionOnly]);

  async function setCritical(
    characterId: number,
    implants: ImplantInfo[],
    critical: boolean,
    label: string | null,
  ): Promise<void> {
    setBusy(true);
    setActionError(null);
    try {
      await mco.clones.setCritical(
        characterId,
        implants.map((i) => i.typeId),
        critical,
        label,
      );
      await reload();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function toggle(characterId: number): void {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(characterId)) next.delete(characterId);
      else next.add(characterId);
      return next;
    });
  }

  const allVisibleExpanded = visible.length > 0 && visible.every((e) => expanded.has(e.characterId));

  return (
    <section className="page">
      <div className="toolbar">
        <h2>Clones</h2>
        <button type="button" className="ghost" onClick={() => void reload()} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {board.length > 0 && (
        <div className="filter-bar">
          <input
            type="search"
            placeholder="Search character, account, or implant…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="clones-search"
          />
          <input
            type="search"
            placeholder="Find clones at location…"
            list="clone-locations"
            value={locationSearch}
            onChange={(e) => setLocationSearch(e.target.value)}
            data-testid="clones-location-search"
          />
          <datalist id="clone-locations">
            {locationOptions.map((o) => (
              <option key={o.location} value={o.location}>
                {`${o.count} clone${o.count === 1 ? '' : 's'}`}
              </option>
            ))}
          </datalist>
          <label className="muted">
            <input
              type="checkbox"
              checked={attentionOnly}
              onChange={(e) => setAttentionOnly(e.target.checked)}
            />{' '}
            Needs attention ({needsAttention})
          </label>
          <button
            type="button"
            className="ghost btn-sm"
            onClick={() =>
              setExpanded(
                allVisibleExpanded ? new Set() : new Set(visible.map((e) => e.characterId)),
              )
            }
          >
            {allVisibleExpanded ? 'Collapse all' : 'Expand all'}
          </button>
          <span className="filter-bar__count">
            {locationActive
              ? `${atLocation.length} clone${atLocation.length === 1 ? '' : 's'} · ${
                  new Set(atLocation.map((c) => c.characterId)).size
                } characters`
              : visible.length !== board.length
              ? `${visible.length} of ${board.length}`
              : `${board.length} characters`}
          </span>
        </div>
      )}

      {error && <div className="error-box" data-testid="clones-error">{error}</div>}
      {actionError && <div className="error-box">{actionError}</div>}

      {board.length > 0 && locationActive ? (
        <LocationResults
          rows={atLocation}
          busy={busy}
          onSetCritical={(characterId, implants, critical, label) =>
            void setCritical(characterId, implants, critical, label)
          }
        />
      ) : board.length === 0 ? (
        <div className="empty-state">
          <h3>No characters yet</h3>
          <p>Add characters and sync them to see their clones and implants.</p>
        </div>
      ) : (
        <div className="row-list" data-testid="clones-board">
          {visible.length === 0 && (
            <div className="no-matches">No characters match the current filters.</div>
          )}
          {visible.map((entry) => (
            <CloneRow
              key={entry.characterId}
              entry={entry}
              expanded={expanded.has(entry.characterId)}
              onToggle={() => toggle(entry.characterId)}
              busy={busy}
              onSetCritical={(implants, critical, label) =>
                void setCritical(entry.characterId, implants, critical, label)
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}
