import type { OnlineCheckResult } from '@shared/types';
import { SCOPE_READ_IMPLANTS, SCOPE_READ_ONLINE } from '../config';
import { grantedScopesByCharacter } from '../auth/token-store';
import { findCriticalMatch, implantSetKey } from '../clones/criticalImplants';
import { getFlag, setFlag } from '../db/repositories/appSettings';
import { listCharacters } from '../db/repositories/characters';
import {
  type CharacterLocationRow,
  listCharacterLocations,
  upsertCharacterLocation,
} from '../db/repositories/characterLocation';
import { listCharacterOnline, upsertCharacterOnline } from '../db/repositories/characterOnline';
import { getAllActiveImplants, replaceActiveImplants } from '../db/repositories/clones';
import {
  type CriticalImplantSetRow,
  getAllCriticalImplantSets,
} from '../db/repositories/criticalImplants';
import { getSystems } from '../db/repositories/sde';
import { getInvalidTokenIds } from '../db/repositories/tokens';
import { connectivity } from '../esi/connectivity';
import {
  getCharacterImplants,
  getCharacterLocation,
  getCharacterOnline,
  getCharacterShip,
} from '../esi/endpoints';
import { observeDocking, type ExposureState } from '../notifications/criticalUndock';
import { notifyCharactersChanged } from './characterChanges';
import { deliverNotifications, type GetWindow } from './notificationDelivery';
import { resolveStructures } from './structureService';

/**
 * Live tracking: the fast lane beside the hourly sweep.
 *
 * Two loops, both cheap by construction because `esiGet` answers from the
 * esi_cache without a request while ESI's own `Expires` window is open:
 *
 *  - **Presence** — every {@link PRESENCE_INTERVAL_MS}, `/online` for every
 *    character whose token carries the online scope. ESI caches it for 60 s,
 *    so polling faster buys nothing. A 90+ roster costs ~45 requests a minute.
 *  - **Active** — every {@link ACTIVE_INTERVAL_MS}, only for characters the
 *    presence loop last saw online: location + ship (ESI cache 5 s) and active
 *    implants (ESI cache ~2 min, so most ticks are cache hits). This is what
 *    keeps the Location board current for the characters actually being flown,
 *    and it is what drives the critical-clone undock warning.
 *
 * Offline characters stay on the hourly sweep: their location cannot change.
 *
 * Both loops run on their own timers, independent of the hourly sweep: a login
 * is noticed within one presence interval, not at the next sweep. The whole
 * lane can be switched off in Settings ({@link LIVE_TRACKING_KEY}); the hourly
 * sweep still reads online status and location then, just hourly.
 *
 * Neither loop touches the network while the connectivity gate says there is
 * none (`esi/connectivity.ts`): a laptop that is offline runs no ticks rather
 * than one failing tick every 20 seconds.
 *
 * Each tick reads the database a fixed number of times — the shared tables
 * once, before the per-character fan-out — because this loop multiplies the
 * roster size by the highest event rate in the app.
 */
const PRESENCE_INTERVAL_MS = 2 * 60 * 1000;
const ACTIVE_INTERVAL_MS = 20 * 1000;
/** Offset the first presence poll from the hourly sweep's own startup delay. */
const PRESENCE_STARTUP_DELAY_MS = 30_000;

/** app_settings flag; absent = on. */
const LIVE_TRACKING_KEY = 'live_tracking';

/** Set while the scheduler is running, so the Settings toggle can arm the loops itself. */
let currentGetWindow: GetWindow | null = null;

let presenceTimer: NodeJS.Timeout | null = null;
let activeTimer: NodeJS.Timeout | null = null;
let startupTimer: NodeJS.Timeout | null = null;

/** Per-character docking state, for online characters only (see criticalUndock.ts). */
const exposures = new Map<number, ExposureState>();

/**
 * Single-flight per loop: a tick can outlast its interval when the rate limiter
 * is backing off or the hourly sweep is holding the request queue, and two
 * overlapping ticks would double every request for nothing.
 */
let presenceInFlight: Promise<void> | null = null;
let activeInFlight = false;

/** Tracked characters whose token can still be refreshed, with their names. */
function trackableCharacters(): Map<number, string> {
  const invalid = getInvalidTokenIds();
  return new Map(listCharacters().filter((c) => !invalid.has(c.id)).map((c) => [c.id, c.name]));
}

interface PresencePoll extends OnlineCheckResult {
  /** Characters whose status differs from the stored one. */
  changed: number[];
}

