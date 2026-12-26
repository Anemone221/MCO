import type { SkillCalendarEntry, SkillGroupSp } from '@shared/types';
import { spForLevel } from '../../fits/analyze';
import { getDb } from '../index';

export interface SkillRow {
  skillTypeId: number;
  sp: number;
  trainedLevel: number;
  activeLevel: number;
}

export interface QueueRow {
  position: number;
  skillTypeId: number;
  finishLevel: number;
  startDate: string | null;
  finishDate: string | null;
  /** SP in the skill at `startDate`; null when ESI omits it. */
  trainingStartSp?: number | null;
  /** SP in the skill once this level is done; null when ESI omits it. */
  levelEndSp?: number | null;
}

/** Replace the full trained-skill set for a character in one transaction. */
export function replaceSkills(characterId: number, skills: SkillRow[]): void {
  const db = getDb();
  const del = db.prepare('DELETE FROM character_skills WHERE character_id = ?');
  const ins = db.prepare(
    `INSERT INTO character_skills (character_id, skill_type_id, sp, trained_level, active_level)
     VALUES (?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    del.run(characterId);
    for (const s of skills) {
      ins.run(characterId, s.skillTypeId, s.sp, s.trainedLevel, s.activeLevel);
    }
  })();
}

/** Replace the full skill queue for a character in one transaction. */
export function replaceQueue(characterId: number, queue: QueueRow[]): void {
  const db = getDb();
  const del = db.prepare('DELETE FROM skill_queue WHERE character_id = ?');
  const ins = db.prepare(
    `INSERT INTO skill_queue
       (character_id, position, skill_type_id, finish_level, start_date, finish_date,
        training_start_sp, level_end_sp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    del.run(characterId);
    for (const q of queue) {
      ins.run(
        characterId,
        q.position,
        q.skillTypeId,
        q.finishLevel,
        q.startDate,
        q.finishDate,
        q.trainingStartSp ?? null,
        q.levelEndSp ?? null,
      );
    }
  })();
}

interface QueueDbRow {
  position: number;
  skill_type_id: number;
  finish_level: number;
  start_date: string | null;
  finish_date: string | null;
  training_start_sp: number | null;
  level_end_sp: number | null;
}

function toQueueRow(r: QueueDbRow): QueueRow {
  return {
    position: r.position,
    skillTypeId: r.skill_type_id,
    finishLevel: r.finish_level,
    startDate: r.start_date,
    finishDate: r.finish_date,
    trainingStartSp: r.training_start_sp,
    levelEndSp: r.level_end_sp,
  };
}

export function getQueue(characterId: number): QueueRow[] {
  const rows = getDb()
    .prepare(
      `SELECT position, skill_type_id, finish_level, start_date, finish_date,
              training_start_sp, level_end_sp
       FROM skill_queue WHERE character_id = ? ORDER BY position`,
    )
    .all(characterId) as QueueDbRow[];
  return rows.map(toQueueRow);
}

/**
 * Every character's skill queue in one read, each in position order. The
 * roster and the notification checks need all of them at once; one query
 * grouped in JS replaces one per character.
 */
export function getAllQueues(): Map<number, QueueRow[]> {
  const rows = getDb()
    .prepare(
      `SELECT character_id, position, skill_type_id, finish_level, start_date, finish_date,
              training_start_sp, level_end_sp
       FROM skill_queue ORDER BY character_id, position`,
    )
    .all() as Array<QueueDbRow & { character_id: number }>;
  const map = new Map<number, QueueRow[]>();
  for (const r of rows) {
    const list = map.get(r.character_id) ?? [];
    list.push(toQueueRow(r));
    map.set(r.character_id, list);
  }
  return map;
}

/**
 * A span of `finish_date` values, start inclusive and end exclusive, written the
 * way ESI writes them (`YYYY-MM-DDTHH:MM:SSZ`) because the column is compared as
 * text. Paused queues have no dates, so they never match.
 */
export interface FinishWindow {
  from: string;
  before: string;
}

/** When each queue entry inside the window finishes, and for whom. */
export function listQueueFinishes(
  window: FinishWindow,
): Array<{ characterId: number; finishDate: string }> {
  const rows = getDb()
    .prepare(
      `SELECT character_id, finish_date FROM skill_queue
       WHERE finish_date >= ? AND finish_date < ? ORDER BY finish_date`,
    )
    .all(window.from, window.before) as Array<{ character_id: number; finish_date: string }>;
  return rows.map((r) => ({ characterId: r.character_id, finishDate: r.finish_date }));
}

/** How many queue entries finish inside the window. */
export function countQueueFinishes(window: FinishWindow): number {
  const row = getDb()
    .prepare('SELECT COUNT(*) AS n FROM skill_queue WHERE finish_date >= ? AND finish_date < ?')
    .get(window.from, window.before) as { n: number };
  return row.n;
}

/** The first `limit` queue entries inside the window, soonest first, with names. */
export function listQueueFinishDetails(window: FinishWindow, limit: number): SkillCalendarEntry[] {
  const rows = getDb()
    .prepare(
      `SELECT q.character_id, c.name AS character_name, q.position, q.skill_type_id,
              t.name AS skill_name, q.finish_level, q.finish_date
       FROM skill_queue q
       JOIN characters c ON c.id = q.character_id
       LEFT JOIN sde_types t ON t.id = q.skill_type_id
       WHERE q.finish_date >= ? AND q.finish_date < ?
       ORDER BY q.finish_date, c.name, q.position
       LIMIT ?`,
    )
    .all(window.from, window.before, limit) as Array<{
    character_id: number;
    character_name: string;
    position: number;
    skill_type_id: number;
    skill_name: string | null;
    finish_level: number;
    finish_date: string;
  }>;
  return rows.map((r) => ({
    characterId: r.character_id,
    characterName: r.character_name,
    position: r.position,
    skillTypeId: r.skill_type_id,
    skillName: r.skill_name,
    finishLevel: r.finish_level,
    finishDate: r.finish_date,
  }));
}

