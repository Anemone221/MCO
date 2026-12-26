import { useEffect, useMemo, useState } from 'react';
import type { BridgeCharacterRow, BridgeGrantState, BridgeOverview } from '@shared/types';
import { errorMessage, mco } from '../lib/ipc';
import { useMcoData } from '../lib/useMcoData';
import { ChevronIcon, LinkIcon } from './icons';

/**
 * Settings → ESI Bridge. Connects MCO to a local ESI Bridge (a proxy holding
 * every character's SSO token, shared by all the user's tools), and moves
 * characters between their own SSO login and the bridge.
 *
 * The user approves everything in the bridge's own window and the bridge has
 * no push channel, so after asking for something this panel polls the
 * overview every few seconds — for a few minutes at most, since a denied
 * request looks exactly like a pending one — then offers to ask again.
 */

const DEFAULT_URL = 'http://localhost:8085';
const BRIDGE_RELEASES_URL = 'https://github.com/BOS-Development/esi-bridge/releases';
const POLL_MS = 3_000;
const POLL_LIMIT_MS = 3 * 60_000;
const COLLAPSED_KEY = 'mco-settings-bridge-collapsed';

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function storeCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    // Persistence is best-effort; ignore quota/availability failures.
  }
}

type Waiting =
  | { kind: 'permissions'; since: number }
  | { kind: 'access'; since: number; characterIds: number[] };

const GRANT_CHIP: Record<BridgeGrantState, { className: string; label: string } | null> = {
  full: { className: 'chip chip--ok', label: 'Approved' },
  partial: { className: 'chip chip--warn', label: 'Partial' },
  none: null,
};

function connectionChip(overview: BridgeOverview) {
  switch (overview.connection) {
    case 'connected':
      return <span className="chip chip--ok">Connected</span>;
    case 'unreachable':
      return <span className="chip chip--danger">Not answering</span>;
    case 'unregistered':
      return <span className="chip chip--warn">Not registered</span>;
    default:
      return <span className="chip chip--idle">Not set up</span>;
  }
}