/** Poll `/online` for everyone, or only for the characters in `only`. */
async function pollPresence(only?: ReadonlySet<number>): Promise<PresencePoll> {
  const previous = new Map(listCharacterOnline().map((o) => [o.characterId, o.online]));
  const scopes = grantedScopesByCharacter();
  const ids = [...trackableCharacters().keys()].filter(
    (id) => (!only || only.has(id)) && scopes.get(id)?.includes(SCOPE_READ_ONLINE),
  );
  const changed: number[] = [];
  let failed = 0;

  await Promise.all(
    ids.map(async (characterId) => {
      try {
        const status = await getCharacterOnline(characterId);
        upsertCharacterOnline(
          characterId,
          status.online,
          status.last_login ?? null,
          status.last_logout ?? null,
        );
        if (previous.get(characterId) !== status.online) changed.push(characterId);
        // Logged off: the next login starts a fresh exposure history.
        if (!status.online) exposures.delete(characterId);
      } catch (err) {
        failed += 1;
        console.warn(`[live] online check failed for character ${characterId}:`, err);
      }
    }),
  );
  return { checked: ids.length, failed, changed };
}

/** What one active tick needs from the database, read once for every online character. */
interface TickSnapshot {
  nowIso: string;
  names: Map<number, string>;
  scopes: Map<number, string[]>;
  implants: Map<number, number[]>;
  locations: Map<number, CharacterLocationRow>;
  criticalSets: Map<number, CriticalImplantSetRow[]>;
}

/** What one observation changed in stored data. */
interface Observed {
  implants: boolean;
  location: boolean;
}

/** Observe one online character; reports which stored data changed. */
async function observeCharacter(
  characterId: number,
  snapshot: TickSnapshot,
  getWindow: GetWindow,
): Promise<Observed> {
  const changed: Observed = { implants: false, location: false };

  // Implants first: when the undock check below runs, it should see the pod
  // the character is wearing now, not the one from before a clone jump.
  let implants = snapshot.implants.get(characterId) ?? [];
  if (snapshot.scopes.get(characterId)?.includes(SCOPE_READ_IMPLANTS)) {
    const fresh = await getCharacterImplants(characterId);
    if (implantSetKey(fresh) !== implantSetKey(implants)) {
      replaceActiveImplants(characterId, fresh);
      changed.implants = true;
    }
    implants = fresh;
  }

  const [location, ship] = await Promise.all([
    getCharacterLocation(characterId),
    getCharacterShip(characterId),
  ]);
  const next = {
    characterId,
    solarSystemId: location.solar_system_id,
    stationId: location.station_id ?? null,
    structureId: location.structure_id ?? null,
    shipTypeId: ship.ship_type_id,
    shipName: ship.ship_name,
  };
  const prev = snapshot.locations.get(characterId);
  if (
    !prev ||
    prev.solarSystemId !== next.solarSystemId ||
    prev.stationId !== next.stationId ||
    prev.structureId !== next.structureId ||
    prev.shipTypeId !== next.shipTypeId ||
    prev.shipName !== next.shipName
  ) {
    upsertCharacterLocation(next);
    changed.location = true;
    if (next.structureId !== null) await resolveStructures(characterId, [next.structureId]);
  }

  const docked = next.stationId !== null || next.structureId !== null;
  const state = observeDocking(exposures.get(characterId), docked, snapshot.nowIso);
  exposures.set(characterId, state);
  if (state.exposureStart !== null) {
    warnIfCritical(characterId, implants, next.solarSystemId, state.exposureStart, snapshot, getWindow);
  }

  return changed;
}

/** Raise the critical-clone warning if the worn pod matches a critical set. */
function warnIfCritical(
  characterId: number,
  implants: number[],
  solarSystemId: number,
  exposureStart: string,
  snapshot: TickSnapshot,
  getWindow: GetWindow,
): void {
  const sets = snapshot.criticalSets.get(characterId) ?? [];
  if (sets.length === 0) return;
  const matchKey = findCriticalMatch(
    implants,
    sets.map((s) => s.implantKey),
  );
  if (matchKey === null) return;

  const name = snapshot.names.get(characterId) ?? `Character ${characterId}`;
  const label = sets.find((s) => s.implantKey === matchKey)?.label ?? null;
  const system = getSystems([solarSystemId]).get(solarSystemId)?.name ?? null;
  const pod = label ? `critical clone "${label}"` : 'a critical clone';

  deliverNotifications(
    [
      {
        kind: 'critical-undock',
        // The exposure start names this trip out of the station: one warning
        // per undock, however many ticks it stays in space.
        dedupeKey: `critical-undock:${characterId}:${exposureStart}`,
        characterId,
        title: `${name}: undocked in a critical clone`,
        body: `${name} is in space wearing ${pod}${system ? ` in ${system}` : ''}.`,
      },
    ],
    getWindow,
  );
}