/** SP one rank of a skill is worth when trained to level V (rank 1 = 256,000 SP). */
const SP_PER_RANK_AT_V = spForLevel(1, 5);

/**
 * Trained SP per skill group for one character, biggest first, each with the SP
 * that group holds at all-V (`maxSp`) so callers can show group completion.
 * Each trained skill maps to its SDE group (all of which live in the Skills
 * category), so the join needs no category filter. Returns [] when the character
 * has no skills or the SDE has not been imported yet (the type/group tables are
 * empty).
 *
 * `maxSp` counts only *published* skills — unpublished ones cannot be trained,
 * so counting them would deflate every share. A character still holding SP in a
 * since-unpublished skill can therefore exceed its group's max; the UI caps the
 * display rather than this query hiding the SP. `maxSp` is 0 for every group
 * when `sde_skill_ranks` is empty (SDE imported before ranks were stored).
 */
export function getCharacterSkillGroupSp(characterId: number): SkillGroupSp[] {
  const rows = getDb()
    .prepare(
      `SELECT g.name AS group_name,
              SUM(cs.sp) AS sp,
              (SELECT COALESCE(SUM(r.rank), 0)
                 FROM sde_skill_ranks r
                 JOIN sde_types st ON r.skill_type_id = st.id
                WHERE st.group_id = g.id AND st.published = 1) AS rank_sum
       FROM character_skills cs
       JOIN sde_types t ON cs.skill_type_id = t.id
       JOIN sde_groups g ON t.group_id = g.id
       WHERE cs.character_id = ?
       GROUP BY g.id
       ORDER BY sp DESC`,
    )
    .all(characterId) as Array<{ group_name: string; sp: number; rank_sum: number }>;
  return rows.map((r) => ({
    group: r.group_name,
    sp: r.sp,
    maxSp: Math.round(r.rank_sum * SP_PER_RANK_AT_V),
  }));
}

export function getTotalSp(characterId: number): number {
  const row = getDb()
    .prepare('SELECT COALESCE(SUM(sp), 0) AS total FROM character_skills WHERE character_id = ?')
    .get(characterId) as { total: number };
  return row.total;
}

/** Total SP of every character that has skills stored, in one query. Absent = 0. */
export function getTotalSpByCharacter(): Map<number, number> {
  const rows = getDb()
    .prepare('SELECT character_id, SUM(sp) AS total FROM character_skills GROUP BY character_id')
    .all() as Array<{ character_id: number; total: number }>;
  return new Map(rows.map((r) => [r.character_id, r.total]));
}

/** Active level of one skill for one character (0 when not injected). */
export function getActiveSkillLevel(characterId: number, skillTypeId: number): number {
  const row = getDb()
    .prepare(
      'SELECT active_level FROM character_skills WHERE character_id = ? AND skill_type_id = ?',
    )
    .get(characterId, skillTypeId) as { active_level: number } | undefined;
  return row?.active_level ?? 0;
}

/** Characters with a skill whose active level is below its trained one: Alphas. */
export function listCharactersWithReducedSkills(): Set<number> {
  const rows = getDb()
    .prepare('SELECT DISTINCT character_id FROM character_skills WHERE active_level < trained_level')
    .all() as Array<{ character_id: number }>;
  return new Set(rows.map((r) => r.character_id));
}

/** Active level of one skill for every character that has it injected. */
export function getActiveSkillLevels(skillTypeId: number): Map<number, number> {
  const rows = getDb()
    .prepare('SELECT character_id, active_level FROM character_skills WHERE skill_type_id = ?')
    .all(skillTypeId) as Array<{ character_id: number; active_level: number }>;
  return new Map(rows.map((r) => [r.character_id, r.active_level]));
}

export interface CharacterSkill {
  sp: number;
  trainedLevel: number;
}

/**
 * Stored skills of every member of a group, keyed by character then skill type
 * id, in one read. Members with no skills stored yet are absent.
 */
export function getSkillsForGroup(groupId: number): Map<number, Map<number, CharacterSkill>> {
  const rows = getDb()
    .prepare(
      `SELECT cs.character_id, cs.skill_type_id, cs.sp, cs.trained_level
       FROM character_group_members gm
       JOIN character_skills cs ON cs.character_id = gm.character_id
       WHERE gm.group_id = ?`,
    )
    .all(groupId) as Array<{
    character_id: number;
    skill_type_id: number;
    sp: number;
    trained_level: number;
  }>;
  const map = new Map<number, Map<number, CharacterSkill>>();
  for (const r of rows) {
    const skills = map.get(r.character_id) ?? new Map<number, CharacterSkill>();
    skills.set(r.skill_type_id, { sp: r.sp, trainedLevel: r.trained_level });
    map.set(r.character_id, skills);
  }
  return map;
}

/** All trained skills for a character, keyed by skill type id. */
export function getCharacterSkillMap(characterId: number): Map<number, CharacterSkill> {
  const rows = getDb()
    .prepare(
      'SELECT skill_type_id, sp, trained_level FROM character_skills WHERE character_id = ?',
    )
    .all(characterId) as Array<{ skill_type_id: number; sp: number; trained_level: number }>;
  const map = new Map<number, CharacterSkill>();
  for (const r of rows) map.set(r.skill_type_id, { sp: r.sp, trainedLevel: r.trained_level });
  return map;
}
