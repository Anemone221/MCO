/**
 * The parts of the ESI Bridge protocol that need no network, database or
 * Electron: URL handling, telling the bridge's own errors from relayed ESI
 * ones, and checking the shape of what the bridge's API returns. Kept
 * dependency-free so `tests/unit/` covers it directly.
 *
 * Protocol reference: https://github.com/BOS-Development/esi-bridge/blob/main/IMPLEMENTING.md
 */

/** Where the bridge listens unless the user says otherwise. */
export const DEFAULT_BRIDGE_URL = 'http://localhost:8085';

/** Header carrying the API key on every call but `/healthz` and `/api/register`. */
export const BRIDGE_API_KEY_HEADER = 'X-Proxy-Api-Key';

/** The name shown to the user in every approval prompt in the bridge's window. */
export const BRIDGE_APP_NAME = 'MCO (Massive Character Organization)';

/** App-wide permissions MCO asks for: the full character list, and accounts to map buckets from. */
export const BRIDGE_PERMISSIONS = ['list_characters', 'list_accounts'] as const;
export type BridgePermission = (typeof BRIDGE_PERMISSIONS)[number];
export type BridgePermissionStatus = 'granted' | 'pending';

/**
 * Normalize a user-entered bridge address to `scheme://host[:port]` with no
 * trailing slash, or throw a message fit to show the user.
 *
 * Only http(s) is accepted. Credentials and a path are refused rather than
 * dropped: the API key is the only credential the bridge takes, and every
 * route hangs off the root, so either one means the address is wrong.
 */
export function normalizeBridgeUrl(input: string): string {
  const trimmed = input.trim();
  if (trimmed === '') throw new Error('Enter the ESI Bridge address, e.g. http://localhost:8085');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`"${trimmed}" is not a valid address.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The ESI Bridge address must start with http:// or https://');
  }
  if (url.username || url.password) {
    throw new Error('The ESI Bridge address must not contain a user name or password.');
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Enter only the ESI Bridge address (scheme, host and port), with no path.');
  }
  return `${url.protocol}//${url.host}`;
}

/** True when the address points at this machine — the bridge's default, LAN-off binding. */
export function isLoopbackBridgeUrl(baseUrl: string): boolean {
  const host = new URL(baseUrl).hostname;
  return host === 'localhost' || host === '[::1]' || host === '::1' || /^127\./.test(host);
}

/**
 * The bridge URL for one ESI route, authorized as `characterId`.
 *
 * MCO's ESI paths start with a slash and carry no version prefix (ESI is
 * versioned by compatibility date), which is exactly the `{esi_path}` the
 * bridge wants once the leading slash is dropped. The query string rides along.
 */
export function bridgeProxyUrl(baseUrl: string, characterId: number, esiPath: string): string {
  return `${baseUrl}/proxy/${characterId}/${esiPath.replace(/^\/+/, '')}`;
}

/**
 * What a response from `/proxy/...` means.
 *
 * ESI's own responses, errors included, are relayed with ESI's JSON body. The
 * bridge's errors are plain text. That is the documented way to tell them
 * apart, and it matters because the same status means different things: a
 * bridge 403 is "the user hasn't approved MCO for this character", an ESI 403
 * is a missing scope or in-game role.
 */
export type BridgeResponseKind =
  /** ESI answered (successfully or not) and the bridge relayed it. */
  | 'esi'
  /** Missing or invalid API key — the bridge doesn't know this install any more. */
  | 'proxy-auth'
  /** No active grant for this character. */
  | 'proxy-no-grant'
  /** The bridge paused ESI calls: the shared error budget is nearly spent. */
  | 'proxy-throttle'
  /** The bridge couldn't get a token, or couldn't reach ESI. */
  | 'proxy-upstream'
  /** Any other error from the bridge itself (a 400 is a bug on our side). */
  | 'proxy-other';

