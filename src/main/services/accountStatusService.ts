import type { AccountDetection, AccountListEntry } from '@shared/types';
import { detectAccountStates } from '../accounts/cloneState';
import { listAccounts, setAccountOmega } from '../db/repositories/accounts';
import { listCharacterAttributes } from '../db/repositories/characterAttributes';
import {
  assignAccount,
  assignAccountToCharacters,
  listCharacters,
} from '../db/repositories/characters';
import { getAllQueues, listCharactersWithReducedSkills } from '../db/repositories/skills';
import { getSkillTrainingAttributes } from './trainingData';

/**
 * How old a character's last sync may be and still count as evidence. A
 * character whose login expired keeps its last snapshot for ever, and must not
 * hold its account at Alpha months after the player subscribed again.
 */
const EVIDENCE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function isRecent(refreshedAt: string | null, now: number): boolean {
  // SQLite's datetime('now') is UTC without a zone marker.
  return (
    refreshedAt !== null &&
    now - Date.parse(`${refreshedAt.replace(' ', 'T')}Z`) <= EVIDENCE_MAX_AGE_MS
  );
}

/** What the stored ESI data says about each account; inconclusive ones are absent. */
function detectFromDb(now: number): Map<number, AccountDetection> {
  const queues = getAllQueues();
  const attributes = listCharacterAttributes();
  const reduced = listCharactersWithReducedSkills();
  const evidence = listCharacters().flatMap((c) =>
    c.accountId === null || !isRecent(c.refreshedAt, now)
      ? []
      : [
          {
            characterId: c.id,
            characterName: c.name,
            accountId: c.accountId,
            hasReducedSkills: reduced.has(c.id),
            queue: queues.get(c.id) ?? [],
            attributes: attributes.get(c.id) ?? null,
          },
        ],
  );
  const skillIds = new Set(evidence.flatMap((e) => e.queue.map((q) => q.skillTypeId)));
  return detectAccountStates(evidence, getSkillTrainingAttributes([...skillIds]), now);
}

/** Every account, with what was detected about it taking precedence over the stored flag. */
export function listAccountsWithDetection(now = Date.now()): AccountListEntry[] {
  const detected = detectFromDb(now);
  return listAccounts().map((account) => {
    const detection = detected.get(account.id) ?? null;
    return {
      ...account,
      isOmega: detection ? detection.state === 'omega' : account.isOmega,
      detection,
    };
  });
}

/**
 * Write conclusive detections to `accounts.is_omega`. Stored rather than only
 * derived because the evidence goes away: an Omega account whose queues run dry
 * stops showing any, and that is exactly when the idle warning needs the flag.
 * Inconclusive accounts keep the flag they have.
 */
export function applyDetectedAccountStates(now = Date.now()): void {
  const detected = detectFromDb(now);
  for (const account of listAccounts()) {
    const detection = detected.get(account.id);
    if (!detection) continue;
    const isOmega = detection.state === 'omega';
    if (isOmega !== account.isOmega) setAccountOmega(account.id, isOmega);
  }
}

/** Assign a character to an account, which may settle what that account is. */
export function assignCharacterAccount(characterId: number, accountId: number | null): void {
  assignAccount(characterId, accountId);
  applyDetectedAccountStates();
}

/** {@link assignCharacterAccount} for many characters at once. */
export function assignCharactersAccount(characterIds: number[], accountId: number | null): void {
  assignAccountToCharacters(characterIds, accountId);
  applyDetectedAccountStates();
}
