import { listCharacters } from '../db/repositories/characters';
import {
  addRuleMatchesToTag,
  applyTagSkillRules,
  listTagFitRules,
  setTagFit,
} from '../db/repositories/tags';
import { charactersWhoCanFly } from './fitService';

/**
 * Tag the characters who can fly each fit-driven tag's fit fully, skipping
 * characters the user untagged by hand. Pass a character id to check just that
 * one (the per-sync path) or nothing for the whole roster; pass a tag id to
 * apply only that tag. Each fit is analysed once however many tags use it.
 * Returns how many tags were newly attached. Like skill rules, this only adds.
 */
export function applyTagFitRules(characterId?: number, tagId?: number): number {
  const rules = listTagFitRules().filter((r) => tagId === undefined || r.tagId === tagId);
  if (rules.length === 0) return 0;

  const tagsByFit = new Map<number, number[]>();
  for (const r of rules) {
    const list = tagsByFit.get(r.fitId) ?? [];
    list.push(r.tagId);
    tagsByFit.set(r.fitId, list);
  }

  const characterIds =
    characterId === undefined ? listCharacters().map((c) => c.id) : [characterId];
  let added = 0;
  for (const [fitId, tagIds] of tagsByFit) {
    const flyers = charactersWhoCanFly(fitId, characterIds);
    if (flyers === null || flyers.length === 0) continue;
    for (const id of tagIds) added += addRuleMatchesToTag(id, flyers);
  }
  return added;
}

/** Every auto-assign rule, skills and fits alike — what runs after a character syncs. */
export function applyTagRules(characterId?: number): number {
  return applyTagSkillRules(characterId) + applyTagFitRules(characterId);
}

/**
 * Hand a tag out by a fit (null turns auto-assign off), replacing any skill
 * rules, and apply it to the whole roster now. Returns how many characters
 * gained the tag; characters already tagged keep it.
 */
export function setTagFitRule(tagId: number, fitId: number | null): number {
  setTagFit(tagId, fitId);
  return fitId === null ? 0 : applyTagFitRules(undefined, tagId);
}
