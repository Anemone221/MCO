import type { GroupSkillComparison, GroupSkillLevel } from '@shared/types';

/**
 * Diffing trained skills across a group's members (pages/GroupSkills.tsx).
 *
 * Levels are compared as whole hundredths ("values"): IV is 400, and IV with
 * 62% of the way to V trained is 462 when partial training counts. That keeps
 * two characters who display the same from ever comparing as different.
 */

export type SkillDiffView = 'differences' | 'same' | 'all';

export interface SkillDiffMember {
  characterId: number;
  characterName: string;
  /** Skills this member has lower than the reference. */
  behind: number;
}

export interface SkillDiffRow {
  skillTypeId: number;
  name: string;
  groupName: string | null;
  /** One per compared member, in member order; null = skill not injected. */
  cells: Array<GroupSkillLevel | null>;
  /** Each cell's comparison value (hundredths of a level). */
  values: number[];
  min: number;
  max: number;
  /** What the cells are colored against: the group's highest or one member's. */
  reference: number;
  /** The members are not all at the same value. */
  differs: boolean;
}

export interface GroupSkillDiff {
  members: SkillDiffMember[];
  /** Members left out because no skills have been stored for them yet. */
  withoutData: string[];
  rows: SkillDiffRow[];
  counts: Record<SkillDiffView, number>;
  /** The member compared against, or null for the group's highest. */
  referenceId: number | null;
}

function skillValue(cell: GroupSkillLevel | null, countPartial: boolean): number {
  if (!cell) return 0;
  return cell.level * 100 + (countPartial ? cell.percent : 0);
}

export function diffGroupSkills(
  comparison: GroupSkillComparison,
  { referenceId, countPartial }: { referenceId: number | null; countPartial: boolean },
): GroupSkillDiff {
  const compared = comparison.members.flatMap(({ characterId, characterName, skills }) =>
    skills ? [{ characterId, characterName, skills }] : [],
  );
  // -1 when that member left the group or has no skills stored: use the highest.
  const refIndex = compared.findIndex((m) => m.characterId === referenceId);
  const behind = compared.map(() => 0);

  const rows = comparison.skills.map((skill): SkillDiffRow => {
    const cells = compared.map((m) => m.skills[skill.skillTypeId] ?? null);
    const values = cells.map((c) => skillValue(c, countPartial));
    const min = Math.min(...values);
    const max = Math.max(...values);
    const reference = values[refIndex] ?? max;
    values.forEach((value, i) => {
      if (value < reference) behind[i] = (behind[i] ?? 0) + 1;
    });
    return { ...skill, cells, values, min, max, reference, differs: min !== max };
  });

  const differences = rows.filter((r) => r.differs).length;
  return {
    members: compared.map(({ characterId, characterName }, i) => ({
      characterId,
      characterName,
      behind: behind[i] ?? 0,
    })),
    withoutData: comparison.members.filter((m) => !m.skills).map((m) => m.characterName),
    rows,
    counts: { differences, same: rows.length - differences, all: rows.length },
    referenceId: refIndex === -1 ? null : referenceId,
  };
}

export interface SkillDiffFilter {
  view: SkillDiffView;
  search: string;
  /** Skill group name, or '' for all. */
  group: string;
}

export function filterSkillRows(rows: SkillDiffRow[], filter: SkillDiffFilter): SkillDiffRow[] {
  const needle = filter.search.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (filter.view === 'all' || r.differs === (filter.view === 'differences')) &&
      (filter.group === '' || r.groupName === filter.group) &&
      r.name.toLowerCase().includes(needle),
  );
}

/** A column: a fixed one, or a member's by character id. */
export type SkillDiffSortKey = 'name' | 'group' | 'min' | 'max' | 'spread' | number;

export interface SkillDiffSort {
  key: SkillDiffSortKey;
  dir: 'asc' | 'desc';
}

/** Sorted copy; ties always read in skill group, then name order. */
export function sortSkillRows(
  rows: SkillDiffRow[],
  sort: SkillDiffSort,
  members: ReadonlyArray<{ characterId: number }>,
): SkillDiffRow[] {
  const { key } = sort;
  const sign = sort.dir === 'asc' ? 1 : -1;
  const column = members.findIndex((m) => m.characterId === key);
  const byGroup = (a: SkillDiffRow, b: SkillDiffRow): number =>
    (a.groupName ?? '').localeCompare(b.groupName ?? '');
  const primary = (a: SkillDiffRow, b: SkillDiffRow): number => {
    switch (key) {
      case 'name':
        return a.name.localeCompare(b.name);
      case 'group':
        return byGroup(a, b);
      case 'min':
        return a.min - b.min;
      case 'max':
        return a.max - b.max;
      case 'spread':
        return a.max - a.min - (b.max - b.min);
      default:
        return (a.values[column] ?? 0) - (b.values[column] ?? 0);
    }
  };
  return [...rows].sort(
    (a, b) => sign * primary(a, b) || byGroup(a, b) || a.name.localeCompare(b.name),
  );
}
