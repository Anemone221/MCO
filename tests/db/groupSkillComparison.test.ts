import { describe, expect, it } from 'vitest';
import { ensureCharacter } from '@main/db/repositories/characters';
import { addMembers, createGroup } from '@main/db/repositories/groups';
import {
  replaceCategories,
  replaceGroups,
  replaceSkillRanks,
  replaceTypes,
} from '@main/db/repositories/sde';
import { replaceSkills } from '@main/db/repositories/skills';
import { buildGroupSkillComparison } from '@main/services/groupSkillService';
import { useFreshProfile } from './support/profile';

const ALICE = 90000001;
const BOB = 90000002;
const OUTSIDER = 90000003;

const GUNNERY = 3300;
const UNKNOWN = 999999;

/** Gunnery with rank 1: 45,255 SP at IV and 256,000 at V. */
function seedGunnery(): void {
  replaceCategories([{ id: 16, name: 'Skill', published: 1 }]);
  replaceGroups([{ id: 255, name: 'Gunnery', published: 1, categoryId: 16 }]);
  replaceTypes([
    {
      id: GUNNERY,
      name: 'Gunnery',
      published: 1,
      groupId: 255,
      marketGroupId: null,
      metaGroupId: null,
      volume: null,
    },
  ]);
  replaceSkillRanks([{ skillTypeId: GUNNERY, rank: 1 }]);
}

function skill(skillTypeId: number, trainedLevel: number, sp: number, activeLevel = trainedLevel) {
  return { skillTypeId, sp, trainedLevel, activeLevel };
}

/** A group holding Alice and Bob; the outsider is tracked but not a member. */
function seedFleet(): number {
  ensureCharacter(BOB, 'Bob');
  ensureCharacter(ALICE, 'Alice');
  ensureCharacter(OUTSIDER, 'Outsider');
  const { id } = createGroup('Fleet', null);
  addMembers(id, [ALICE, BOB]);
  return id;
}

describe('group skill comparison', () => {
  useFreshProfile();

  it('lists members by name with their trained levels, and nobody else', () => {
    seedGunnery();
    const groupId = seedFleet();
    // Lapsed to Alpha: V trained, IV usable.
    replaceSkills(ALICE, [skill(GUNNERY, 5, 256000, 4)]);
    replaceSkills(OUTSIDER, [skill(UNKNOWN, 5, 1)]);

    expect(buildGroupSkillComparison(groupId)).toEqual({
      groupId,
      groupName: 'Fleet',
      members: [
        {
          characterId: ALICE,
          characterName: 'Alice',
          skills: { [GUNNERY]: { level: 5, sp: 256000, percent: 0, spToNext: null } },
        },
        // Never synced: unknown, not untrained.
        { characterId: BOB, characterName: 'Bob', skills: null },
      ],
      skills: [{ skillTypeId: GUNNERY, name: 'Gunnery', groupName: 'Gunnery' }],
    });
  });

  it('reports SP banked toward the next level', () => {
    seedGunnery();
    const groupId = seedFleet();
    replaceSkills(ALICE, [skill(GUNNERY, 4, 45255 + 105373)]);
    // EVE rounds a finished level up: 1 SP over is not partial training.
    replaceSkills(BOB, [skill(GUNNERY, 4, 45256)]);

    const [alice, bob] = buildGroupSkillComparison(groupId).members;

    expect(alice!.skills![GUNNERY]).toMatchObject({ level: 4, percent: 50, spToNext: 105372 });
    expect(bob!.skills![GUNNERY]).toMatchObject({ level: 4, percent: 0 });
  });

  it('keeps a skill the static data does not know, without guessing its progress', () => {
    const groupId = seedFleet();
    replaceSkills(ALICE, [skill(UNKNOWN, 2, 5000)]);

    const { members, skills } = buildGroupSkillComparison(groupId);

    expect(skills).toEqual([
      { skillTypeId: UNKNOWN, name: `Skill ${UNKNOWN}`, groupName: null },
    ]);
    expect(members[0]!.skills![UNKNOWN]).toEqual({
      level: 2,
      sp: 5000,
      percent: 0,
      spToNext: null,
    });
  });

  it('refuses an unknown group', () => {
    expect(() => buildGroupSkillComparison(404)).toThrow('Unknown group 404');
  });
});
