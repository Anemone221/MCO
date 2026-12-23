import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { AttentionKind, AttentionRow, AttentionSubject } from '@shared/types';
import { mco } from '../lib/ipc';
import { formatTimeUntil } from '../lib/format';
import { useMcoData } from '../lib/useMcoData';
import { useNow } from '../lib/useNow';
import { ChevronIcon } from './icons';

interface KindInfo {
  tone: 'danger' | 'warn' | 'neutral';
  one: string;
  many: string;
  /** Where it gets fixed. Queues and mail are dealt with in game, so those only list names. */
  action?: { label: string; to: string; state?: { openSync: true } };
}

const DENS: KindInfo['action'] = { label: 'View dens', to: '/mercenary-dens' };
const SIGN_IN: KindInfo['action'] = {
  label: 'Sign in',
  to: '/settings',
  state: { openSync: true },
};

const KINDS: Record<AttentionKind, KindInfo> = {
  'den-reinforced': { tone: 'danger', one: 'den reinforced', many: 'dens reinforced', action: DENS },
  'den-disabled': { tone: 'danger', one: 'den disabled', many: 'dens disabled', action: DENS },
  'login-expired': { tone: 'danger', one: 'login expired', many: 'logins expired', action: SIGN_IN },
  'queue-drain': {
    tone: 'warn',
    one: 'skill queue about to run dry',
    many: 'skill queues about to run dry',
  },
  'omega-idle': {
    tone: 'warn',
    one: 'Omega account training nobody',
    many: 'Omega accounts training nobody',
    action: { label: 'View accounts', to: '/accounts' },
  },
  'den-anarchy': {
    tone: 'warn',
    one: 'den with high anarchy',
    many: 'dens with high anarchy',
    action: DENS,
  },
  'scope-missing': {
    tone: 'neutral',
    one: 'character missing a scope',
    many: 'characters missing a scope',
    action: SIGN_IN,
  },
  'den-operation': {
    tone: 'neutral',
    one: 'den with an operation waiting',
    many: 'dens with operations waiting',
    action: DENS,
  },
  'unread-mail': {
    tone: 'neutral',
    one: 'character with unread mail',
    many: 'characters with unread mail',
  },
};

/** Names on a closed row; the rest are a count until it is opened. */
const PREVIEW_NAMES = 3;

/** Timers run out and queues shorten without a sync, so re-read now and then. */
const REFRESH_MS = 5 * 60_000;

function preview(subjects: AttentionSubject[]): string {
  // A character with three dens is still one name.
  const names = [...new Set(subjects.map((s) => s.name))];
  const rest = names.length - PREVIEW_NAMES;
  return names.slice(0, PREVIEW_NAMES).join(', ') + (rest > 0 ? ` +${rest}` : '');
}

function Row({ row }: { row: AttentionRow }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { tone, one, many, action } = KINDS[row.kind];
  const count = row.subjects.length;
  return (
    <li className="needs-you__row" data-testid={`needs-you-${row.kind}`}>
      <div className="needs-you__summary">
        <button
          type="button"
          className="plain needs-you__toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className={`needs-you__dot needs-you__dot--${tone}`} />
          <span className="needs-you__text">
            <strong>
              {count} {count === 1 ? one : many}
            </strong>
            <span className="muted">{preview(row.subjects)}</span>
          </span>
          <ChevronIcon open={open} size={14} />
        </button>
        {action && (
          <button
            type="button"
            className="ghost"
            onClick={() => void navigate(action.to, { state: action.state })}
          >
            {action.label}
          </button>
        )}
      </div>
      {open && (
        <ul className="needs-you__subjects">
          {row.subjects.map((s) => (
            <li key={s.key}>
              {s.characterId === null ? (
                s.name
              ) : (
                <Link to={`/character/${s.characterId}`}>{s.name}</Link>
              )}
              <span className="muted">
                {s.place && ` · ${s.place}`}
                {s.deadline && ` · ${formatTimeUntil(s.deadline)}`}
                {s.unread !== null && ` · ${s.unread.toLocaleString()} unread`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** What to do next, one row per kind of problem however many characters have it. */
export default function NeedsYouCard() {
  const refreshTick = Math.floor(useNow() / REFRESH_MS);
  const { data: rows, error } = useMcoData(() => mco.dashboard.attention(), {
    deps: [refreshTick],
    onCharactersChanged: ['sync'],
  });

  return (
    <div className="card" data-testid="needs-you">
      <div className="dashboard-card__head">
        <h3>Needs you {rows && rows.length > 0 && <span className="chip">{rows.length}</span>}</h3>
      </div>
      {error && <div className="error-box">{error}</div>}
      {rows?.length === 0 && <p className="muted">Nothing needs you.</p>}
      {rows && rows.length > 0 && (
        <ul className="needs-you__rows">
          {rows.map((row) => (
            <Row key={row.kind} row={row} />
          ))}
        </ul>
      )}
    </div>
  );
}
