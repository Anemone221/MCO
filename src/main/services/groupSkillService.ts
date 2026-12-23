import type { GroupSkillComparison, GroupSkillLevel } from '@shared/types';
import { listCharacters } from '../db/repositories/characters';
import { getGroup } from '../db/repositories/groups';
import { getSkillRanks, getSkillTypes } from '../db/repositories/sde';
import { getSkillsForGroup, type CharacterSkill } from '../db/repositories/skills';
import { spForLevel } from '../fits/analyze';

/**
 * A stored skill with its training toward the next level. `rank` is undefined
 * when the static data has none, which leaves the progress out rather than
 * guessing it from a default rank.
 */
function toSkillLevel(skill: CharacterSkill, rank: number | undefined): GroupSkillLevel {
  const level = skill.trainedLevel;
  if (rank === undefined || level >= 5) {
    return { level, sp: skill.sp, percent: 0, spToNext: null };
  }
  const from = spForLevel(rank, level);
  const to = spForLevel(rank, level + 1);
  // Whole percents, rounded down: EVE rounds a level's SP up and spForLevel to
  // nearest, so a level just finished can hold 1 SP over our figure. Capped at
  // 99 because only EVE says when the next level is reached.
  const percent = Math.floor(((skill.sp - from) / (to - from)) * 100);
  return {
    level,
    sp: skill.sp,
    percent: Math.min(99, Math.max(0, percent)),
    spToNext: Math.max(0, to - skill.sp),
  };
}

/**
 * Every skill any member of the group has, with each member's trained level —
 * the data behind the group's skill comparison page. Reads only what the last
 * sync stored; the diffing itself is the renderer's (`lib/groupSkillDiff.ts`).
 */
export function buildGroupSkillComparison(groupId: number): GroupSkillComparison {
  const group = getGroup(groupId);
  if (!group) throw new Error(`Unknown group ${groupId}`);

  const memberIds = new Set(group.characterIds);
  const skillsByMember = getSkillsForGroup(groupId);
  const skillIds = [...new Set([...skillsByMember.values()].flatMap((s) => [...s.keys()]))];
  const types = new Map(getSkillTypes(skillIds).map((t) => [t.skillTypeId, t]));
  const ranks = getSkillRanks(skillIds);

  return {
    groupId,
    groupName: group.name,
    members: listCharacters()
      .filter((c) => memberIds.has(c.id))
      .map((c) => {
        const skills = skillsByMember.get(c.id);
        return {
          characterId: c.id,
          characterName: c.name,
          skills: skills
            ? Object.fromEntries(
                [...skills].map(([id, skill]) => [id, toSkillLevel(skill, ranks.get(id))]),
              )
            : null,
        };
      }),
    skills: skillIds.map((id) => ({
      skillTypeId: id,
      name: types.get(id)?.name ?? `Skill ${id}`,
      groupName: types.get(id)?.groupName ?? null,
    })),
  };
}
