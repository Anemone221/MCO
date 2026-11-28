import { beforeEach } from 'vitest';
import { ESI_BASE_URL } from '@main/config';
import type { FakeEve } from './fakeEve';

/**
 * A stand-in for ESI Bridge (https://github.com/BOS-Development/esi-bridge),
 * mounted on the fake network. It keeps the state a real bridge would —
 * registered apps, app-wide permissions, per-character grants — and relays
 * `/proxy/{id}/{path}` to the fake ESI, so the real client runs on top.
 *
 * Its own errors are plain text and ESI's are relayed as JSON, as the real
 * bridge does: that is how MCO tells the two apart.
 */

export const BRIDGE_URL = 'http://bridge.test:8085';

export interface FakeBridgeCharacter {
  id: number;
  name: string;
  accountId: number | null;
}

export interface FakeBridge {
  /** Characters added to the bridge. */
  characters: FakeBridgeCharacter[];
  /** Accounts the user made in the bridge. */
  accounts: Array<{ id: number; name: string }>;
  /** Approved character access for MCO, by character id. */
  grants: Map<number, string[]>;
  /** App-wide permissions MCO holds. */
  permissions: Map<string, 'granted' | 'pending'>;
  /** Access requests waiting in the bridge's Requests view. */
  pendingAccess: Map<number, string[]>;
  /** Every request-access body received, in order. */
  accessRequests: Array<{ characterId: number; scopes: string[] }>;
  /** Every `/proxy` call, in order. */
  proxyCalls: Array<{ characterId: number; path: string; apiKey: string | null; authorization: string | null }>;
  /** How many times MCO registered. */
  registrations: number;
  /** The key the bridge currently accepts; null means none (every call is 401). */
  apiKey: string | null;
  /** Nothing listens: every request fails like a refused connection. */
  down: boolean;
  /** The user approves everything pending in the bridge's window. */
  approveAll(): void;
  /** Answer the next `/proxy` call for this character with a plain-text bridge error. */
  failProxy(characterId: number, status: number, body: string): void;
}

const text = (status: number, body: string): Response =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export function useFakeBridge(eve: FakeEve): FakeBridge {
  const failures = new Map<number, { status: number; body: string }>();
  let keyCounter = 0;

  const bridge: FakeBridge = {
    characters: [],
    accounts: [],
    grants: new Map(),
    permissions: new Map(),
    pendingAccess: new Map(),
    accessRequests: [],
    proxyCalls: [],
    registrations: 0,
    apiKey: null,
    down: false,
    approveAll() {
      for (const [permission, status] of bridge.permissions) {
        if (status === 'pending') bridge.permissions.set(permission, 'granted');
      }
      for (const [characterId, scopes] of bridge.pendingAccess) bridge.grants.set(characterId, scopes);
      bridge.pendingAccess.clear();
    },
    failProxy(characterId, status, body) {
      failures.set(characterId, { status, body });
    },
  };

  beforeEach(() => {
    bridge.characters = [];
    bridge.accounts = [];
    bridge.grants = new Map();
    bridge.permissions = new Map();
    bridge.pendingAccess = new Map();
    bridge.accessRequests = [];
    bridge.proxyCalls = [];
    bridge.registrations = 0;
    bridge.apiKey = null;
    bridge.down = false;
    failures.clear();

    eve.host(BRIDGE_URL, async ({ url, method, headers, body }) => {
      if (bridge.down) throw new TypeError('fetch failed');
      const path = url.pathname;

      if (path === '/healthz') return text(200, 'ok');

      if (path === '/api/register' && method === 'POST') {
        bridge.registrations += 1;
        bridge.apiKey = `key-${++keyCounter}`;
        bridge.permissions = new Map();
        bridge.grants = new Map();
        return Response.json({ application_id: keyCounter, api_key: bridge.apiKey }, { status: 201 });
      }

      const key = headers.get('X-Proxy-Api-Key');
      if (bridge.apiKey === null || key !== bridge.apiKey) return text(401, 'invalid api key');

      if (path === '/api/request-permissions' && method === 'POST') {
        const { permissions } = JSON.parse(body ?? '{}') as { permissions: string[] };
        const result: Record<string, string> = {};
        for (const p of permissions) {
          if (!bridge.permissions.has(p)) bridge.permissions.set(p, 'pending');
          result[p] = bridge.permissions.get(p)!;
        }
        const anyPending = Object.values(result).includes('pending');
        return Response.json(result, { status: anyPending ? 202 : 200 });
      }

      if (path === '/api/characters') {
        const all = bridge.permissions.get('list_characters') === 'granted';
        const withAccounts = bridge.permissions.get('list_accounts') === 'granted';
        return Response.json(
          bridge.characters
            .filter((c) => all || bridge.grants.has(c.id))
            .map((c) => ({
              id: c.id,
              name: c.name,
              ...(withAccounts && c.accountId !== null ? { account_id: c.accountId } : {}),
            })),
        );
      }

      if (path === '/api/accounts') {
        if (bridge.permissions.get('list_accounts') !== 'granted') return text(403, 'forbidden');
        return Response.json(bridge.accounts);
      }

      if (path === '/api/request-access' && method === 'POST') {
        const request = JSON.parse(body ?? '{}') as { character_id: number; scopes: string[] };
        bridge.accessRequests.push({ characterId: request.character_id, scopes: request.scopes });
        if (!bridge.characters.some((c) => c.id === request.character_id)) {
          return text(404, 'unknown character_id');
        }
        const held = bridge.grants.get(request.character_id);
        if (held && request.scopes.every((s) => held.includes(s))) {
          return Response.json({ status: 'granted' });
        }
        bridge.pendingAccess.set(request.character_id, request.scopes);
        return Response.json({ status: 'pending' }, { status: 202 });
      }

      if (path === '/api/grants') {
        return Response.json(
          [...bridge.grants].map(([characterId, scopes]) => ({
            character_id: characterId,
            character_name: bridge.characters.find((c) => c.id === characterId)?.name ?? '',
            scopes,
          })),
        );
      }

      const proxy = /^\/proxy\/(\d+)(\/.*)$/.exec(path);
      if (proxy) {
        const characterId = Number(proxy[1]);
        const esiPath = `${proxy[2]}${url.search}`;
        bridge.proxyCalls.push({
          characterId,
          path: esiPath,
          apiKey: key,
          authorization: headers.get('Authorization'),
        });
        const failure = failures.get(characterId);
        if (failure) {
          failures.delete(characterId);
          return text(failure.status, failure.body);
        }
        if (!bridge.grants.has(characterId)) return text(403, 'no grant for character');
        // Relay to (fake) ESI, as the bridge would — with its own token, which
        // the fake ESI does not check, and without MCO's request headers.
        const upstream = await fetch(`${ESI_BASE_URL}${esiPath}`);
        return new Response(await upstream.text(), {
          status: upstream.status,
          headers: upstream.headers,
        });
      }

      return text(404, 'not found');
    });
  });

  return bridge;
}