async function runPresenceTick(): Promise<void> {
  if (presenceInFlight) return;
  if (connectivity.shouldSkip('presence polling')) return;
  presenceInFlight = (async () => {
    try {
      const { changed } = await pollPresence();
      if (changed.length > 0) notifyCharactersChanged('presence', changed);
    } catch (err) {
      console.error('[live] presence tick failed:', err);
    } finally {
      presenceInFlight = null;
    }
  })();
  await presenceInFlight;
}

/**
 * Check these characters' online status now, because the user asked — after
 * launching a group's clients, to see which one did not make it in. Works with
 * live tracking switched off, and ignores the connectivity gate like any other
 * sync the user clicks. ESI's own 60 s cache still applies, so an answer can be
 * up to a minute old.
 */
export async function checkOnlineNow(characterIds: number[]): Promise<OnlineCheckResult> {
  // A background poll already under way is asking the same questions; once it
  // is done, the ones it got answers to are served from esi_cache.
  if (presenceInFlight) await presenceInFlight;
  const { checked, failed, changed } = await pollPresence(new Set(characterIds));
  if (changed.length > 0) notifyCharactersChanged('presence', changed);
  return { checked, failed };
}

async function runActiveTick(getWindow: GetWindow): Promise<void> {
  if (activeInFlight) return;
  if (connectivity.shouldSkip('live tracking')) return;
  activeInFlight = true;
  try {
    const trackable = trackableCharacters();
    const online = listCharacterOnline()
      .filter((o) => o.online && trackable.has(o.characterId))
      .map((o) => o.characterId);
    if (online.length === 0) return;

    const snapshot: TickSnapshot = {
      nowIso: new Date().toISOString(),
      names: trackable,
      scopes: grantedScopesByCharacter(),
      implants: getAllActiveImplants(),
      locations: new Map(listCharacterLocations().map((l) => [l.characterId, l])),
      criticalSets: getAllCriticalImplantSets(),
    };
    const results = await Promise.allSettled(
      online.map((id) => observeCharacter(id, snapshot, getWindow)),
    );
    const moved: number[] = [];
    const repodded: number[] = [];
    for (const [i, r] of results.entries()) {
      const id = online[i]!;
      if (r.status === 'rejected') {
        console.warn(`[live] observe failed for character ${id}:`, r.reason);
        continue;
      }
      if (r.value.location) moved.push(id);
      if (r.value.implants) repodded.push(id);
    }
    // Only on a real change: pages reload on this event, and an unchanged
    // character docked in a station would otherwise cost a reload every 20 s.
    // Labelled by kind, so a page that shows neither (Wallet, Mining…) skips it.
    if (moved.length > 0) notifyCharactersChanged('location', moved);
    if (repodded.length > 0) notifyCharactersChanged('implants', repodded);
  } catch (err) {
    console.error('[live] active tick failed:', err);
  } finally {
    activeInFlight = false;
  }
}

function armLoops(getWindow: GetWindow): void {
  if (presenceTimer) return;
  startupTimer = setTimeout(() => void runPresenceTick(), PRESENCE_STARTUP_DELAY_MS);
  presenceTimer = setInterval(() => void runPresenceTick(), PRESENCE_INTERVAL_MS);
  activeTimer = setInterval(() => void runActiveTick(getWindow), ACTIVE_INTERVAL_MS);
}

function disarmLoops(): void {
  if (startupTimer) clearTimeout(startupTimer);
  if (presenceTimer) clearInterval(presenceTimer);
  if (activeTimer) clearInterval(activeTimer);
  startupTimer = presenceTimer = activeTimer = null;
  // A tick already in flight finishes; the next arm starts a fresh exposure
  // history rather than comparing against state from before the pause.
  exposures.clear();
}

export function isLiveTrackingEnabled(): boolean {
  return getFlag(LIVE_TRACKING_KEY, true);
}

/**
 * Persist the Settings toggle and apply it now: turning it on arms the loops
 * straight away (if the scheduler is running), turning it off stops them.
 */
export function setLiveTrackingEnabled(enabled: boolean): boolean {
  setFlag(LIVE_TRACKING_KEY, enabled);
  if (!enabled) disarmLoops();
  else if (currentGetWindow) armLoops(currentGetWindow);
  return isLiveTrackingEnabled();
}

/** Called with the scheduler's start: arms the loops unless switched off in Settings. */
export function startLiveTracking(getWindow: GetWindow): void {
  currentGetWindow = getWindow;
  if (isLiveTrackingEnabled()) armLoops(getWindow);
}

/**
 * A presence poll now, outside the cadence — the scheduler's catch-up after
 * the system wakes, so characters that logged off during the sleep leave the
 * active loop before it polls them. A no-op while the loops are not armed.
 */
export function runPresenceNow(): Promise<void> {
  if (!presenceTimer) return Promise.resolve();
  return runPresenceTick();
}

export function stopLiveTracking(): void {
  currentGetWindow = null;
  disarmLoops();
}
