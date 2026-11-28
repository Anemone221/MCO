import { describe, expect, it } from 'vitest';
import { activeBridge, getBridgeBaseUrl } from '@main/auth/bridgeStore';
import { grantedScopes, grantedScopesByCharacter, readRefreshToken } from '@main/auth/token-store';
import { ESI_SCOPES, SCOPE_READ_CORP_BLUEPRINTS } from '@main/config';
import { getDb } from '@main/db';
import { listAccounts } from '@main/db/repositories/accounts';
import {
  getAuthSource,
  getBridgeGrantScopes,
  getBridgeRegistration,
  setAuthSource,
} from '@main/db/repositories/bridge';
import { createAccount } from '@main/db/repositories/accounts';
import { assignAccount, getCharacter } from '@main/db/repositories/characters';
import { getTotalSp } from '@main/db/repositories/skills';
import { getInvalidTokenIds, markTokenInvalid } from '@main/db/repositories/tokens';
import { esiGet } from '@main/esi/client';
import {
  connectBridge,
  forgetSsoLogins,
  getBridgeOverview,
  refreshBridgeGrants,
  requestBridgeCharacterAccess,
  useBridgeFor,
  useSsoFor,
} from '@main/services/bridgeService';
import { syncCharacter } from '@main/services/characterSync';
import { BRIDGE_URL, useFakeBridge } from './support/fakeBridge';
import { answerCharacter, seedCharacter, useFakeEve } from './support/fakeEve';
import { useFreshProfile } from './support/profile';

const ALICE = 90000001;
const BOB = 90000002;
const CAROL = 90000003;

