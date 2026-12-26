import { ESI_BASE_URL } from '../config';
import { esiGet, esiGetImmutable, esiGetPaged } from './client';
import type { PagingOptions } from './paging';

export interface EsiCharacterPublic {
  name: string;
  corporation_id: number;
  alliance_id?: number;
  birthday: string;
}

export interface EsiSkill {
  skill_id: number;
  skillpoints_in_skill: number;
  trained_skill_level: number;
  active_skill_level: number;
}

export interface EsiSkills {
  total_sp: number;
  unallocated_sp?: number;
  skills: EsiSkill[];
}

export interface EsiSkillQueueItem {
  skill_id: number;
  queue_position: number;
  finished_level: number;
  start_date?: string;
  finish_date?: string;
  /** SP in the skill when this entry starts training. */
  training_start_sp?: number;
  /** SP in the skill once `finished_level` is reached. */
  level_end_sp?: number;
}

export interface EsiLocation {
  solar_system_id: number;
  station_id?: number;
  structure_id?: number;
}

export interface EsiShip {
  ship_type_id: number;
  ship_name: string;
  ship_item_id: number;
}

/** Public character info — no authorization required. */
export function getCharacterPublic(characterId: number): Promise<EsiCharacterPublic> {
  return esiGet<EsiCharacterPublic>(`/characters/${characterId}`);
}

const skillsPath = (characterId: number): string => `/characters/${characterId}/skills`;

/**
 * The `esi_cache` key of a character's skills response. The sweep's "is this
 * character due" check and the Settings sync table both read the cache entry
 * this route writes, and the three must agree to the character: if a hand-built
 * copy of the path drifted, every character would be due every hour, silently.
 */
export const skillsCacheUrl = (characterId: number): string =>
  `${ESI_BASE_URL}${skillsPath(characterId)}`;

export function getCharacterSkills(characterId: number): Promise<EsiSkills> {
  return esiGet<EsiSkills>(skillsPath(characterId), { characterId });
}

export function getCharacterSkillQueue(characterId: number): Promise<EsiSkillQueueItem[]> {
  return esiGet<EsiSkillQueueItem[]>(`/characters/${characterId}/skillqueue`, { characterId });
}

export interface EsiAttributes {
  intelligence: number;
  memory: number;
  charisma: number;
  perception: number;
  willpower: number;
  /** Stock of bonus remaps available. */
  bonus_remaps?: number;
  last_remap_date?: string;
  /** When the accrued (yearly) remap becomes available. */
  accrued_remap_cooldown_date?: string;
}

/** Neural attributes + remap availability. Covered by esi-skills.read_skills.v1. */
export function getCharacterAttributes(characterId: number): Promise<EsiAttributes> {
  return esiGet<EsiAttributes>(`/characters/${characterId}/attributes`, { characterId });
}

export function getCharacterLocation(characterId: number): Promise<EsiLocation> {
  return esiGet<EsiLocation>(`/characters/${characterId}/location`, { characterId });
}

export function getCharacterShip(characterId: number): Promise<EsiShip> {
  return esiGet<EsiShip>(`/characters/${characterId}/ship`, { characterId });
}

/** Returns the implant type ids in the character's active clone. */
export function getCharacterImplants(characterId: number): Promise<number[]> {
  return esiGet<number[]>(`/characters/${characterId}/implants`, { characterId });
}

export interface EsiFatigue {
  /** When accumulated jump fatigue fully clears. Absent if never fatigued. */
  jump_fatigue_expire_date?: string;
  last_jump_date?: string;
  last_update_date?: string;
}

/** Jump-drive fatigue timers. Requires esi-characters.read_fatigue.v1. */
export function getCharacterFatigue(characterId: number): Promise<EsiFatigue> {
  return esiGet<EsiFatigue>(`/characters/${characterId}/fatigue`, { characterId });
}

export interface EsiJumpClone {
  jump_clone_id: number;
  location_id: number;
  location_type: 'station' | 'structure';
  implants: number[];
  name?: string;
}

export interface EsiClones {
  home_location?: { location_id?: number; location_type?: 'station' | 'structure' };
  jump_clones: EsiJumpClone[];
  last_clone_jump_date?: string;
}

