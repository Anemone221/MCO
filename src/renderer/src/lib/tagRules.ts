import type { TagSkillRule } from '@shared/types';

/**
 * A tag's auto-assign rules as the editor shows them: one requirement per
 * group, met by any one of its skills at (at least) `minLevel`. Every group
 * must be met. The editor keeps one level per group; on disk each rule row
 * carries its own (`tag_skill_rules.min_level`), all set to the group's.
 */
export interface RuleGroup {
  minLevel: number;
  skillTypeIds: number[];
}

/** A skill as the rule editor offers it. */
export interface SkillOption {
  skillTypeId: number;
  name: string;
}

/**
 * A non-racial skill family ("Titan (any race)"): every racial variant of one
 * skill, picked as a single requirement.
 */
export interface SkillFamily {
  label: string;
  skillTypeIds: number[];
}

/**
 * Race (or faction) prefixes EVE puts on racial skills: "Amarr Titan",
 * "Precursor Frigate". A skill named "<prefix> <rest>" joins the "<rest>"
 * family.
 */
const RACE_PREFIXES = [
  'Amarr',
  'Caldari',
  'Gallente',
  'Minmatar',
  'Precursor',
  'Triglavian',
  'EDENCOM',
  'ORE',
  'Jove',
];

/**
 * Racial skill families found in the skill list — "Frigate", "Titan",
 * "Carrier", "Strategic Cruiser", also non-ship ones like "Drone
 * Specialization". Read from the SDE's names rather than hard-coded, so a
 * patch that adds a race's variant joins its family on the next import. A
 * family needs at least two members: one racial skill is just that skill.
 */
export function skillFamilies(skills: SkillOption[]): SkillFamily[] {
  const byRest = new Map<string, SkillOption[]>();
  for (const s of skills) {
    const prefix = RACE_PREFIXES.find((p) => s.name.startsWith(`${p} `));
    if (!prefix) continue;
    const rest = s.name.slice(prefix.length + 1).trim();
    if (!rest) continue;
    const list = byRest.get(rest) ?? [];
    list.push(s);
    byRest.set(rest, list);
  }
  return [...byRest.entries()]
    .filter(([, members]) => members.length >= 2)
    .map(([rest, members]) => ({
      label: `${rest} (any race)`,
      skillTypeIds: members
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((m) => m.skillTypeId),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Stored rules → editor groups, in stored order. An ungrouped rule stands alone. */
export function groupRules(rules: TagSkillRule[]): RuleGroup[] {
  const groups: RuleGroup[] = [];
  const byKey = new Map<number, RuleGroup>();
  for (const r of rules) {
    if (r.group === undefined) {
      groups.push({ minLevel: r.minLevel, skillTypeIds: [r.skillTypeId] });
      continue;
    }
    const existing = byKey.get(r.group);
    if (existing) {
      if (!existing.skillTypeIds.includes(r.skillTypeId)) existing.skillTypeIds.push(r.skillTypeId);
    } else {
      const g = { minLevel: r.minLevel, skillTypeIds: [r.skillTypeId] };
      byKey.set(r.group, g);
      groups.push(g);
    }
  }
  return groups;
}

/** Editor groups → the rules `tags.setSkillRules` stores. Empty groups are dropped. */
export function flattenGroups(groups: RuleGroup[]): TagSkillRule[] {
  return groups
    .filter((g) => g.skillTypeIds.length > 0)
    .flatMap((g, i) =>
      g.skillTypeIds.map((skillTypeId) => ({ skillTypeId, minLevel: g.minLevel, group: i + 1 })),
    );
}

function groupKey(g: RuleGroup): string {
  return `${g.minLevel}:${[...g.skillTypeIds].sort((a, b) => a - b).join(',')}`;
}

/** Same requirements, ignoring order — drives the editor's "nothing to save" state. */
export function sameRuleGroups(a: RuleGroup[], b: RuleGroup[]): boolean {
  const ka = a.filter((g) => g.skillTypeIds.length > 0).map(groupKey).sort();
  const kb = b.filter((g) => g.skillTypeIds.length > 0).map(groupKey).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
}

/**
 * Add skills to the draft: as a new requirement when `target` is null, or as
 * alternatives to the group at index `target`. A skill appears in one group
 * only, so adding it moves it out of any other; a group that empties is
 * dropped. Returns the new groups and where `target` now sits (null if the
 * target itself was dropped, which cannot happen while it gains skills).
 */
export function addSkillsToGroups(
  groups: RuleGroup[],
  skillTypeIds: number[],
  minLevel: number,
  target: number | null,
): { groups: RuleGroup[]; target: number | null } {
  const adding = new Set(skillTypeIds);
  let next: RuleGroup[] = groups.map((g, i) =>
    i === target
      ? {
          ...g,
          skillTypeIds: [
            ...g.skillTypeIds,
            ...skillTypeIds.filter((id) => !g.skillTypeIds.includes(id)),
          ],
        }
      : { ...g, skillTypeIds: g.skillTypeIds.filter((id) => !adding.has(id)) },
  );
  if (target === null || target < 0 || target >= groups.length) {
    next.push({ minLevel, skillTypeIds: [...new Set(skillTypeIds)] });
  }
  const kept = next.map((g, i) => ({ g, i })).filter(({ g }) => g.skillTypeIds.length > 0);
  next = kept.map(({ g }) => g);
  const newTarget = target === null ? -1 : kept.findIndex(({ i }) => i === target);
  return { groups: next, target: newTarget < 0 ? null : newTarget };
}

/** "Cynosural Field Theory V, Amarr Titan or Caldari Titan IV" — a tag's rules on one line. */
export function describeRuleGroups(
  groups: RuleGroup[],
  nameOf: (skillTypeId: number) => string,
  roman: (level: number) => string,
): string {
  return groups
    .filter((g) => g.skillTypeIds.length > 0)
    .map((g) => {
      const names = g.skillTypeIds.map(nameOf);
      const level = roman(g.minLevel);
      return names.length === 1 ? `${names[0]} ${level}` : `(${names.join(' or ')}) ${level}`;
    })
    .join(', ');
}
