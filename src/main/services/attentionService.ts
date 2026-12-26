import type { AttentionKind, AttentionRow, AttentionSubject } from '@shared/types';
import { reauthQueue } from '@shared/reauthQueue';
import { ESI_SCOPES } from '../config';
import { missingScopes } from '../auth/scopeStatus';
import { grantedScopesByCharacter } from '../auth/token-store';
import { listAuthSources } from '../db/repositories/bridge';
import { listUnreadMail } from '../db/repositories/characterMail';
import { listCharacters } from '../db/repositories/characters';
import { getInvalidTokenIds } from '../db/repositories/tokens';
import { findIdleOmegaAccounts } from '../notifications/idleOmega';
import { findQueueDrainWarnings } from '../notifications/queueDrain';
import { omegaAccountCandidates, queueDrainCandidates } from './fleetCandidates';
import { buildMercenaryBoard } from './mercenaryService';

/** Row order on the card: what is being lost soonest, down to what can wait. */
const ORDER: readonly AttentionKind[] = [
  'den-reinforced',
  'den-disabled',
  'login-expired',
  'queue-drain',
  'omega-idle',
  'den-anarchy',
  'scope-missing',
  'den-operation',
  'unread-mail',
];

/** `denAttention`'s score → the row a den belongs to. Zero is a den doing its job. */
const DEN_KINDS: Partial<Record<number, AttentionKind>> = {
  4: 'den-reinforced',
  3: 'den-disabled',
  2: 'den-anarchy',
  1: 'den-operation',
};

/**
 * What needs the user now. Unlike the bell this is state, not events: a row is
 * computed from stored data on every read and is gone once the cause is. Every
 * rule is the one its own page or notification already uses.
 */
export function buildAttention(now: number = Date.now()): AttentionRow[] {
  const rows = new Map<AttentionKind, AttentionSubject[]>();
  const add = (kind: AttentionKind, subject: AttentionSubject): void => {
    const subjects = rows.get(kind);
    if (subjects) subjects.push(subject);
    else rows.set(kind, [subject]);
  };

  for (const den of buildMercenaryBoard(new Date(now)).dens) {
    const kind = DEN_KINDS[den.attention];
    if (!kind) continue;
    add(kind, {
      key: `den:${den.denId}`,
      characterId: den.characterId,
      name: den.characterName,
      place: den.planetName,
      deadline: den.reinforcementEnd,
      unread: null,
    });
  }

  const invalid = getInvalidTokenIds();
  const scopes = grantedScopesByCharacter();
  const sources = listAuthSources();
  const signIns = reauthQueue(
    listCharacters().map((c) => ({
      characterId: c.id,
      characterName: c.name,
      state: invalid.has(c.id) ? ('login-expired' as const) : ('ok' as const),
      missingScopes: missingScopes(scopes.get(c.id) ?? [], ESI_SCOPES),
      authSource: sources.get(c.id) ?? 'sso',
    })),
  );
  for (const entry of signIns) {
    add(entry.reason, {
      key: `character:${entry.characterId}`,
      characterId: entry.characterId,
      name: entry.characterName,
      place: null,
      deadline: null,
      unread: null,
    });
  }

  const drains = findQueueDrainWarnings(queueDrainCandidates(now), now);
  drains.sort((a, b) => Date.parse(a.finishDate) - Date.parse(b.finishDate));
  for (const drain of drains) {
    add('queue-drain', {
      key: `character:${drain.characterId}`,
      characterId: drain.characterId,
      name: drain.characterName,
      place: null,
      deadline: drain.finishDate,
      unread: null,
    });
  }

  for (const account of findIdleOmegaAccounts(omegaAccountCandidates(now))) {
    add('omega-idle', {
      key: `account:${account.accountId}`,
      characterId: null,
      name: account.accountLabel,
      place: null,
      deadline: null,
      unread: null,
    });
  }

  for (const mail of listUnreadMail()) {
    add('unread-mail', {
      key: `character:${mail.characterId}`,
      characterId: mail.characterId,
      name: mail.characterName,
      place: null,
      deadline: null,
      unread: mail.unreadCount,
    });
  }

  return ORDER.flatMap((kind) => {
    const subjects = rows.get(kind);
    return subjects ? [{ kind, subjects }] : [];
  });
}