export function classifyBridgeResponse(status: number, contentType: string | null): BridgeResponseKind {
  if (status < 400) return 'esi';
  if ((contentType ?? '').toLowerCase().includes('json')) return 'esi';
  switch (status) {
    case 401:
      return 'proxy-auth';
    case 403:
      return 'proxy-no-grant';
    case 429:
      return 'proxy-throttle';
    case 502:
      return 'proxy-upstream';
    default:
      return 'proxy-other';
  }
}

/** Every scope in `wanted` is in `granted`. */
export function grantCovers(granted: readonly string[], wanted: readonly string[]): boolean {
  const have = new Set(granted);
  return wanted.every((scope) => have.has(scope));
}

/**
 * The scope list to request for a character.
 *
 * Approving a request *replaces* the grant's scopes, so this is always the
 * complete set — MCO's standard scopes plus any opt-in scope the character
 * already holds (an alt corp's blueprint reader keeps its corp scope).
 */
export function scopesToRequest(
  standard: readonly string[],
  optional: readonly string[],
  currentlyHeld: readonly string[],
): string[] {
  const held = new Set(currentlyHeld);
  return [...standard, ...optional.filter((scope) => held.has(scope))];
}

// ---------------------------------------------------------------------------
// Response shapes. The bridge is a separate program the user may upgrade on its
// own schedule, so its JSON is checked rather than cast.

export interface BridgeCharacter {
  id: number;
  name: string;
  /** Present only once `list_accounts` is granted. */
  accountId: number | null;
}

export interface BridgeAccount {
  id: number;
  name: string;
}

export interface BridgeGrant {
  characterId: number;
  characterName: string;
  scopes: string[];
}

export interface BridgeRegistration {
  applicationId: number | null;
  apiKey: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

class BridgeShapeError extends Error {
  constructor(what: string) {
    super(`ESI Bridge returned an unexpected ${what} response.`);
    this.name = 'BridgeShapeError';
  }
}

export function parseRegistration(body: unknown): BridgeRegistration {
  if (!isRecord(body) || typeof body.api_key !== 'string' || body.api_key.length === 0) {
    throw new BridgeShapeError('register');
  }
  return {
    apiKey: body.api_key,
    applicationId: isId(body.application_id) ? body.application_id : null,
  };
}

export function parsePermissions(body: unknown): Partial<Record<BridgePermission, BridgePermissionStatus>> {
  if (!isRecord(body)) throw new BridgeShapeError('request-permissions');
  const result: Partial<Record<BridgePermission, BridgePermissionStatus>> = {};
  for (const permission of BRIDGE_PERMISSIONS) {
    const status = body[permission];
    if (status === 'granted' || status === 'pending') result[permission] = status;
  }
  return result;
}

export function parseCharacters(body: unknown): BridgeCharacter[] {
  if (!Array.isArray(body)) throw new BridgeShapeError('characters');
  return body.flatMap((row): BridgeCharacter[] =>
    isRecord(row) && isId(row.id) && typeof row.name === 'string'
      ? [{ id: row.id, name: row.name, accountId: isId(row.account_id) ? row.account_id : null }]
      : [],
  );
}

export function parseAccounts(body: unknown): BridgeAccount[] {
  if (!Array.isArray(body)) throw new BridgeShapeError('accounts');
  return body.flatMap((row): BridgeAccount[] =>
    isRecord(row) && isId(row.id) && typeof row.name === 'string'
      ? [{ id: row.id, name: row.name }]
      : [],
  );
}

export function parseGrants(body: unknown): BridgeGrant[] {
  if (!Array.isArray(body)) throw new BridgeShapeError('grants');
  return body.flatMap((row): BridgeGrant[] =>
    isRecord(row) && isId(row.character_id) && Array.isArray(row.scopes)
      ? [
          {
            characterId: row.character_id,
            characterName: typeof row.character_name === 'string' ? row.character_name : '',
            scopes: row.scopes.filter((s): s is string => typeof s === 'string'),
          },
        ]
      : [],
  );
}
