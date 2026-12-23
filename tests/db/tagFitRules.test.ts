import { describe, expect, it } from 'vitest';
import { ensureCharacter } from '@main/db/repositories/characters';
import { removeFit } from '@main/db/repositories/fits';
import {
  replaceSkillRanks,
  replaceTypeSkillReqs,
  replaceTypes,
} from '@main/db/repositories/sde';
import { replaceSkills } from '@main/db/repositories/skills';
import {
  addTagToCharacter,
  createTag,
  listTags,
  removeTagFromCharacter,
  setTagSkillRules,
} from '@main/db/repositories/tags';
import { importFit } from '@main/services/fitService';
import { applyTagRules, setTagFitRule } from '@main/services/tagRuleService';
import { useFreshProfile } from './support/profile';

const ALICE = 90000001;
const BOB = 90000002;

const SABRE = 22456;
const INTERDICTORS = 12098;
const DESTROYERS = 3301;
const BUBBLE = 22778;
const PROPELLANT = 3436; // stands in for the bubble launcher's skill

const SABRE_EFT = `[Sabre, Bubble Sabre]
Interdiction Sphere Launcher I`;

function type(id: number, name: string) {
  return { id, name, published: 1, groupId: 1, marketGroupId: null, metaGroupId: null, volume: null };
}

/** A Sabre (Interdictors IV, which needs Destroyers V) with a launcher needing Propellant II. */
function seedSabre(): void {
  replaceTypes([
    type(SABRE, 'Sabre'),
    type(BUBBLE, 'Interdiction Sphere Launcher I'),
    type(INTERDICTORS, 'Interdictors'),
    type(DESTROYERS, 'Destroyers'),
    type(PROPELLANT, 'Propellant'),
  ]);
  replaceTypeSkillReqs([
    { typeId: SABRE, skillTypeId: INTERDICTORS, level: 1 },
    { typeId: INTERDICTORS, skillTypeId: DESTROYERS, level: 5 },
    { typeId: BUBBLE, skillTypeId: PROPELLANT, level: 2 },
  ]);
  replaceSkillRanks([
    { skillTypeId: INTERDICTORS, rank: 5 },
    { skillTypeId: DESTROYERS, rank: 2 },
    { skillTypeId: PROPELLANT, rank: 1 },
  ]);
}

const skill = (skillTypeId: number, level: number) => ({
  skillTypeId,
  sp: 0,
  trainedLevel: level,
  activeLevel: level,
});

describe('fit-driven tags', () => {
  useFreshProfile();

  it('tags everyone who can fly the fit fully, now and after a later sync', () => {
    seedSabre();
    ensureCharacter(ALICE, 'Alice');
    ensureCharacter(BOB, 'Bob');
    replaceSkills(ALICE, [skill(INTERDICTORS, 1), skill(DESTROYERS, 5), skill(PROPELLANT, 2)]);
    // Flies the hull but not the launcher: not "fully".
    replaceSkills(BOB, [skill(INTERDICTORS, 1), skill(DESTROYERS, 5)]);
    const fit = importFit(SABRE_EFT);
    const tag = createTag('Bubbler');

    expect(setTagFitRule(tag.id, fit.id)).toBe(1);
    expect(listTags()[0]).toMatchObject({ characterIds: [ALICE], fitId: fit.id, skillRules: [] });

    replaceSkills(BOB, [skill(INTERDICTORS, 1), skill(DESTROYERS, 5), skill(PROPELLANT, 3)]);
    expect(applyTagRules(BOB)).toBe(1);
    expect(applyTagRules(BOB)).toBe(0);
    expect(listTags()[0]?.characterIds.sort()).toEqual([ALICE, BOB]);
  });

  it('honours a hand untick, as skill rules do', () => {
    seedSabre();
    ensureCharacter(ALICE, 'Alice');
    replaceSkills(ALICE, [skill(INTERDICTORS, 1), skill(DESTROYERS, 5), skill(PROPELLANT, 2)]);
    const tag = createTag('Bubbler');
    setTagFitRule(tag.id, importFit(SABRE_EFT).id);

    removeTagFromCharacter(tag.id, ALICE);
    expect(applyTagRules()).toBe(0);
    expect(listTags()[0]?.characterIds).toEqual([]);

    addTagToCharacter(tag.id, ALICE);
    expect(listTags()[0]?.characterIds).toEqual([ALICE]);
  });

  it('uses a fit or skill rules, never both', () => {
    seedSabre();
    const fit = importFit(SABRE_EFT);
    const tag = createTag('Bubbler');

    setTagSkillRules(tag.id, [{ skillTypeId: INTERDICTORS, minLevel: 4 }]);
    setTagFitRule(tag.id, fit.id);
    expect(listTags()[0]).toMatchObject({ fitId: fit.id, skillRules: [] });

    setTagSkillRules(tag.id, [{ skillTypeId: INTERDICTORS, minLevel: 4 }]);
    expect(listTags()[0]).toMatchObject({ fitId: null, skillRules: [{ minLevel: 4 }] });
  });

  it('turns off when its fit is deleted, keeping the tags it handed out', () => {
    seedSabre();
    ensureCharacter(ALICE, 'Alice');
    replaceSkills(ALICE, [skill(INTERDICTORS, 1), skill(DESTROYERS, 5), skill(PROPELLANT, 2)]);
    const fit = importFit(SABRE_EFT);
    const tag = createTag('Bubbler');
    setTagFitRule(tag.id, fit.id);

    removeFit(fit.id);
    expect(listTags()[0]).toMatchObject({ characterIds: [ALICE], fitId: null });
  });

  it('tags nobody for a fit whose hull did not resolve', () => {
    seedSabre();
    ensureCharacter(ALICE, 'Alice');
    // Meets every requirement that did resolve; without a hull that proves nothing.
    replaceSkills(ALICE, [skill(PROPELLANT, 5)]);
    const fit = importFit('[Not A Ship, Typo]\nInterdiction Sphere Launcher I');
    const tag = createTag('Broken');

    expect(setTagFitRule(tag.id, fit.id)).toBe(0);
    expect(listTags()[0]?.characterIds).toEqual([]);
  });
});