export default function BridgePanel() {
  const { data: overview, error, setData, setError, reload } = useMcoData<BridgeOverview>(() =>
    mco.bridge.overview(),
  );
  const [url, setUrl] = useState(DEFAULT_URL);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [timedOut, setTimedOut] = useState<Waiting['kind'] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [mapAccounts, setMapAccounts] = useState(true);
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState(loadCollapsed);

  function toggleCollapsed(): void {
    storeCollapsed(!collapsed);
    setCollapsed(!collapsed);
  }

  useEffect(() => {
    if (overview?.baseUrl) setUrl(overview.baseUrl);
  }, [overview?.baseUrl]);

  // Poll while the user approves something in the bridge's window.
  useEffect(() => {
    if (!waiting) return;
    let cancelled = false;
    const timer = setInterval(() => {
      if (Date.now() - waiting.since > POLL_LIMIT_MS) {
        setWaiting(null);
        setTimedOut(waiting.kind);
        return;
      }
      const poll =
        waiting.kind === 'permissions' ? mco.bridge.checkPermissions() : mco.bridge.overview();
      poll
        .then((next) => {
          if (cancelled) return;
          setData(next);
          const done =
            waiting.kind === 'permissions'
              ? next.permissions.listCharacters === 'granted'
              : waiting.characterIds.every(
                  (id) => next.characters.find((c) => c.id === id)?.grant !== 'none',
                );
          if (done) setWaiting(null);
        })
        .catch((e: unknown) => {
          if (!cancelled) setError(errorMessage(e));
        });
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [waiting, setData, setError]);

  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const all = overview?.characters ?? [];
    return needle === ''
      ? all
      : all.filter(
          (c) =>
            c.name.toLowerCase().includes(needle) ||
            (c.bridgeAccountName ?? '').toLowerCase().includes(needle),
        );
  }, [overview, filter]);

  async function run(action: () => Promise<string | null>): Promise<void> {
    setBusy(true);
    setNote(null);
    setError(null);
    try {
      setNote(await action());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const connect = () =>
    run(async () => {
      const next = await mco.bridge.connect(url);
      setData(next);
      setTimedOut(null);
      if (next.permissions.listCharacters !== 'granted') {
        setWaiting({ kind: 'permissions', since: Date.now() });
      }
      return null;
    });

  const disconnect = () =>
    run(async () => {
      await mco.bridge.disconnect();
      setWaiting(null);
      await reload();
      return 'Disconnected. Characters set to the bridge pause until it is connected again.';
    });

  const checkPermissionsAgain = () =>
    run(async () => {
      setData(await mco.bridge.checkPermissions());
      setTimedOut(null);
      setWaiting({ kind: 'permissions', since: Date.now() });
      return null;
    });

  const ids = [...selected];
  const selectedRows = (overview?.characters ?? []).filter((c) => selected.has(c.id));

  const requestAccess = (characterIds: number[]) =>
    run(async () => {
      const result = await mco.bridge.requestAccess(characterIds);
      setTimedOut(null);
      if (result.pending > 0) {
        setWaiting({ kind: 'access', since: Date.now(), characterIds });
      } else {
        setData(await mco.bridge.overview());
      }
      return [
        result.pending > 0 &&
          `${result.pending} request(s) waiting — approve MCO in ESI Bridge → Requests.`,
        result.granted > 0 && `${result.granted} already approved.`,
        result.missing > 0 && `${result.missing} not on the bridge.`,
      ]
        .filter(Boolean)
        .join(' ');
    });

  const useBridge = () =>
    run(async () => {
      const result = await mco.bridge.useBridge(ids, mapAccounts);
      setData(await mco.bridge.overview());
      setSelected(new Set(result.notGranted));
      return [
        result.adopted.length > 0 &&
          `${result.adopted.length} character(s) now read ESI through the bridge; syncing them now.`,
        result.accountsAssigned > 0 &&
          `${result.accountsAssigned} put in an account` +
            (result.accountsCreated > 0 ? ` (${result.accountsCreated} account(s) created).` : '.'),
        result.notGranted.length > 0 &&
          `${result.notGranted.length} not approved yet — request access first.`,
      ]
        .filter(Boolean)
        .join(' ');
    });

  const useSso = () =>
    run(async () => {
      const result = await mco.bridge.useSso(ids);
      setData(await mco.bridge.overview());
      return (
        `${result.switched} character(s) back on their own login.` +
        (result.noLogin > 0
          ? ` ${result.noLogin} have no MCO login — use Add character to sign them in.`
          : '')
      );
    });

  const forgetLogins = () => {
    const eligible = selectedRows.filter((c) => c.authSource === 'bridge' && c.hasSsoLogin);
    if (eligible.length === 0) return;
    const ok = window.confirm(
      `Delete MCO's own EVE login for ${eligible.length} character(s)? They will read ESI only ` +
        'through ESI Bridge. Going back to MCO logins later means signing each one in again.',
    );
    if (!ok) return;
    void run(async () => {
      const removed = await mco.bridge.forgetSsoLogins(eligible.map((c) => c.id));
      setData(await mco.bridge.overview());
      return `Removed ${removed} MCO login(s); ESI Bridge now holds those characters' only keys.`;
    });
  };

  function toggle(id: number): void {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectWhere(predicate: (c: BridgeCharacterRow) => boolean): void {
    setSelected(new Set(rows.filter(predicate).map((c) => c.id)));
  }

  const allShownSelected = rows.length > 0 && rows.every((c) => selected.has(c.id));
  const connected = overview?.connection === 'connected';

  return (
    <div
      className={collapsed ? 'settings-section settings-section--collapsed' : 'settings-section'}
      data-testid="bridge-panel"
    >
      <h3>
        <button
          type="button"
          className="collapse-toggle"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ESI Bridge`}
          title={collapsed ? 'Expand' : 'Collapse'}
          onClick={toggleCollapsed}
          data-testid="bridge-toggle"
        >
          <ChevronIcon open={!collapsed} size={14} />
        </button>
        <LinkIcon size={15} />
        ESI Bridge
        {overview && connectionChip(overview)}
      </h3>
      <p className="muted">
        ESI Bridge is a separate, optional app that runs alongside MCO and holds your characters'
        EVE logins in one place, so each one signs in once instead of once per tool. Characters set
        to the bridge read ESI through it instead of their own MCO login; you approve MCO once per
        character in the bridge's window.{' '}
        <a href={BRIDGE_RELEASES_URL} target="_blank" rel="noreferrer" data-testid="bridge-download">
          Download ESI Bridge
        </a>
      </p>

      <div className="settings-actions">
        <input
          type="text"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={DEFAULT_URL}
          aria-label="ESI Bridge address"
          spellCheck={false}
          style={{ width: '16rem' }}
          data-testid="bridge-url"
        />
        <button type="button" onClick={() => void connect()} disabled={busy} data-testid="bridge-connect">
          {overview?.baseUrl ? 'Reconnect' : 'Connect'}
        </button>
        {overview?.baseUrl && (
          <>
            <button type="button" className="ghost" onClick={() => void reload()} disabled={busy}>
              Refresh
            </button>
            <button type="button" className="ghost" onClick={() => void disconnect()} disabled={busy}>
              Disconnect
            </button>
          </>
        )}
      </div>

      {overview && !overview.loopback && (
        <p className="muted">
          This address is another machine: MCO's bridge key and your ESI data travel over the
          network unencrypted unless the address uses https.
        </p>
      )}
      {overview?.problem && <p className="muted">{overview.problem}</p>}
      {error && <div className="error-box">{error}</div>}

      {connected && overview.permissions.listCharacters !== 'granted' && (
        <div className="settings-actions" style={{ marginTop: '0.6rem' }}>
          <span>
            {waiting?.kind === 'permissions'
              ? 'Waiting — approve “MCO” in ESI Bridge → Requests so MCO can see your characters…'
              : timedOut === 'permissions'
                ? 'No approval yet. If you denied it, ask again.'
                : 'MCO can only see characters it already has access to.'}
          </span>
          {waiting?.kind !== 'permissions' && (
            <button type="button" className="btn-sm" onClick={() => void checkPermissionsAgain()} disabled={busy}>
              Ask to see all characters
            </button>
          )}
        </div>
      )}

      {waiting?.kind === 'access' && overview && (
        <p className="muted" data-testid="bridge-waiting">
          Waiting for approval in ESI Bridge → Requests:{' '}
          {
            waiting.characterIds.filter(
              (id) => overview.characters.find((c) => c.id === id)?.grant !== 'none',
            ).length
          }{' '}
          of {waiting.characterIds.length} approved.{' '}
          <button type="button" className="ghost btn-sm" onClick={() => setWaiting(null)}>
            Stop waiting
          </button>
        </p>
      )}
      {timedOut === 'access' && !waiting && (
        <p className="muted">
          Some requests are still unapproved. A denied request looks the same as a pending one —
          select them and request access again if needed.
        </p>
      )}

      {connected && overview.characters.length > 0 && (
        <>
          <div className="filter-bar" style={{ marginTop: '0.75rem' }}>
            <input
              type="search"
              placeholder="Filter by name or bridge account…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Filter bridge characters"
            />
            <button type="button" className="ghost btn-sm" onClick={() => selectWhere((c) => c.grant === 'none')}>
              Select unapproved
            </button>
            <button
              type="button"
              className="ghost btn-sm"
              onClick={() => selectWhere((c) => c.grant !== 'none' && c.authSource !== 'bridge')}
            >
              Select approved, not on bridge
            </button>
            <span className="filter-bar__count">
              {selected.size} selected · {rows.length} shown
            </span>
          </div>

          <div className="settings-actions" style={{ margin: '0.5rem 0' }}>
            <button type="button" className="btn-sm" disabled={busy || ids.length === 0} onClick={() => void requestAccess(ids)}>
              Request access ({ids.length})
            </button>
            <button type="button" className="btn-sm" disabled={busy || ids.length === 0} onClick={() => void useBridge()} data-testid="bridge-use">
              Use bridge
            </button>
            <label className="muted">
              <input type="checkbox" checked={mapAccounts} onChange={(e) => setMapAccounts(e.target.checked)} />{' '}
              Put characters with no account into their bridge account
            </label>
            <button
              type="button"
              className="ghost btn-sm"
              disabled={busy || !selectedRows.some((c) => c.authSource === 'bridge')}
              onClick={() => void useSso()}
            >
              Back to MCO login
            </button>
            <button
              type="button"
              className="ghost btn-sm"
              disabled={busy || !selectedRows.some((c) => c.authSource === 'bridge' && c.hasSsoLogin)}
              onClick={forgetLogins}
            >
              Delete MCO logins…
            </button>
          </div>
          {note && <p className="muted">{note}</p>}

          <table className="data-table" data-testid="bridge-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Select all shown"
                    checked={allShownSelected}
                    onChange={() =>
                      setSelected(allShownSelected ? new Set() : new Set(rows.map((c) => c.id)))
                    }
                  />
                </th>
                <th>Character</th>
                <th>Bridge account</th>
                <th>MCO reads via</th>
                <th>Access</th>
                <th>MCO login</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const chip = GRANT_CHIP[c.grant];
                return (
                  <tr key={c.id} onClick={() => toggle(c.id)} className={selected.has(c.id) ? 'is-selected' : undefined}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Select ${c.name}`}
                        checked={selected.has(c.id)}
                        onChange={() => toggle(c.id)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </td>
                    <td>{c.name}</td>
                    <td>{c.bridgeAccountName ?? '—'}</td>
                    <td>
                      {c.authSource === 'bridge' ? (
                        <span className="chip">Bridge</span>
                      ) : c.authSource === 'sso' ? (
                        'Own login'
                      ) : (
                        <span className="muted">Not in MCO</span>
                      )}
                    </td>
                    <td>{chip ? <span className={chip.className}>{chip.label}</span> : '—'}</td>
                    <td>{c.hasSsoLogin ? 'Stored' : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
      {!connected && note && <p className="muted">{note}</p>}
    </div>
  );
}
