import { describe, expect, it } from 'vitest';
import { ESI_SCOPES, SCOPE_READ_ONLINE } from '@main/config';
import { getDb } from '@main/db';
import { upsertCharacterOnline } from '@main/db/repositories/characterOnline';
import { addMembers, createGroup } from '@main/db/repositories/groups';
import { buildRoster } from '@main/services/characterSync';
import { buildGroupDetail } from '@main/services/groupService';
import { checkOnlineNow } from '@main/services/liveTracking';
import { buildLocationBoard } from '@main/services/locationService';
import { seedCharacter, useFakeEve } from './support/fakeEve';
import { useFreshProfile } from './support/profile';

const ALICE = 90000001;
const BOB = 90000002;
const CAROL = 90000003;

const rosterOnline = (): Record<number, boolean | null> =>
  Object.fromEntries(buildRoster().map((e) => [e.character.id, e.online]));

describe('online status', () => {
  useFreshProfile();
  const eve = useFakeEve();

  it('tells online, offline and never-checked apart on every page that shows it', async () => {
    for (const characterId of [ALICE, BOB, CAROL]) seedCharacter({ characterId });
    upsertCharacterOnline(ALICE, true, null, null);
    upsertCharacterOnline(BOB, false, null, null);
    const group = createGroup('Fleet', null);
    addMembers(group.id, [ALICE, BOB, CAROL]);

    const expected = { [ALICE]: true, [BOB]: false, [CAROL]: null };
    expect(rosterOnline()).toEqual(expected);
    const { members } = await buildGroupDetail(group.id);
    expect(Object.fromEntries(members.map((m) => [m.character.id, m.online]))).toEqual(expected);
    const board = await buildLocationBoard();
    expect(Object.fromEntries(board.map((e) => [e.characterId, e.online]))).toEqual(expected);
  });

  it('reports unknown, not the frozen last value, once a character is no longer polled', () => {
    seedCharacter({ characterId: ALICE });
    seedCharacter({ characterId: BOB, scopes: ESI_SCOPES.filter((s) => s !== SCOPE_READ_ONLINE) });
    upsertCharacterOnline(ALICE, true, null, null);
    upsertCharacterOnline(BOB, true, null, null);
    getDb()
      .prepare("UPDATE tokens SET invalid_at = datetime('now') WHERE character_id = ?")
      .run(ALICE);

    expect(rosterOnline()).toEqual({ [ALICE]: null, [BOB]: null });
  });

  it('checks only the characters asked about, and one failure does not lose the rest', async () => {
    for (const characterId of [ALICE, BOB, CAROL]) seedCharacter({ characterId });
    upsertCharacterOnline(BOB, false, null, null);
    eve.esi(`/characters/${ALICE}/online`, { body: { online: true } });
    eve.esi(`/characters/${BOB}/online`, { status: 403, body: { error: 'forbidden' } });

    expect(await checkOnlineNow([ALICE, BOB])).toEqual({ checked: 2, failed: 1 });

    expect(eve.count(`/characters/${CAROL}/online`)).toBe(0);
    expect(rosterOnline()).toEqual({ [ALICE]: true, [BOB]: false, [CAROL]: null });
  });

  it('asks ESI nothing for a character without the online scope', async () => {
    seedCharacter({ characterId: ALICE, scopes: ESI_SCOPES.filter((s) => s !== SCOPE_READ_ONLINE) });
    expect(await checkOnlineNow([ALICE])).toEqual({ checked: 0, failed: 0 });
    expect(eve.esiRequests).toEqual([]);
  });
});