/** Jump clones (with implants and locations). Requires esi-clones.read_clones.v1. */
export function getCharacterClones(characterId: number): Promise<EsiClones> {
  return esiGet<EsiClones>(`/characters/${characterId}/clones`, { characterId });
}

/** Wallet balance in ISK. Requires esi-wallet.read_character_wallet.v1. */
export function getCharacterWallet(characterId: number): Promise<number> {
  return esiGet<number>(`/characters/${characterId}/wallet`, { characterId });
}

export interface EsiMailLabels {
  /** Absent when ESI has nothing to count. */
  total_unread_count?: number;
}

/**
 * Mail labels, read only for the unread total they carry — the cheapest mail
 * route, and the one that returns no mail. Requires esi-mail.read_mail.v1.
 */
export function getCharacterMailLabels(characterId: number): Promise<EsiMailLabels> {
  return esiGet<EsiMailLabels>(`/characters/${characterId}/mail/labels`, { characterId });
}

export interface EsiOnlineStatus {
  online: boolean;
  last_login?: string;
  last_logout?: string;
  logins?: number;
}

/** Whether a character is currently logged into Tranquility. Requires esi-location.read_online.v1. */
export function getCharacterOnline(characterId: number): Promise<EsiOnlineStatus> {
  return esiGet<EsiOnlineStatus>(`/characters/${characterId}/online`, { characterId });
}

export interface EsiWalletJournalEntry {
  id: number;
  ref_type: string;
  /** Absent for a handful of zero-value ref_types; the ones we track always carry it. */
  amount?: number;
  /** Tax withheld at source — a taxed bounty's `amount` is already net of this. */
  tax?: number;
  /** Sender; for a taxed payout, absent unless there was a counterparty. */
  first_party_id?: number;
  /** Receiver. */
  second_party_id?: number;
  date: string;
}

/**
 * A character's wallet journal, newest first, 1000 entries to a page. Requires
 * esi-wallet.read_character_wallet.v1 (same scope as /wallet itself).
 *
 * The paging bounds are the caller's: how far back the journal is worth reading
 * is a question about what the data is for, not about the endpoint.
 */
export function getCharacterWalletJournal(
  characterId: number,
  paging: PagingOptions<EsiWalletJournalEntry> = {},
): Promise<EsiWalletJournalEntry[]> {
  return esiGetPaged<EsiWalletJournalEntry>(`/characters/${characterId}/wallet/journal`, {
    characterId,
    ...paging,
  });
}

export interface EsiBlueprint {
  /** Unique id of this specific blueprint item. */
  item_id: number;
  type_id: number;
  location_id: number;
  location_flag: string;
  /**
   * -1 for a **blueprint original**, -2 for a copy; a positive number is a
   * stack of copies. This is the only field that distinguishes a BPO from a BPC.
   */
  quantity: number;
  /** Runs left on a copy; -1 for an original (unlimited). */
  runs: number;
  material_efficiency: number;
  time_efficiency: number;
}

/**
 * Ceiling on blueprint pages read at once — a guard against a hangar of
 * unexpected size turning one sync into thousands of requests, not a stopping
 * rule (`X-Pages` is that). ESI serves blueprints 1000 to a page, so this is
 * 50k blueprints for one holder.
 */
const BLUEPRINT_MAX_PAGES = 50;

/**
 * Every blueprint in a character's own hangars.
 * Requires esi-characters.read_blueprints.v1.
 */
export function getCharacterBlueprints(characterId: number): Promise<EsiBlueprint[]> {
  return esiGetPaged<EsiBlueprint>(`/characters/${characterId}/blueprints`, {
    characterId,
    maxPages: BLUEPRINT_MAX_PAGES,
  });
}

/**
 * Every blueprint in a corporation's hangars, read through a member's token.
 * Requires esi-corporations.read_blueprints.v1 **and** the Director role on
 * that character — ESI answers 403 otherwise.
 */
export function getCorporationBlueprints(
  corporationId: number,
  characterId: number,
): Promise<EsiBlueprint[]> {
  return esiGetPaged<EsiBlueprint>(`/corporations/${corporationId}/blueprints`, {
    characterId,
    maxPages: BLUEPRINT_MAX_PAGES,
  });
}

export interface EsiCorporationPublic {
  name: string;
  ticker: string;
  member_count: number;
  ceo_id: number;
}

