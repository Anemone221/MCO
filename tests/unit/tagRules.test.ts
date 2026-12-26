import { describe, expect, it } from 'vitest';
import {
  addSkillsToGroups,
  describeRuleGroups,
  flattenGroups,
  groupRules,
  sameRuleGroups,
  skillFamilies,
} from '@renderer/lib/tagRules';

const SKILLS = [
  { skillTypeId: 3347, name: 'Amarr Titan' },
  { skillTypeId: 3346, name: 'Caldari Titan' },
  { skillTypeId: 3344, name: 'Gallente Titan' },
  { skillTypeId: 3345, name: 'Minmatar Titan' },
  { skillTypeId: 3331, name: 'Amarr Frigate' },
  { skillTypeId: 3330, name: 'Caldari Frigate' },
  { skillTypeId: 47867, name: 'Precursor Frigate' },
  { skillTypeId: 34390, name: 'Amarr Tactical Destroyer' },
  { skillTypeId: 21603, name: 'Cynosural Field Theory' },
];

describe('skillFamilies', () => {
  it('groups racial variants of a skill under "<class> (any race)"', () => {
    const families = skillFamilies(SKILLS);
    expect(families.map((f) => f.label)).toEqual(['Frigate (any race)', 'Titan (any race)']);
    expect(families[1]?.skillTypeIds).toEqual([3347, 3346, 3344, 3345]);
    expect(families[0]?.skillTypeIds).toEqual([3331, 3330, 47867]);
  });

  it('skips a racial skill no other race shares, and non-racial skills', () => {
    const labels = skillFamilies(SKILLS).map((f) => f.label);
    expect(labels).not.toContain('Tactical Destroyer (any race)');
    expect(labels.some((l) => l.includes('Cynosural'))).toBe(false);
  });
});

describe('groupRules / flattenGroups', () => {
  it('round-trips grouped rules, treating ungrouped rules as their own row', () => {
    const groups = groupRules([
      { skillTypeId: 21603, minLevel: 5 },
      { skillTypeId: 3347, minLevel: 1, group: 7 },
      { skillTypeId: 3346, minLevel: 1, group: 7 },
    ]);
    expect(groups).toEqual([
      { minLevel: 5, skillTypeIds: [21603] },
      { minLevel: 1, skillTypeIds: [3347, 3346] },
    ]);
    expect(flattenGroups(groups)).toEqual([
      { skillTypeId: 21603, minLevel: 5, group: 1 },
      { skillTypeId: 3347, minLevel: 1, group: 2 },
      { skillTypeId: 3346, minLevel: 1, group: 2 },
    ]);
  });

  it('drops empty rows when flattening', () => {
    expect(flattenGroups([{ minLevel: 3, skillTypeIds: [] }])).toEqual([]);
  });
});

describe('sameRuleGroups', () => {
  it('ignores row and alternative order', () => {
    expect(
      sameRuleGroups(
        [
          { minLevel: 5, skillTypeIds: [1, 2] },
          { minLevel: 3, skillTypeIds: [9] },
        ],
        [
          { minLevel: 3, skillTypeIds: [9] },
          { minLevel: 5, skillTypeIds: [2, 1] },
        ],
      ),
    ).toBe(true);
  });

  it('sees a level or membership change', () => {
    expect(sameRuleGroups([{ minLevel: 5, skillTypeIds: [1] }], [{ minLevel: 4, skillTypeIds: [1] }])).toBe(false);
    expect(sameRuleGroups([{ minLevel: 5, skillTypeIds: [1] }], [{ minLevel: 5, skillTypeIds: [1, 2] }])).toBe(false);
  });
});

describe('addSkillsToGroups', () => {
  const start = [
    { minLevel: 5, skillTypeIds: [21603] },
    { minLevel: 1, skillTypeIds: [3347] },
  ];

  it('adds a new row when there is no target', () => {
    const r = addSkillsToGroups(start, [3346, 3344], 4, null);
    expect(r.groups).toEqual([...start, { minLevel: 4, skillTypeIds: [3346, 3344] }]);
    expect(r.target).toBeNull();
  });

  it('adds alternatives to the target row, keeping its level', () => {
    const r = addSkillsToGroups(start, [3346, 3347], 5, 1);
    expect(r.groups[1]).toEqual({ minLevel: 1, skillTypeIds: [3347, 3346] });
    expect(r.target).toBe(1);
  });

  it('moves a skill out of another row, dropping that row if it empties', () => {
    const r = addSkillsToGroups(start, [21603], 5, 1);
    expect(r.groups).toEqual([{ minLevel: 1, skillTypeIds: [3347, 21603] }]);
    expect(r.target).toBe(0);
  });
});

describe('describeRuleGroups', () => {
  it('writes alternatives with "or" and the row level once', () => {
    const names = new Map(SKILLS.map((s) => [s.skillTypeId, s.name]));
    expect(
      describeRuleGroups(
        [
          { minLevel: 5, skillTypeIds: [21603] },
          { minLevel: 1, skillTypeIds: [3347, 3346] },
        ],
        (id) => names.get(id) ?? '?',
        (l) => ['I', 'II', 'III', 'IV', 'V'][l - 1]!,
      ),
    ).toBe('Cynosural Field Theory V, (Amarr Titan or Caldari Titan) I');
  });
});
