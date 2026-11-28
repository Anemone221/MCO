import type {
  BridgeAdoptResult,
  BridgeCharacterRow,
  BridgeGrantState,
  BridgeOverview,
  BridgePermissionState,
} from '@shared/types';
import {
  activeBridge,
  forgetBridgeKey,
  getBridgeBaseUrl,
  setBridgeBaseUrl,
  storeBridgeKey,
} from '../auth/bridgeStore';
import { grantedScopes } from '../auth/token-store';
import { ESI_SCOPES, OPTIONAL_ESI_SCOPES } from '../config';
import { createAccount, listAccounts } from '../db/repositories/accounts';
import { getSetting, setSetting } from '../db/repositories/appSettings';
import {
  getBridgeRegistration,
  listAuthSources,
  listBridgeCharacterIds,
  replaceBridgeGrants,
  setAuthSource,
} from '../db/repositories/bridge';
import { assignAccount, ensureCharacter, listCharacters } from '../db/repositories/characters';
import { charactersWithTokens, deleteToken } from '../db/repositories/tokens';
import {
  BridgeError,
  bridgeHealthy,
  listBridgeAccounts,
  listBridgeCharacters,
  listBridgeGrants,
  registerWithBridge,
  requestBridgeAccess,
  requestBridgePermissions,
  type BridgeConnectionInfo,
} from '../esi/bridge';
import {
  BRIDGE_PERMISSIONS,
  grantCovers,
  isLoopbackBridgeUrl,
  normalizeBridgeUrl,
  scopesToRequest,
  type BridgeAccount,
  type BridgeCharacter,
  type BridgeGrant,
  type BridgePermission,
  type BridgePermissionStatus,
} from '../esi/bridgeProtocol';
import { UserFacingError } from '../errors';
import { notifyCharactersChanged } from './characterChanges';
import { syncCharacters } from './characterSync';

/**
 * ESI Bridge onboarding and upkeep: connecting and registering, asking the
 * user (through the bridge's window) for the character list and per-character
 * access, and moving characters between their own SSO login and the bridge.
 *
 * The bridge has no push channel, so "waiting for approval" is the renderer
 * calling {@link checkBridgePermissions} / {@link getBridgeOverview} every few
 * seconds while it shows the user where to click; nothing here loops.
 */

/**
 * Last-known answers to request-permissions. The bridge has no read-only way
 * to ask, and re-asking re-submits a request the user denied, so the Settings
 * page reads this instead of asking on every visit.
 */
const PERMISSIONS_SETTING = 'bridge.permissions';

type StoredPermissions = Partial<Record<BridgePermission, BridgePermissionStatus>>;

function readStoredPermissions(): StoredPermissions {
  try {
    const parsed = JSON.parse(getSetting(PERMISSIONS_SETTING) ?? '{}') as unknown;
    return typeof parsed === 'object' && parsed !== null ? (parsed as StoredPermissions) : {};
  } catch {
    return {};
  }
}

function storePermissions(permissions: StoredPermissions): void {
  setSetting(PERMISSIONS_SETTING, JSON.stringify(permissions));
}

function requireBridge(): BridgeConnectionInfo {
  const bridge = activeBridge();
  if (!bridge) throw new UserFacingError('Connect ESI Bridge first (Settings → ESI Bridge).');
  return bridge;
}

/** Ask for MCO's app-wide permissions and remember the answer. */
async function askPermissions(conn: BridgeConnectionInfo): Promise<void> {
  storePermissions(await requestBridgePermissions(conn, BRIDGE_PERMISSIONS));
}

/**
 * Point MCO at a bridge: check it answers, register once (a key already held
 * for this address is reused, so approvals given earlier still stand), and ask
 * for the character list. The user approves that in the bridge's window.
 */