/** Public corporation info (name + ticker) — no authorization required. */
export function getCorporationPublic(corporationId: number): Promise<EsiCorporationPublic> {
  return esiGet<EsiCorporationPublic>(`/corporations/${corporationId}`);
}

export interface EsiAlliancePublic {
  name: string;
  ticker: string;
}

/** Public alliance info (name + ticker) — no authorization required. */
export function getAlliancePublic(allianceId: number): Promise<EsiAlliancePublic> {
  return esiGet<EsiAlliancePublic>(`/alliances/${allianceId}`);
}

export interface EsiServerStatus {
  players: number;
  server_version: string;
  start_time: string;
  vip?: boolean;
}

/** Public Tranquility server status (uptime + player count) — no authorization required. */
export function getServerStatus(): Promise<EsiServerStatus> {
  return esiGet<EsiServerStatus>('/status/');
}

export interface EsiStation {
  name: string;
  system_id: number;
}

/** Public NPC-station info — no authorization required. */
/** NPC stations never move or rename, so any stored response serves (see `esiGetImmutable`). */
export function getStation(stationId: number): Promise<EsiStation> {
  return esiGetImmutable<EsiStation>(`/universe/stations/${stationId}`);
}

/**
 * Ids of every structure with public docking (or a public service) — the ones
 * any authed character can resolve. No authorization required; cached 1h.
 */
export function getPublicStructureIds(): Promise<number[]> {
  return esiGet<number[]>('/universe/structures');
}

export interface EsiStructure {
  name: string;
  owner_id: number;
  solar_system_id: number;
  type_id?: number;
}

/**
 * Player-owned (Upwell) structure info. Requires esi-universe.read_structures.v1
 * AND the character must have docking access — ESI answers 403 otherwise.
 */
export function getStructure(structureId: number, characterId: number): Promise<EsiStructure> {
  return esiGet<EsiStructure>(`/universe/structures/${structureId}`, { characterId });
}

export interface EsiMiningEntry {
  /** UTC calendar day, YYYY-MM-DD — ESI aggregates the ledger per day. */
  date: string;
  /** Units mined that day, in that system, of that type. */
  quantity: number;
  solar_system_id: number;
  type_id: number;
}

/**
 * Ceiling on mining-ledger pages read at once. ESI serves 1000 rows to a page
 * and a row is one (day, system, type) bucket, so even a character mining a
 * dozen ore types across a dozen systems every day for the ledger's whole
 * 30-day reach stays inside one page — this is the guard, not the stopping
 * rule (`X-Pages` is that).
 */
const MINING_LEDGER_MAX_PAGES = 5;

/**
 * A character's mining ledger — the last ~30 days, already aggregated by day,
 * solar system and ore type. Requires esi-industry.read_character_mining.v1.
 *
 * Unlike the wallet journal there is no "far enough back" to stop at: the
 * endpoint's own window is the limit, and every page of it is worth banking
 * (MCO's history reaches further back than ESI's does).
 */
export function getCharacterMiningLedger(characterId: number): Promise<EsiMiningEntry[]> {
  return esiGetPaged<EsiMiningEntry>(`/characters/${characterId}/mining`, {
    characterId,
    maxPages: MINING_LEDGER_MAX_PAGES,
  });
}

/**
 * The evolution meters a Mercenary Den carries, as ESI words them: a
 * cumulative 0-100 `amount` that rolls over into a discrete `level`.
 *
 * `level` is a string enum rather than a number, and `Unspecified` is a real
 * member of it — see `mercenary/den.ts`, which is where it stops being a
 * string.
 */
export type EsiMercenaryLevel =
  | 'Unspecified'
  | 'Level0'
  | 'Level1'
  | 'Level2'
  | 'Level3'
  | 'Level4';

export interface EsiMercenaryMeter {
  /** Cumulative progress toward the next level, 0-100. */
  amount: number;
  level: EsiMercenaryLevel;
}

export interface EsiMercenaryDenRef {
  /** The den's item id — unique game-wide, so it keys the den on its own. */
  id: number;
  /** Planet the skyhook the den hangs off is anchored on. */
  planet_id: number;
}

/** ESI wraps the listing in an object rather than returning a bare array. */
export interface EsiMercenaryDensListing {
  mercenary_dens: EsiMercenaryDenRef[];
}

