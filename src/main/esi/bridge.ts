import { USER_AGENT } from '../config';
import { UserFacingError } from '../errors';
import {
  BRIDGE_API_KEY_HEADER,
  BRIDGE_APP_NAME,
  parseAccounts,
  parseCharacters,
  parseGrants,
  parsePermissions,
  parseRegistration,
  type BridgeAccount,
  type BridgeCharacter,
  type BridgeGrant,
  type BridgePermission,
  type BridgePermissionStatus,
  type BridgeRegistration,
} from './bridgeProtocol';

/**
 * The ESI Bridge's own API (`/healthz`, `/api/*`): registering, asking for
 * permissions and character access, and reading what was granted. ESI calls
 * themselves go through `esiGet` (`./client.ts`), which routes a bridge
 * character's request to `/proxy/...`; nothing here talks to ESI.
 */

/** The bridge is local (or on the LAN); anything slower than this is not answering. */
const BRIDGE_TIMEOUT_MS = 10_000;

/** What went wrong talking to the bridge, so callers can react rather than parse messages. */
export type BridgeErrorKind =
  /** Nothing answered at the address. */
  | 'unreachable'
  /** The API key was missing or rejected (401). */
  | 'unauthorized'
  /** No grant for this character (403 on `/proxy`), or a permission not granted. */
  | 'no-access'
  /** The bridge couldn't get a token or reach ESI (502). */
  | 'upstream'
  /** Any other unexpected answer. */
  | 'failed';

/** A bridge failure, worded for the user — every kind is something they can act on. */
export class BridgeError extends UserFacingError {
  constructor(
    readonly kind: BridgeErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'BridgeError';
  }
}

export interface BridgeConnectionInfo {
  baseUrl: string;
  apiKey: string;
}

async function bridgeFetch(
  baseUrl: string,
  path: string,
  init: { method?: 'GET' | 'POST'; apiKey?: string; body?: unknown } = {},
): Promise<Response> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
  if (init.apiKey) headers[BRIDGE_API_KEY_HEADER] = init.apiKey;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BRIDGE_TIMEOUT_MS);
  try {
    return await fetch(`${baseUrl}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: controller.signal,
    });
  } catch (err) {
    console.warn(`[bridge] ${init.method ?? 'GET'} ${baseUrl}${path} failed:`, err);
    throw new BridgeError(
      'unreachable',
      `ESI Bridge isn't answering at ${baseUrl}. Start ESI Bridge, or check the address in Settings.`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Turn a non-2xx answer from `/api/*` into a {@link BridgeError}. */
async function failure(res: Response, what: string): Promise<BridgeError> {
  const body = (await res.text().catch(() => '')).trim().slice(0, 200);
  console.warn(`[bridge] ${what} answered ${res.status}: ${body}`);
  if (res.status === 401) {
    return new BridgeError(
      'unauthorized',
      'ESI Bridge no longer recognizes MCO (its key was rejected). Connect again to re-register.',
    );
  }
  if (res.status === 403) {
    return new BridgeError('no-access', 'ESI Bridge has not approved that for MCO yet.');
  }
  return new BridgeError('failed', `ESI Bridge could not ${what} (HTTP ${res.status}).`);
}

async function json(res: Response, what: string): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new BridgeError('failed', `ESI Bridge sent an unreadable answer to ${what}.`);
  }
}

/** `GET /healthz` — true when the bridge is up. Never throws. */
export async function bridgeHealthy(baseUrl: string): Promise<boolean> {
  try {
    const res = await bridgeFetch(baseUrl, '/healthz');
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * `POST /api/register` — mint this install's API key. Call once per bridge
 * URL and keep the key: a second registration is a second, permission-less
 * app in the bridge, and every approval would have to be given again.
 */
export async function registerWithBridge(baseUrl: string): Promise<BridgeRegistration> {
  const res = await bridgeFetch(baseUrl, '/api/register', {
    method: 'POST',
    body: { name: BRIDGE_APP_NAME },
  });
  if (res.status !== 201 && res.status !== 200) throw await failure(res, 'register MCO');
  try {
    return parseRegistration(await json(res, 'register'));
  } catch (err) {
    if (err instanceof BridgeError) throw err;
    throw new BridgeError('failed', 'ESI Bridge sent an unexpected answer when registering MCO.');
  }
}

/**
 * `POST /api/request-permissions` — ask for app-wide permissions, or check on
 * ones asked for before (there is no read-only status endpoint; asking again
 * for a granted permission creates nothing).
 */
export async function requestBridgePermissions(
  conn: BridgeConnectionInfo,
  permissions: readonly BridgePermission[],
): Promise<Partial<Record<BridgePermission, BridgePermissionStatus>>> {
  const res = await bridgeFetch(conn.baseUrl, '/api/request-permissions', {
    method: 'POST',
    apiKey: conn.apiKey,
    body: { permissions },
  });
  if (res.status !== 200 && res.status !== 202) throw await failure(res, 'request permissions');
  return parsePermissions(await json(res, 'request-permissions'));
}

/** `GET /api/characters` — every character once `list_characters` is granted. */
export async function listBridgeCharacters(conn: BridgeConnectionInfo): Promise<BridgeCharacter[]> {
  const res = await bridgeFetch(conn.baseUrl, '/api/characters', { apiKey: conn.apiKey });
  if (!res.ok) throw await failure(res, 'list characters');
  return parseCharacters(await json(res, 'characters'));
}

/** `GET /api/accounts` — needs `list_accounts`; null when it isn't granted. */
export async function listBridgeAccounts(conn: BridgeConnectionInfo): Promise<BridgeAccount[] | null> {
  const res = await bridgeFetch(conn.baseUrl, '/api/accounts', { apiKey: conn.apiKey });
  if (res.status === 403) return null;
  if (!res.ok) throw await failure(res, 'list accounts');
  return parseAccounts(await json(res, 'accounts'));
}

/**
 * `POST /api/request-access` — ask for one character with the complete scope
 * list (an approval replaces the grant's scopes). 'missing' when the bridge
 * has no such character.
 */
export async function requestBridgeAccess(
  conn: BridgeConnectionInfo,
  characterId: number,
  scopes: readonly string[],
): Promise<'granted' | 'pending' | 'missing'> {
  const res = await bridgeFetch(conn.baseUrl, '/api/request-access', {
    method: 'POST',
    apiKey: conn.apiKey,
    body: { character_id: characterId, scopes },
  });
  if (res.status === 404) return 'missing';
  if (res.status === 200) return 'granted';
  if (res.status === 202) return 'pending';
  throw await failure(res, 'request character access');
}

/** `GET /api/grants` — read-only: which characters MCO may use, with which scopes. */
export async function listBridgeGrants(conn: BridgeConnectionInfo): Promise<BridgeGrant[]> {
  const res = await bridgeFetch(conn.baseUrl, '/api/grants', { apiKey: conn.apiKey });
  if (!res.ok) throw await failure(res, 'read its grants');
  return parseGrants(await json(res, 'grants'));
}