export async function connectBridge(rawUrl: string): Promise<BridgeOverview> {
  let baseUrl: string;
  try {
    baseUrl = normalizeBridgeUrl(rawUrl);
  } catch (err) {
    throw new UserFacingError(err instanceof Error ? err.message : String(err));
  }
  if (!(await bridgeHealthy(baseUrl))) {
    throw new BridgeError(
      'unreachable',
      `ESI Bridge isn't answering at ${baseUrl}. Start ESI Bridge, or check the address.`,
    );
  }
  if (getBridgeBaseUrl() !== baseUrl) storePermissions({});
  setBridgeBaseUrl(baseUrl);

  if (!getBridgeRegistration(baseUrl)) await register(baseUrl);
  try {
    await askPermissions(requireBridge());
  } catch (err) {
    // The stored key belongs to a bridge database that no longer exists.
    if (!(err instanceof BridgeError) || err.kind !== 'unauthorized') throw err;
    forgetBridgeKey(baseUrl);
    await register(baseUrl);
    await askPermissions(requireBridge());
  }
  return getBridgeOverview();
}

async function register(baseUrl: string): Promise<void> {
  const registration = await registerWithBridge(baseUrl);
  storeBridgeKey(baseUrl, registration.apiKey, registration.applicationId);
  storePermissions({});
  console.log(`[bridge] registered with ${baseUrl} (application ${registration.applicationId ?? '?'})`);
}

/** Stop using the bridge. Its key is kept, so reconnecting finds every approval still in place. */
export function disconnectBridge(): void {
  setBridgeBaseUrl(null);
}

/** "Check again" while the user is approving the character list: re-asks, which creates nothing new once granted. */
export async function checkBridgePermissions(): Promise<BridgeOverview> {
  await askPermissions(requireBridge());
  return getBridgeOverview();
}

/**
 * What the Settings section shows: the bridge's state, and every character
 * either side knows about with its grant. Reading the grants also refreshes
 * MCO's stored copy, so opening Settings is enough to pick up an approval or
 * a revocation.
 */
export async function getBridgeOverview(): Promise<BridgeOverview> {
  const baseUrl = getBridgeBaseUrl();
  const stored = readStoredPermissions();
  const overview: BridgeOverview = {
    baseUrl,
    connection: 'not-configured',
    problem: null,
    loopback: baseUrl === null ? true : isLoopbackBridgeUrl(baseUrl),
    permissions: {
      listCharacters: permissionState(stored.list_characters),
      listAccounts: permissionState(stored.list_accounts),
    },
    characters: [],
  };
  if (baseUrl === null) {
    overview.characters = rows([], [], null);
    return overview;
  }

  if (!(await bridgeHealthy(baseUrl))) {
    overview.connection = 'unreachable';
    overview.problem = `ESI Bridge isn't answering at ${baseUrl}. Start it, or change the address.`;
    overview.characters = rows([], [], null);
    return overview;
  }

  const conn = activeBridge();
  if (!conn) {
    overview.connection = 'unregistered';
    overview.problem = 'MCO is not registered with this ESI Bridge yet. Connect to register it.';
    overview.characters = rows([], [], null);
    return overview;
  }

  let characters: BridgeCharacter[];
  let accounts: BridgeAccount[] | null;
  let grants: BridgeGrant[];
  try {
    [characters, accounts, grants] = await Promise.all([
      listBridgeCharacters(conn),
      listBridgeAccounts(conn),
      listBridgeGrants(conn),
    ]);
  } catch (err) {
    if (err instanceof BridgeError && err.kind === 'unauthorized') {
      forgetBridgeKey(baseUrl);
      overview.connection = 'unregistered';
      overview.problem = 'ESI Bridge no longer recognizes MCO. Connect again to re-register.';
      overview.characters = rows([], [], null);
      return overview;
    }
    throw err;
  }

  replaceBridgeGrants(grants);
  overview.connection = 'connected';

  // `/api/characters` lists everything only once list_characters is granted;
  // before that it lists just the characters MCO already holds grants for. A
  // character there without a grant therefore proves the permission.
  const granted = new Set(grants.map((g) => g.characterId));
  if (characters.some((c) => !granted.has(c.id))) overview.permissions.listCharacters = 'granted';
  if (accounts !== null) overview.permissions.listAccounts = 'granted';
  storePermissions({
    ...stored,
    ...(overview.permissions.listCharacters === 'granted' ? { list_characters: 'granted' } : {}),
    ...(overview.permissions.listAccounts === 'granted' ? { list_accounts: 'granted' } : {}),
  });

  overview.characters = rows(characters, grants, accounts);
  return overview;
}

