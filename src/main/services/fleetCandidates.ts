import { listAccounts } from '../db/repositories/accounts';
import { listCharacters } from '../db/repositories/characters';
import { getAllCloneMeta, getAllJumpClones } from '../db/repositories/clones';
import { getActiveSkillLevels, getAllQueues, type QueueRow } from '../db/repositories/skills';
import { INFOMORPH_SYNCHRONIZING_TYPE_ID, nextCloneJumpDate } from '../clones/jumpCooldown';
import type { OmegaAccountCandidate } from '../notifications/idleOmega';
import type { QueueDrainCandidate } from '../notifications/queueDrain';
import { pendingQueue } from '../skills/queue';

/**
 * What the fleet-wide rules are fed, read from the database once per call.
 * The notifications and the Dashboard both start here, so the bell, the "Needs
 * you" card and the timeline cannot disagree about who is training or cooling
 * down.
 */

/** characterId → the entries still to train, for characters that are training. */
export function trainingQueues(now: number): Map<number, QueueRow[]> {
  const training = new Map<number, QueueRow[]>();
  for (const [characterId, queue] of getAllQueues()) {
    // Finished entries linger in ESI's queue and a paused queue's head carries
    // no finish date; neither is a character that is training.
    const pending = pendingQueue(queue, now);
    if (pending[0]?.finishDate) training.set(characterId, pending);
  }
  return training;
}

export function queueDrainCandidates(now: number): QueueDrainCandidate[] {
  const queues = trainingQueues(now);
  return listCharacters().map((c) => {
    const queue = queues.get(c.id) ?? [];
    return {
      characterId: c.id,
      characterName: c.name,
      finishDate: queue[0]?.finishDate ?? null,
      queueLength: queue.length,
      skillTypeId: queue[0]?.skillTypeId ?? null,
    };
  });
}

export function omegaAccountCandidates(now: number): OmegaAccountCandidate[] {
  const accounts = listAccounts();
  if (accounts.length === 0) return [];
  const characterCounts = new Map<number, number>();
  const trainingCounts = new Map<number, number>();
  const training = trainingQueues(now);
  for (const { id, accountId } of listCharacters()) {
    if (accountId === null) continue;
    characterCounts.set(accountId, (characterCounts.get(accountId) ?? 0) + 1);
    if (training.has(id)) trainingCounts.set(accountId, (trainingCounts.get(accountId) ?? 0) + 1);
  }
  return accounts.map((account) => ({
    accountId: account.id,
    accountLabel: account.label,
    isOmega: account.isOmega,
    characterCount: characterCounts.get(account.id) ?? 0,
    trainingCount: trainingCounts.get(account.id) ?? 0,
  }));
}

export interface CloneJumpCooldown {
  characterId: number;
  characterName: string;
  lastJump: string;
  /** When the next jump is allowed; possibly already past. */
  readyAt: string;
}

/**
 * Every clone-jump cooldown worth knowing about. Characters with no jump clones
 * are skipped: the cooldown is real but there is nowhere to jump. So are those
 * that never clone-jumped, who have no cooldown at all.
 */
export function cloneJumpCooldowns(): CloneJumpCooldown[] {
  const meta = getAllCloneMeta();
  const jumpClones = getAllJumpClones();
  const infomorphLevels = getActiveSkillLevels(INFOMORPH_SYNCHRONIZING_TYPE_ID);
  return listCharacters().flatMap((c) => {
    const lastJump = meta.get(c.id)?.lastCloneJumpDate ?? null;
    if (lastJump === null || (jumpClones.get(c.id)?.length ?? 0) === 0) return [];
    // Same math as the Roster and Clones pages, so everything agrees with the
    // "JC ready" the user reads there.
    const readyAt = nextCloneJumpDate(lastJump, infomorphLevels.get(c.id) ?? 0);
    if (readyAt === null) return [];
    return [{ characterId: c.id, characterName: c.name, lastJump, readyAt }];
  });
}
