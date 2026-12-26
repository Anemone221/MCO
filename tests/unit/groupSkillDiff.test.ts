import { describe, expect, it } from 'vitest';
import {
  diffGroupSkills,
  filterSkillRows,
  sortSkillRows,
  type GroupSkillDiff,
} from '@renderer/lib/groupSkillDiff';
import type { GroupSkillComparison, GroupSkillLevel } from '@shared/types';

const ALICE = 1;
const BOB = 2;
const CARA = 3;
const NEW = 4;

const GUNNERY = 10;
const HULLS = 11;
const CYNO = 12;

function at(level: number, percent = 0): GroupSkillLevel {
  return { level, sp: 0, percent, spToNext: null };
}

/**
 * Gunnery: V / III / V. Hull Upgrades: IV everywhere, Bob 62% toward V.
 * Cyno: only Cara has it injected, untrained. NEW has never synced.
 */
const COMPARISON: GroupSkillComparison = {
  groupId: 7,
  groupName: 'Fleet',
  members: [
    { characterId: ALICE, characterName: 'Alice', skills: { [GUNNERY]: at(5), [HULLS]: at(4) } },
    { characterId: BOB, characterName: 'Bob', skills: { [GUNNERY]: at(3), [HULLS]: at(4, 62) } },
    {
      characterId: CARA,
      characterName: 'Cara',
      skills: { [GUNNERY]: at(5), [HULLS]: at(4), [CYNO]: at(0) },
    },
    { characterId: NEW, characterName: 'Newbie', skills: null },
  ],
  skills: [
    { skillTypeId: GUNNERY, name: 'Gunnery', groupName: 'Gunnery' },
    { skillTypeId: HULLS, name: 'Hull Upgrades', groupName: 'Armor' },
    { skillTypeId: CYNO, name: 'Cynosural Field Theory', groupName: 'Navigation' },
  ],
};

function diff(referenceId: number | null = null, countPartial = false): GroupSkillDiff {
  return diffGroupSkills(COMPARISON, { referenceId, countPartial });
}

const row = (d: GroupSkillDiff, id: number) => d.rows.find((r) => r.skillTypeId === id)!;
const behind = (d: GroupSkillDiff) => d.members.map((m) => m.behind);

describe('diffGroupSkills', () => {
  it('finds the skills whose whole levels differ', () => {
    const d = diff();

    expect(row(d, GUNNERY)).toMatchObject({ min: 300, max: 500, reference: 500, differs: true });
    expect(row(d, HULLS).differs).toBe(false);
    expect(d.counts).toEqual({ differences: 1, same: 2, all: 3 });
    expect(behind(d)).toEqual([0, 1, 0]);
  });

  it('leaves out a member with no skill data instead of reading it as untrained', () => {
    const d = diff();

    expect(d.members.map((m) => m.characterName)).toEqual(['Alice', 'Bob', 'Cara']);
    expect(d.withoutData).toEqual(['Newbie']);
  });

  it('counts partial training only when asked to', () => {
    const d = diff(null, true);

    expect(row(d, HULLS)).toMatchObject({ min: 400, max: 462, differs: true });
    expect(behind(d)).toEqual([1, 1, 1]);
  });

  it('treats injected-but-untrained like not injected, but keeps them apart in the cells', () => {
    const cyno = row(diff(), CYNO);

    expect(cyno.differs).toBe(false);
    expect(cyno.cells).toEqual([null, null, at(0)]);
  });

  it('counts a skill a member lacks as level 0', () => {
    const d = diffGroupSkills(
      {
        ...COMPARISON,
        members: [
          { characterId: ALICE, characterName: 'Alice', skills: { [GUNNERY]: at(1) } },
          { characterId: BOB, characterName: 'Bob', skills: { [HULLS]: at(1) } },
        ],
      },
      { referenceId: null, countPartial: false },
    );

    expect(row(d, GUNNERY).values).toEqual([100, 0]);
    expect(behind(d)).toEqual([1, 1]);
  });

  it('compares against one member, who others can be ahead of', () => {
    const d = diff(BOB);

    expect(d.referenceId).toBe(BOB);
    expect(row(d, GUNNERY)).toMatchObject({ reference: 300, max: 500, differs: true });
    expect(behind(d)).toEqual([0, 0, 0]);
  });

  it('falls back to the highest when the reference is gone or has no data', () => {
    for (const id of [99, NEW]) {
      const d = diff(id);
      expect(d.referenceId).toBeNull();
      expect(row(d, GUNNERY).reference).toBe(500);
    }
  });

  it('copes with nobody to compare', () => {
    const d = diffGroupSkills(
      { groupId: 7, groupName: 'Fleet', members: [], skills: [] },
      { referenceId: null, countPartial: false },
    );

    expect(d).toMatchObject({ members: [], rows: [], counts: { all: 0 } });
  });
});

describe('filterSkillRows', () => {
  const ids = (filter: Partial<Parameters<typeof filterSkillRows>[1]>) =>
    filterSkillRows(diff().rows, { view: 'all', search: '', group: '', ...filter }).map(
      (r) => r.skillTypeId,
    );

  it('narrows by view, name and skill group', () => {
    expect(ids({})).toEqual([GUNNERY, HULLS, CYNO]);
    expect(ids({ view: 'differences' })).toEqual([GUNNERY]);
    expect(ids({ view: 'same' })).toEqual([HULLS, CYNO]);
    expect(ids({ search: ' UPGRADES ' })).toEqual([HULLS]);
    expect(ids({ group: 'Navigation' })).toEqual([CYNO]);
  });
});

describe('sortSkillRows', () => {
  const d = diff();
  const ids = (key: Parameters<typeof sortSkillRows>[1]['key'], dir: 'asc' | 'desc') =>
    sortSkillRows(d.rows, { key, dir }, d.members).map((r) => r.skillTypeId);

  it('puts the biggest spread first, ties by skill group', () => {
    expect(ids('spread', 'desc')).toEqual([GUNNERY, HULLS, CYNO]);
  });

  it('sorts by name and by one member', () => {
    expect(ids('name', 'asc')).toEqual([CYNO, GUNNERY, HULLS]);
    // Bob: Hull Upgrades IV, Gunnery III, no cyno.
    expect(ids(BOB, 'desc')).toEqual([HULLS, GUNNERY, CYNO]);
  });
});