export interface EsiMercenaryDenDetail {
  id: number;
  type_id: number;
  /**
   * `Paused` is how a reinforced den reads, and `Disabled` is how ESI reports
   * a den whose owner can no longer operate it (the Mercenary Den Management
   * skill was unlearned, or the character lost the standing to hold it) — both
   * mean "earning nothing", for different reasons.
   */
  state: 'Unspecified' | 'Running' | 'Paused' | 'Disabled';
  skyhook: {
    id: number;
    planet_id: number;
    /** Owner of the *skyhook*, which is not the den's owner — usually the sov holder. */
    corporation_id: number;
  };
  /** Infomorph stock — what the den has banked to pay out. */
  infomorphs: { amount: number };
  evolution: {
    development: EsiMercenaryMeter;
    anarchy: EsiMercenaryMeter;
  };
  /** Present only while the den is actually reinforced. */
  reinforcement_timer?: { end: string };
}

/**
 * Every Mercenary Den this character has anchored. Requires
 * esi-structures.read_character.v1.
 *
 * Capped at 5 per character by the Mercenary Den Management skill (one per
 * level), so this is a short list by construction — no paging, and the
 * per-den detail fan-out below stays bounded without a guard of its own.
 */
export function getCharacterMercenaryDens(characterId: number): Promise<EsiMercenaryDensListing> {
  return esiGet<EsiMercenaryDensListing>(`/characters/${characterId}/structures/mercenary-dens`, {
    characterId,
  });
}

/**
 * One den's live state: what it is doing, how developed it is, how much
 * anarchy has built up, and when a reinforcement ends.
 *
 * The listing does not carry any of this — it is only ids and planets — so
 * "what is going on with this den" is always this second request.
 */
export function getMercenaryDen(
  characterId: number,
  mercenaryDenId: number,
): Promise<EsiMercenaryDenDetail> {
  return esiGet<EsiMercenaryDenDetail>(
    `/characters/${characterId}/structures/mercenary-dens/${mercenaryDenId}`,
    { characterId },
  );
}

export interface EsiMercenaryOperationRef {
  /** A UUID, not a number — the one id in MCO that is a string. */
  id: string;
  mercenary_den_id: number;
}

export interface EsiMercenaryOperationsListing {
  operations: EsiMercenaryOperationRef[];
}

export interface EsiMercenaryOperationDetail {
  id: string;
  mercenary_den_id: number;
  /**
   * `Available` is the one that matters — an operation waiting to be run.
   * `Removed` is ESI's tombstone for an operation whose den went away.
   */
  state: 'Unspecified' | 'Available' | 'Started' | 'Completed' | 'Expired' | 'Removed';
  /** The dungeon the operation sends you into; resolves against the SDE's types. */
  dungeon_type_id: number;
  expires: string;
}

/**
 * Mercenary Tactical Operations on offer to this character, as ids only.
 * Requires esi-activities.read_character.v1.
 *
 * Offers belong to the character rather than to one den, and each names the den
 * it came from — so this is read once per character, not once per den.
 */
export function getCharacterMercenaryOperations(
  characterId: number,
): Promise<EsiMercenaryOperationsListing> {
  return esiGet<EsiMercenaryOperationsListing>(
    `/characters/${characterId}/mercenary-tactical-operations`,
    { characterId },
  );
}

/** One operation's state, dungeon and expiry. */
export function getMercenaryOperation(
  characterId: number,
  operationId: string,
): Promise<EsiMercenaryOperationDetail> {
  return esiGet<EsiMercenaryOperationDetail>(
    `/characters/${characterId}/mercenary-tactical-operations/${operationId}`,
    { characterId },
  );
}

export interface EsiPlanet {
  planet_id: number;
  name: string;
  system_id: number;
  type_id: number;
}

/**
 * Public planet info — no authorization required.
 *
 * Dens are addressed by planet id and the SDE import carries no planets, so
 * this is what turns `40255188` into "F-YH5B VI". A planet never moves or gets
 * renamed, which is why `planets` (see `db/repositories/planets.ts`) resolves
 * each id once and never re-reads it.
 */
export function getPlanet(planetId: number): Promise<EsiPlanet> {
  return esiGet<EsiPlanet>(`/universe/planets/${planetId}`);
}
