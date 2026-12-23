import type { Fit, FitAnalysis, FitItemResolved, GroupObjectiveStatus } from '@shared/types';
import { countsForSkills, parseEft } from '../fits/eft';
import {
  analyzeFit,
  buildSkillPrereqMap,
  objectiveProgress,
  type AnalysisCharacter,
  type SkillRequirement,
} from '../fits/analyze';
import { createFit, getFit } from '../db/repositories/fits';
import {
  getCategoryForTypes,
  getSdeStatus,
  getSkillRanks,
  getSkillReqsForTypes,
  getTypeNames,
  resolveTypeIdsByName,
} from '../db/repositories/sde';
import { listCharacters } from '../db/repositories/characters';
import {
  getEffectiveSkillMap,
  getNeuralAttributes,
  getSkillTrainingAttributes,
} from './trainingData';

/** Parse an EFT fit, resolve its hull, and persist it. */
export function importFit(eftText: string): Fit {
  const parsed = parseEft(eftText);
  const { resolved } = resolveTypeIdsByName([parsed.shipName]);
  return createFit({
    name: parsed.fitName,
    shipName: parsed.shipName,
    shipTypeId: resolved.get(parsed.shipName) ?? null,
    eftText,
  });
}

interface ResolvedFit {
  shipTypeId: number | null;
  items: FitItemResolved[];
  unresolved: string[];
}

/** Parse an EFT block and resolve every item, flagging which ones count for skills. */
function resolveEft(eftText: string): ResolvedFit {
  const parsed = parseEft(eftText);
  const { resolved } = resolveTypeIdsByName([
    parsed.shipName,
    ...parsed.items.map((i) => i.name),
  ]);
  const shipTypeId = resolved.get(parsed.shipName) ?? null;

  // Categories of the `xN` items distinguish drones/spares (counted) from inert cargo (not).
  const quantityTypeIds = parsed.items
    .filter((i) => i.kind === 'quantity')
    .map((i) => resolved.get(i.name))
    .filter((id): id is number => id !== undefined);
  const categories = getCategoryForTypes(quantityTypeIds);

  const items: FitItemResolved[] = parsed.items.map((item) => {
    const typeId = resolved.get(item.name) ?? null;
    const counted = typeId !== null && countsForSkills(item.kind, categories.get(typeId));
    return { name: item.name, typeId, quantity: item.quantity, counted };
  });

  const unresolved = [
    ...(shipTypeId === null ? [parsed.shipName] : []),
    ...items.filter((i) => i.typeId === null).map((i) => i.name),
  ];

  return { shipTypeId, items, unresolved };
}

/** Direct skill requirements of a resolved fit's counted types (hull + fitted items). */
function fitDirectReqs({ shipTypeId, items }: ResolvedFit): SkillRequirement[] {
  const countedTypeIds = [
    ...(shipTypeId !== null ? [shipTypeId] : []),
    ...items.filter((i) => i.counted && i.typeId !== null).map((i) => i.typeId as number),
  ];
  return getSkillReqsForTypes([...new Set(countedTypeIds)]).map((r) => ({
    skillTypeId: r.skillTypeId,
    level: r.level,
  }));
}

/**
 * The skill requirements an EFT block implies — hull plus every item that
 * counts — for the plan creator's "add a fit's skills" action. Exported rather
 * than re-derived there so what counts toward flying a fit is decided once.
 */
export function eftSkillRequirements(eftText: string): {
  requirements: SkillRequirement[];
  unresolved: string[];
} {
  const resolved = resolveEft(eftText);
  return { requirements: fitDirectReqs(resolved), unresolved: resolved.unresolved };
}

