import type { AccountDetection, CloneStateReason } from '@shared/types';
import { spPerMinute, type NeuralAttributes, type SkillTrainingAttributes } from '../fits/cost';
import { isQueueEntryFinished } from '../skills/queue';

/**
 * Inferring Alpha/Omega. ESI never states a subscription, but two things it
 * does report give one away:
 *
 * - An Alpha's skills above the Alpha caps keep their trained level and lose
 *   their *active* one. Nothing does that to an Omega.
 * - An Alpha trains at exactly half speed, which shows in the skill queue: SP
 *   to train over the time between its dates. Full speed means Omega.
 *
 * Neither need be present: an idle character with no capped skills says
 * nothing, and "nothing" is reported as null, never as Omega.
 */

/** A skill-queue entry, as far as its training speed is concerned. */
export interface QueueSpeedEntry {
  skillTypeId: number;
  startDate: string | null;
  finishDate: string | null;
  /** SP in the skill at `startDate`; null when not known. */
  trainingStartSp?: number | null;
  /** SP in the skill at `finishDate`; null when not known. */
  levelEndSp?: number | null;
}

export interface CloneStateEvidence {
  characterId: number;
  characterName: string;
  accountId: number;
  /** Some skill's active level is below its trained level. */
  hasReducedSkills: boolean;
  queue: QueueSpeedEntry[];
  /** Null until synced. */
  attributes: NeuralAttributes | null;
}

/**
 * Observed speed over the speed the attributes predict. The gap between the
 * bands is deliberate: a booster, or a remap or implant swap ESI has reported
 * on one route and not yet the other, can move the ratio, but not from one
 * band into the other. In between, the entry is inconclusive.
 */
const HALF_SPEED_MIN = 0.45;
const HALF_SPEED_MAX = 0.55;
const FULL_SPEED_MIN = 0.95;

/** Below this, whole-SP and whole-second rounding is too large a share of the speed. */
const MIN_ENTRY_MINUTES = 10;

function entrySpeedRatio(
  entry: QueueSpeedEntry,
  attributes: NeuralAttributes,
  training: SkillTrainingAttributes,
): number | null {
  if (!entry.startDate || !entry.finishDate) return null;
  if (entry.trainingStartSp == null || entry.levelEndSp == null) return null;
  const minutes = (Date.parse(entry.finishDate) - Date.parse(entry.startDate)) / 60_000;
  const sp = entry.levelEndSp - entry.trainingStartSp;
  const expected = spPerMinute(attributes, training);
  if (!(minutes >= MIN_ENTRY_MINUTES) || sp <= 0 || expected <= 0) return null;
  return sp / minutes / expected;
}

/** What the first conclusive unfinished queue entry says; null when none is. */
export function queueSpeed(
  queue: QueueSpeedEntry[],
  attributes: NeuralAttributes | null,
  skillAttributes: ReadonlyMap<number, SkillTrainingAttributes>,
  now: number,
): 'half-speed' | 'full-speed' | null {
  if (attributes === null) return null;
  for (const entry of queue) {
    // A finished entry trained under whatever the account was back then.
    if (isQueueEntryFinished(entry, now)) continue;
    const training = skillAttributes.get(entry.skillTypeId);
    if (!training) continue;
    const ratio = entrySpeedRatio(entry, attributes, training);
    if (ratio === null) continue;
    if (ratio >= HALF_SPEED_MIN && ratio <= HALF_SPEED_MAX) return 'half-speed';
    if (ratio >= FULL_SPEED_MIN) return 'full-speed';
  }
  return null;
}

/**
 * Each account's state, keyed by account id; accounts with no conclusive
 * character are absent. A subscription covers the whole account, so one Alpha
 * character makes the account Alpha, whatever its siblings suggest.
 */
export function detectAccountStates(
  characters: CloneStateEvidence[],
  skillAttributes: ReadonlyMap<number, SkillTrainingAttributes>,
  now: number,
): Map<number, AccountDetection> {
  const result = new Map<number, AccountDetection>();
  for (const character of characters) {
    const reason: CloneStateReason | null = character.hasReducedSkills
      ? 'reduced-skills'
      : queueSpeed(character.queue, character.attributes, skillAttributes, now);
    if (reason === null) continue;
    const state = reason === 'full-speed' ? 'omega' : 'alpha';
    const known = result.get(character.accountId);
    if (known && (known.state === 'alpha' || state === 'omega')) continue;
    result.set(character.accountId, {
      state,
      reason,
      characterId: character.characterId,
      characterName: character.characterName,
    });
  }
  return result;
}
