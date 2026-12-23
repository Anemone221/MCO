import type { TimelineEvent } from '@shared/types';
import { listCharacterFatigue } from '../db/repositories/characterFatigue';
import { listCharacters } from '../db/repositories/characters';
import { isOpenOperation } from '../mercenary/den';
import { cloneJumpCooldowns, trainingQueues } from './fleetCandidates';
import { buildMercenaryBoard } from './mercenaryService';

/**
 * Every timer running across the fleet: training queues, jump fatigue, clone
 * jump cooldowns, den reinforcements and operation offers. One event per
 * character or den at most per kind, so the list stays a few hundred long
 * however full the queues are. The renderer decides what fits on screen.
 */
export function buildTimeline(now: number = Date.now()): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const names = new Map(listCharacters().map((c) => [c.id, c.name]));

  for (const [characterId, queue] of trainingQueues(now)) {
    const characterName = names.get(characterId);
    const end = queue.reduce<string | null>((last, entry) => entry.finishDate ?? last, null);
    if (characterName === undefined || end === null) continue;
    events.push({
      key: `queue:${characterId}`,
      kind: 'queue',
      characterId,
      characterName,
      place: null,
      start: queue[0]?.startDate ?? null,
      end,
    });
  }

  for (const row of listCharacterFatigue()) {
    const characterName = names.get(row.characterId);
    if (characterName === undefined || row.jumpFatigueExpireDate === null) continue;
    events.push({
      key: `fatigue:${row.characterId}`,
      kind: 'fatigue',
      characterId: row.characterId,
      characterName,
      place: null,
      start: row.lastJumpDate,
      end: row.jumpFatigueExpireDate,
    });
  }

  for (const cooldown of cloneJumpCooldowns()) {
    events.push({
      key: `clone-jump:${cooldown.characterId}`,
      kind: 'clone-jump',
      characterId: cooldown.characterId,
      characterName: cooldown.characterName,
      place: null,
      start: cooldown.lastJump,
      end: cooldown.readyAt,
    });
  }

  for (const den of buildMercenaryBoard(new Date(now)).dens) {
    const common = {
      characterId: den.characterId,
      characterName: den.characterName,
      place: den.planetName,
      start: null,
    };
    if (den.reinforcementEnd !== null) {
      events.push({
        ...common,
        key: `den:${den.denId}`,
        kind: 'den-reinforced',
        end: den.reinforcementEnd,
      });
    }
    for (const operation of den.operations) {
      if (!isOpenOperation(operation.status) || operation.expires === null) continue;
      events.push({
        ...common,
        key: `operation:${operation.operationId}`,
        kind: 'den-operation',
        end: operation.expires,
      });
    }
  }

  // A date that doesn't parse compares false and drops out with the elapsed ones.
  return events.filter((event) => Date.parse(event.end) > now);
}