/** Analyse a stored fit across the whole character roster. */
export function analyzeFitById(fitId: number): FitAnalysis {
  const fit = getFit(fitId);
  if (!fit) throw new Error(`Unknown fit ${fitId}`);

  const resolvedFit = resolveEft(fit.eftText);
  const { shipTypeId, items, unresolved } = resolvedFit;

  const sde = getSdeStatus();
  if (!sde.hasSkillData) {
    return {
      fit,
      shipResolved: shipTypeId !== null,
      items,
      unresolved,
      needsSkillData: true,
      needsSkillAttributes: !sde.hasSkillAttributes,
      characters: [],
    };
  }

  const directReqs = fitDirectReqs(resolvedFit);

  const { skillPrereqs, allSkillIds } = buildSkillPrereqMap(
    directReqs.map((r) => r.skillTypeId),
    getSkillReqsForTypes,
  );

  const characters: AnalysisCharacter[] = listCharacters().map((c) => ({
    characterId: c.id,
    characterName: c.name,
    skills: getEffectiveSkillMap(c.id),
    attributes: getNeuralAttributes(c.id),
  }));

  const results = analyzeFit({
    directReqs,
    skillPrereqs,
    ranks: getSkillRanks(allSkillIds),
    skillNames: getTypeNames(allSkillIds),
    skillAttributes: getSkillTrainingAttributes(allSkillIds),
    characters,
  });

  return {
    fit,
    shipResolved: shipTypeId !== null,
    items,
    unresolved,
    needsSkillData: false,
    needsSkillAttributes: !sde.hasSkillAttributes,
    characters: results,
  };
}

/**
 * Which of the given characters can fly a stored fit fully: the same `canFly`
 * verdict the fit page shows (hull plus every counted item, trained level,
 * finished queue entries included). Returns null when the verdict would be
 * meaningless: the fit is gone, SDE skill data isn't imported, or the hull
 * did not resolve (with no hull, every character would "fly" it).
 */
export function charactersWhoCanFly(fitId: number, characterIds: number[]): number[] | null {
  const fit = getFit(fitId);
  if (!fit || !getSdeStatus().hasSkillData) return null;

  const resolvedFit = resolveEft(fit.eftText);
  if (resolvedFit.shipTypeId === null) return null;
  const directReqs = fitDirectReqs(resolvedFit);
  if (directReqs.length === 0) return null;
  if (characterIds.length === 0) return [];

  const { skillPrereqs, allSkillIds } = buildSkillPrereqMap(
    directReqs.map((r) => r.skillTypeId),
    getSkillReqsForTypes,
  );
  const results = analyzeFit({
    directReqs,
    skillPrereqs,
    ranks: getSkillRanks(allSkillIds),
    skillNames: getTypeNames(allSkillIds),
    characters: characterIds.map((id) => ({
      characterId: id,
      characterName: '',
      skills: getEffectiveSkillMap(id),
    })),
  });
  return results.filter((r) => r.canFly).map((r) => r.characterId);
}

/**
 * Skill status toward a fit for a specific character set, computed in one
 * analysis pass. A phantom zero-skill character yields the fit's from-zero SP
 * cost so each result carries a 0..1 progress share. Returns null when the
 * fit is gone or SDE skill data isn't imported.
 */
export function fitObjectiveStatus(
  fitId: number,
  characterIds: number[],
): Map<number, GroupObjectiveStatus> | null {
  const fit = getFit(fitId);
  if (!fit || !getSdeStatus().hasSkillData) return null;

  const directReqs = fitDirectReqs(resolveEft(fit.eftText));
  const { skillPrereqs, allSkillIds } = buildSkillPrereqMap(
    directReqs.map((r) => r.skillTypeId),
    getSkillReqsForTypes,
  );

  const characters: AnalysisCharacter[] = [
    { characterId: -1, characterName: '', skills: new Map() },
    ...characterIds.map((id) => ({
      characterId: id,
      characterName: '',
      skills: getEffectiveSkillMap(id),
      attributes: getNeuralAttributes(id),
    })),
  ];

  const [zero, ...results] = analyzeFit({
    directReqs,
    skillPrereqs,
    ranks: getSkillRanks(allSkillIds),
    skillNames: getTypeNames(allSkillIds),
    skillAttributes: getSkillTrainingAttributes(allSkillIds),
    characters,
  });

  const totalSp = zero!.spGap;
  const statuses = new Map<number, GroupObjectiveStatus>();
  for (const r of results) {
    statuses.set(r.characterId, {
      complete: r.canFly,
      spGap: r.spGap,
      totalSp,
      progress: objectiveProgress(r.spGap, totalSp),
      lsiGap: r.lsiGap,
      timeGapMinutes: r.timeGapMinutes,
      missingSkillCount: r.missingSkills.length,
    });
  }
  return statuses;
}