describe('ESI Bridge', () => {
  useFreshProfile();
  const eve = useFakeEve();
  const bridge = useFakeBridge(eve);

  /** Connect, let the user approve the character list, and approve access for `ids`. */
  async function connectAndApprove(ids: number[]): Promise<void> {
    await connectBridge(BRIDGE_URL);
    bridge.approveAll();
    for (const id of ids) bridge.grants.set(id, [...ESI_SCOPES]);
  }

  describe('connecting', () => {
    it('registers once, keeps the key encrypted, and asks for the character list', async () => {
      const overview = await connectBridge(`${BRIDGE_URL}/`);

      expect(bridge.registrations).toBe(1);
      expect(getBridgeBaseUrl()).toBe(BRIDGE_URL);
      const stored = getBridgeRegistration(BRIDGE_URL)!;
      expect(stored.apiKeyEncrypted.toString('utf8')).not.toBe(bridge.apiKey);
      expect(activeBridge()?.apiKey).toBe(bridge.apiKey);
      expect(bridge.permissions.get('list_characters')).toBe('pending');
      expect(overview.connection).toBe('connected');
      expect(overview.permissions.listCharacters).toBe('pending');
    });

    it('reuses the stored key on reconnect, so earlier approvals still stand', async () => {
      await connectBridge(BRIDGE_URL);
      bridge.approveAll();
      await connectBridge(BRIDGE_URL);
      expect(bridge.registrations).toBe(1);
    });

    it('registers afresh when the bridge rejects the stored key', async () => {
      await connectBridge(BRIDGE_URL);
      bridge.apiKey = 'rotated-elsewhere';
      await connectBridge(BRIDGE_URL);
      expect(bridge.registrations).toBe(2);
      expect(activeBridge()?.apiKey).toBe(bridge.apiKey);
    });

    it('refuses an address that does not answer, without saving it', async () => {
      bridge.down = true;
      await expect(connectBridge(BRIDGE_URL)).rejects.toThrow(/isn't answering/);
      expect(getBridgeBaseUrl()).toBeNull();
    });
  });

  describe('overview', () => {
    it('lists bridge characters with their grant and bridge account', async () => {
      bridge.characters = [
        { id: ALICE, name: 'Alice', accountId: 1 },
        { id: BOB, name: 'Bob', accountId: null },
      ];
      bridge.accounts = [{ id: 1, name: 'Main' }];
      await connectAndApprove([ALICE]);

      const overview = await getBridgeOverview();
      expect(overview.permissions).toEqual({ listCharacters: 'granted', listAccounts: 'granted' });
      expect(overview.characters).toEqual([
        expect.objectContaining({ id: ALICE, grant: 'full', bridgeAccountName: 'Main', tracked: false }),
        expect.objectContaining({ id: BOB, grant: 'none', bridgeAccountName: null }),
      ]);
    });

    it('reports a narrowed grant as partial', async () => {
      bridge.characters = [{ id: ALICE, name: 'Alice', accountId: null }];
      await connectAndApprove([]);
      bridge.grants.set(ALICE, [ESI_SCOPES[0]!]);
      const overview = await getBridgeOverview();
      expect(overview.characters[0]?.grant).toBe('partial');
    });
  });

  describe('requesting access', () => {
    it('asks with the full scope list, keeping an opt-in scope the character holds', async () => {
      bridge.characters = [
        { id: ALICE, name: 'Alice', accountId: null },
        { id: BOB, name: 'Bob', accountId: null },
      ];
      seedCharacter({ characterId: ALICE, name: 'Alice', scopes: [...ESI_SCOPES, SCOPE_READ_CORP_BLUEPRINTS] });
      await connectAndApprove([]);

      const result = await requestBridgeCharacterAccess([ALICE, BOB, CAROL]);

      expect(result).toEqual({ granted: 0, pending: 2, missing: 1 });
      expect(bridge.accessRequests[0]).toEqual({
        characterId: ALICE,
        scopes: [...ESI_SCOPES, SCOPE_READ_CORP_BLUEPRINTS],
      });
      expect(bridge.accessRequests[1]?.scopes).toEqual([...ESI_SCOPES]);
    });
  });

  describe('switching characters onto the bridge', () => {
    it('adds untracked characters, switches only approved ones, and maps accounts', async () => {
      bridge.characters = [
        { id: ALICE, name: 'Alice', accountId: 1 },
        { id: BOB, name: 'Bob', accountId: 1 },
        { id: CAROL, name: 'Carol', accountId: 2 },
      ];
      bridge.accounts = [
        { id: 1, name: 'Main' },
        { id: 2, name: 'Alts' },
      ];
      // Bob is already tracked and already in an account of the user's choosing.
      seedCharacter({ characterId: BOB, name: 'Bob' });
      const mine = createAccount('Mine');
      assignAccount(BOB, mine.id);
      answerCharacter(eve, ALICE, 'Alice');
      answerCharacter(eve, BOB, 'Bob');
      await connectAndApprove([ALICE, BOB]);

      const result = await useBridgeFor([ALICE, BOB, CAROL], { mapAccounts: true, waitForSync: true });

      expect(result.adopted).toEqual([ALICE, BOB]);
      expect(result.notGranted).toEqual([CAROL]);
      expect(getAuthSource(ALICE)).toBe('bridge');
      expect(getAuthSource(BOB)).toBe('bridge');
      expect(getCharacter(CAROL)).toBeNull();
      expect(result.accountsCreated).toBe(1);
      expect(result.accountsAssigned).toBe(1);
      const main = listAccounts().find((a) => a.label === 'Main')!;
      expect(getCharacter(ALICE)?.accountId).toBe(main.id);
      expect(getCharacter(BOB)?.accountId).toBe(mine.id);
    });
  });

  describe('reading ESI through the bridge', () => {
    async function bridgedAlice(): Promise<void> {
      bridge.characters = [{ id: ALICE, name: 'Alice', accountId: null }];
      answerCharacter(eve, ALICE, 'Alice');
      await connectAndApprove([ALICE]);
      await useBridgeFor([ALICE], { mapAccounts: false, waitForSync: true });
      bridge.proxyCalls.length = 0;
    }

    it('syncs through /proxy with the API key and no token of its own', async () => {
      await bridgedAlice();
      // The first sync after switching ran through the bridge; so does a later one.
      expect(getTotalSp(ALICE)).toBe(1_280_000);
      getDb().prepare('DELETE FROM esi_cache').run();

      await syncCharacter(ALICE);

      expect(getTotalSp(ALICE)).toBe(1_280_000);
      expect(bridge.proxyCalls.length).toBeGreaterThan(5);
      expect(bridge.proxyCalls.every((c) => c.apiKey === bridge.apiKey)).toBe(true);
      expect(bridge.proxyCalls.every((c) => c.authorization === null)).toBe(true);
      expect(bridge.proxyCalls.map((c) => c.path)).toContain(`/characters/${ALICE}/skills`);
      expect(eve.tokenRequests).toHaveLength(0);
    });

    it('takes the bridge grant as the character’s scopes', async () => {
      await bridgedAlice();
      expect(grantedScopes(ALICE)).toEqual([...ESI_SCOPES]);
      expect(grantedScopesByCharacter().get(ALICE)).toEqual([...ESI_SCOPES]);
    });

    it('does not call a bridge character’s old dead SSO token "login expired"', async () => {
      seedCharacter({ characterId: ALICE, name: 'Alice' });
      markTokenInvalid(ALICE);
      expect(getInvalidTokenIds().has(ALICE)).toBe(true);
      await bridgedAlice();
      expect(getInvalidTokenIds().has(ALICE)).toBe(false);
    });

    it('forgets a grant the bridge refuses, and stops asking until it is back', async () => {
      await bridgedAlice();
      bridge.grants.delete(ALICE);
      eve.esi(`/characters/${ALICE}/wallet`, { body: 1 });
      getDb().prepare('DELETE FROM esi_cache').run();

      await expect(esiGet(`/characters/${ALICE}/wallet`, { characterId: ALICE })).rejects.toThrow(
        /not approved MCO/,
      );
      expect(getBridgeGrantScopes(ALICE)).toBeNull();

      const calls = bridge.proxyCalls.length;
      await expect(esiGet(`/characters/${ALICE}/wallet`, { characterId: ALICE })).rejects.toThrow();
      expect(bridge.proxyCalls.length).toBe(calls);

      // Re-approved in the bridge's window; the sweep's grant refresh picks it up.
      bridge.grants.set(ALICE, [...ESI_SCOPES]);
      await refreshBridgeGrants();
      await expect(esiGet<number>(`/characters/${ALICE}/wallet`, { characterId: ALICE })).resolves.toBe(1);
    });

    it('drops a key the bridge rejects', async () => {
      await bridgedAlice();
      bridge.failProxy(ALICE, 401, 'invalid api key');
      getDb().prepare('DELETE FROM esi_cache').run();

      await expect(esiGet(`/characters/${ALICE}/wallet`, { characterId: ALICE })).rejects.toThrow(
        /no longer recognizes MCO/,
      );
      expect(getBridgeRegistration(BRIDGE_URL)).toBeNull();
    });

    it('passes a relayed ESI error through as ESI’s, not the bridge’s', async () => {
      await bridgedAlice();
      eve.esi(`/characters/${ALICE}/wallet`, { status: 403, body: { error: 'token not valid for scope' } });
      getDb().prepare('DELETE FROM esi_cache').run();

      await expect(esiGet(`/characters/${ALICE}/wallet`, { characterId: ALICE })).rejects.toMatchObject({
        name: 'EsiHttpError',
        status: 403,
      });
      // ESI's 403 is a scope problem, not a revoked grant.
      expect(getBridgeGrantScopes(ALICE)).not.toBeNull();
    });

    it('keeps public routes off the bridge', async () => {
      await bridgedAlice();
      eve.esi('/status/', { body: { players: 1 } });
      await esiGet('/status/');
      expect(bridge.proxyCalls).toHaveLength(0);
      expect(eve.count('/status/')).toBe(1);
    });
  });

  describe('going back and cleaning up', () => {
    it('moves back to SSO only characters MCO still has a login for', async () => {
      seedCharacter({ characterId: ALICE, name: 'Alice' });
      seedCharacter({ characterId: BOB, name: 'Bob' });
      setAuthSource([ALICE, BOB], 'bridge');
      getDb().prepare('DELETE FROM tokens WHERE character_id = ?').run(BOB);

      expect(useSsoFor([ALICE, BOB])).toEqual({ switched: 1, noLogin: 1 });
      expect(getAuthSource(ALICE)).toBe('sso');
      expect(getAuthSource(BOB)).toBe('bridge');
    });

    it('deletes MCO logins only for characters on the bridge', async () => {
      seedCharacter({ characterId: ALICE, name: 'Alice' });
      seedCharacter({ characterId: BOB, name: 'Bob' });
      setAuthSource([ALICE], 'bridge');

      expect(forgetSsoLogins([ALICE, BOB])).toBe(1);
      expect(readRefreshToken(ALICE)).toBeNull();
      expect(readRefreshToken(BOB)).not.toBeNull();
    });
  });
});