function permissionState(status: BridgePermissionStatus | undefined): BridgePermissionState {
  return status ?? 'unknown';
}

function grantState(grant: BridgeGrant | undefined): BridgeGrantState {
  if (!grant) return 'none';
  return grantCovers(grant.scopes, ESI_SCOPES) ? 'full' : 'partial';
}

/** Merge the bridge's characters, its grants and MCO's roster into one list, by name. */
function rows(
  characters: readonly BridgeCharacter[],
  grants: readonly BridgeGrant[],
  accounts: readonly BridgeAccount[] | null,
): BridgeCharacterRow[] {
  const tracked = new Map(listCharacters().map((c) => [c.id, c]));
  const sources = listAuthSources();
  const withTokens = charactersWithTokens();
  const accountNames = new Map((accounts ?? []).map((a) => [a.id, a.name]));
  const grantById = new Map(grants.map((g) => [g.characterId, g]));

  const result = new Map<number, BridgeCharacterRow>();
  const add = (id: number, name: string, bridgeAccountId: number | null): void => {
    if (result.has(id)) return;
    result.set(id, {
      id,
      name: tracked.get(id)?.name ?? name,
      bridgeAccountName: bridgeAccountId !== null ? (accountNames.get(bridgeAccountId) ?? null) : null,
      tracked: tracked.has(id),
      authSource: sources.get(id) ?? null,
      grant: grantState(grantById.get(id)),
      hasSsoLogin: withTokens.has(id),
    });
  };
  for (const c of characters) add(c.id, c.name, c.accountId);
  for (const g of grants) add(g.characterId, g.characterName || `Character ${g.characterId}`, null);
  // A character MCO reads through the bridge that the bridge no longer lists
  // (deleted there, or access revoked) still belongs in the list, as "none".
  for (const id of listBridgeCharacterIds()) add(id, tracked.get(id)?.name ?? `Character ${id}`, null);

  return [...result.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Ask the bridge for access to these characters with MCO's complete scope
 * list. Each becomes a request in the bridge's Requests view; approval is
 * picked up by the next overview. The list is always complete — an approval
 * replaces the grant's scopes — so an alt corp's blueprint reader keeps its
 * corp scope.
 */
export async function requestBridgeCharacterAccess(
  characterIds: readonly number[],
): Promise<{ granted: number; pending: number; missing: number }> {
  const conn = requireBridge();
  const counts = { granted: 0, pending: 0, missing: 0 };
  const tracked = new Set(listCharacters().map((c) => c.id));
  for (const characterId of characterIds) {
    const held = tracked.has(characterId) ? grantedScopes(characterId) : [];
    const scopes = scopesToRequest(ESI_SCOPES, OPTIONAL_ESI_SCOPES, held);
    counts[await requestBridgeAccess(conn, characterId, scopes)] += 1;
  }
  return counts;
}

/**
 * Read these characters through the bridge from now on. Characters MCO doesn't
 * track yet are added. Only characters with a grant are switched; the rest are
 * reported back so the UI can say "approve them first".
 *
 * With `mapAccounts`, a character MCO hasn't put in an account yet gets the
 * MCO account named like its bridge account (created if missing). One already
 * in an account keeps it — that was the user's choice.
 */
export async function useBridgeFor(
  characterIds: readonly number[],
  options: {
    mapAccounts: boolean;
    /** Resolve only after the first sync of the switched characters has finished. */
    waitForSync?: boolean;
  },
): Promise<BridgeAdoptResult> {
  const conn = requireBridge();
  const [characters, accounts, grants] = await Promise.all([
    listBridgeCharacters(conn),
    listBridgeAccounts(conn),
    listBridgeGrants(conn),
  ]);
  const grantById = new Map(grants.map((g) => [g.characterId, g]));
  const bridgeCharacter = new Map(characters.map((c) => [c.id, c]));

  const result: BridgeAdoptResult = { adopted: [], notGranted: [], accountsAssigned: 0, accountsCreated: 0 };
  for (const id of characterIds) {
    const grant = grantById.get(id);
    if (!grant) {
      result.notGranted.push(id);
      continue;
    }
    ensureCharacter(id, bridgeCharacter.get(id)?.name ?? (grant.characterName || `Character ${id}`));
    result.adopted.push(id);
  }
  setAuthSource(result.adopted, 'bridge');
  replaceBridgeGrants(grants);

  if (options.mapAccounts && accounts !== null) {
    const bridgeAccountName = new Map(accounts.map((a) => [a.id, a.name]));
    const mcoAccountByLabel = new Map(listAccounts().map((a) => [a.label.trim().toLowerCase(), a.id]));
    const current = new Map(listCharacters().map((c) => [c.id, c.accountId]));
    for (const id of result.adopted) {
      if (current.get(id) != null) continue;
      const bridgeAccountId = bridgeCharacter.get(id)?.accountId ?? null;
      const name = bridgeAccountId !== null ? bridgeAccountName.get(bridgeAccountId) : undefined;
      if (!name) continue;
      const key = name.trim().toLowerCase();
      let accountId = mcoAccountByLabel.get(key);
      if (accountId === undefined) {
        accountId = createAccount(name.trim()).id;
        mcoAccountByLabel.set(key, accountId);
        result.accountsCreated += 1;
      }
      assignAccount(id, accountId);
      result.accountsAssigned += 1;
    }
  }

  if (result.adopted.length > 0) {
    notifyCharactersChanged('sync', result.adopted);
    // First sync in the background by default, like a sign-in's: the Settings
    // page shows progress through the usual sync-progress events.
    const firstSync = syncCharacters(result.adopted)
      .then(() => notifyCharactersChanged('sync', result.adopted))
      .catch((err: unknown) => console.warn('[bridge] first sync after switching failed:', err));
    if (options.waitForSync) await firstSync;
  }
  return result;
}

/**
 * Move characters back to their own SSO login. Only characters MCO still
 * holds a login for can go back; the rest need "Add character" (a new SSO
 * sign-in), which switches them on its own.
 */
export function useSsoFor(characterIds: readonly number[]): { switched: number; noLogin: number } {
  const withTokens = charactersWithTokens();
  const switchable = characterIds.filter((id) => withTokens.has(id));
  setAuthSource(switchable, 'sso');
  if (switchable.length > 0) notifyCharactersChanged('sync', switchable);
  return { switched: switchable.length, noLogin: characterIds.length - switchable.length };
}

/**
 * Delete MCO's own SSO login for characters that read ESI through the bridge,
 * so the bridge is the one place their tokens live. Refuses characters still
 * on SSO — that would sign them out.
 */
export function forgetSsoLogins(characterIds: readonly number[]): number {
  const sources = listAuthSources();
  let removed = 0;
  for (const id of characterIds) {
    if (sources.get(id) !== 'bridge') continue;
    deleteToken(id);
    removed += 1;
  }
  return removed;
}

/**
 * Refresh the stored grants from the bridge — the sweep calls this before
 * syncing, so a revocation or a new approval is seen within the hour even if
 * nobody opens Settings. Never throws; a bridge that's down leaves the last
 * known grants in place and its characters fail their sync with a clear reason.
 */
export async function refreshBridgeGrants(): Promise<void> {
  if (listBridgeCharacterIds().length === 0) return;
  const conn = activeBridge();
  if (!conn) return;
  try {
    replaceBridgeGrants(await listBridgeGrants(conn));
  } catch (err) {
    if (err instanceof BridgeError && err.kind === 'unauthorized') forgetBridgeKey(conn.baseUrl);
    console.warn('[bridge] could not refresh grants:', err instanceof Error ? err.message : err);
  }
}
