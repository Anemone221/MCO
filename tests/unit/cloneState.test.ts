import { describe, expect, it } from 'vitest';
import {
  detectAccountStates,
  queueSpeed,
  type CloneStateEvidence,
  type QueueSpeedEntry,
} from '@main/accounts/cloneState';
import type { SkillTrainingAttributes } from '@main/fits/cost';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const SKILL = 3300;
const TRAINING = new Map<number, SkillTrainingAttributes>([
  [SKILL, { primary: 'perception', secondary: 'willpower' }],
]);
// 27 + 21 / 2 = 37.5 SP a minute on an Omega.
const ATTRIBUTES = { perception: 27, willpower: 21, intelligence: 17, memory: 17, charisma: 17 };

/** An entry training at `spPerMinute`, starting `startMinutes` from now. */
function entry(spPerMinute: number, startMinutes = -60, minutes = 600): QueueSpeedEntry {
  return {
    skillTypeId: SKILL,
    startDate: new Date(NOW + startMinutes * 60_000).toISOString(),
    finishDate: new Date(NOW + (startMinutes + minutes) * 60_000).toISOString(),
    trainingStartSp: 1000,
    levelEndSp: 1000 + Math.round(spPerMinute * minutes),
  };
}

function character(overrides: Partial<CloneStateEvidence>): CloneStateEvidence {
  return {
    characterId: 1,
    characterName: 'Alice',
    accountId: 10,
    hasReducedSkills: false,
    queue: [],
    attributes: ATTRIBUTES,
    ...overrides,
  };
}

const speed = (...queue: QueueSpeedEntry[]) => queueSpeed(queue, ATTRIBUTES, TRAINING, NOW);
const detect = (...characters: CloneStateEvidence[]) =>
  detectAccountStates(characters, TRAINING, NOW).get(10);

describe('queueSpeed', () => {
  it('tells half speed from full speed', () => {
    expect(speed(entry(18.75))).toBe('half-speed');
    expect(speed(entry(37.5))).toBe('full-speed');
  });

  it('reads a boosted Omega as full speed and a boosted Alpha as undecided', () => {
    expect(speed(entry(55.5))).toBe('full-speed');
    expect(speed(entry(55.5 / 2))).toBeNull();
  });

  it('moves on to the next entry when one is undecided', () => {
    expect(speed(entry(27), entry(18.75, 600))).toBe('half-speed');
  });

  it('ignores finished, paused, very short and SP-less entries', () => {
    expect(speed(entry(18.75, -900))).toBeNull();
    expect(speed({ ...entry(18.75), startDate: null, finishDate: null })).toBeNull();
    expect(speed(entry(18.75, 0, 5))).toBeNull();
    expect(speed({ ...entry(18.75), trainingStartSp: null })).toBeNull();
  });

  it('says nothing without attributes or SDE data for the skill', () => {
    expect(queueSpeed([entry(18.75)], null, TRAINING, NOW)).toBeNull();
    expect(queueSpeed([entry(18.75)], ATTRIBUTES, new Map(), NOW)).toBeNull();
  });
});

describe('detectAccountStates', () => {
  it('detects each indicator, naming the character behind it', () => {
    expect(detect(character({ hasReducedSkills: true }))).toEqual({
      state: 'alpha',
      reason: 'reduced-skills',
      characterId: 1,
      characterName: 'Alice',
    });
    expect(detect(character({ queue: [entry(18.75)] }))?.reason).toBe('half-speed');
    expect(detect(character({ queue: [entry(37.5)] }))?.state).toBe('omega');
  });

  it('makes the account Alpha for one Alpha character, in either order', () => {
    const alpha = character({ hasReducedSkills: true });
    const omega = character({ characterId: 2, queue: [entry(37.5)] });
    expect(detect(alpha, omega)).toMatchObject({ state: 'alpha', characterId: 1 });
    expect(detect(omega, alpha)).toMatchObject({ state: 'alpha', characterId: 1 });
  });

  it('leaves an account with no evidence out rather than calling it Omega', () => {
    expect(detect(character({}))).toBeUndefined();
  });

  it('keeps accounts apart', () => {
    const states = detectAccountStates(
      [
        character({ hasReducedSkills: true }),
        character({ characterId: 2, accountId: 20, queue: [entry(37.5)] }),
      ],
      TRAINING,
      NOW,
    );
    expect(states.get(10)?.state).toBe('alpha');
    expect(states.get(20)?.state).toBe('omega');
  });
});
