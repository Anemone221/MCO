import { describe, expect, it } from 'vitest';
import { getDb } from '@main/db';
import { createAccount, setAccountOmega } from '@main/db/repositories/accounts';
import { setAuthSource } from '@main/db/repositories/bridge';
import { upsertCharacterFatigue } from '@main/db/repositories/characterFatigue';
import { upsertUnreadMail } from '@main/db/repositories/characterMail';
import { assignAccount } from '@main/db/repositories/characters';
import { listWalletHistory, upsertCharacterWallet } from '@main/db/repositories/characterWallet';
import { replaceJumpClones } from '@main/db/repositories/clones';
import {
  replaceMercenaryDens,
  replaceMercenaryOperations,
  updateMercenaryDenDetail,
  updateMercenaryOperationDetail,
} from '@main/db/repositories/mercenaryDens';
import { replaceQueue } from '@main/db/repositories/skills';
import { markTokenInvalid } from '@main/db/repositories/tokens';
import { buildAttention } from '@main/services/attentionService';
import { buildTimeline } from '@main/services/timelineService';
import { buildWalletTrend } from '@main/services/walletTrendService';
import { seedCharacter } from './support/fakeEve';
import { useFreshProfile } from './support/profile';

const ALICE = 90000001;
const BOB = 90000002;
const CAROL = 90000003;
const NOW = Date.parse('2026-12-15T12:00:00Z');
const HOUR = 3_600_000;

function at(hours: number): string {
  return `${new Date(NOW + hours * HOUR).toISOString().slice(0, 19)}Z`;
}

function train(characterId: number, ...finishHours: Array<number | null>): void {
  replaceQueue(
    characterId,
    finishHours.map((hours, position) => ({
      position,
      skillTypeId: 3300,
      finishLevel: 5,
      startDate: hours === null ? null : at(-24),
      finishDate: hours === null ? null : at(hours),
    })),
  );
}

function den(
  denId: number,
  over: { state?: string; anarchyLevel?: number; reinforcementEnd?: string | null } = {},
): void {
  updateMercenaryDenDetail({
    denId,
    typeId: 1,
    state: over.state ?? 'Running',
    skyhookId: 1,
    skyhookCorporationId: 1,
    skyhookCorporationName: null,
    infomorphs: 0,
    developmentAmount: 0,
    developmentLevel: 0,
    anarchyAmount: 0,
    anarchyLevel: over.anarchyLevel ?? 0,
    reinforcementEnd: over.reinforcementEnd ?? null,
  });
}

/** Attention as `[kind, names]`, the shape every case below is about. */
function attention(): Array<[string, string[]]> {
  return buildAttention(NOW).map((row) => [row.kind, row.subjects.map((s) => s.name)]);
}

describe('needs you', () => {
  useFreshProfile();

  it('says nothing about a healthy fleet, idle characters included', () => {
    seedCharacter({ characterId: ALICE, name: 'Alice' });
    seedCharacter({ characterId: BOB, name: 'Bob' });
    train(ALICE, 24, 200);
    expect(attention()).toEqual([]);
  });

  it('lists short queues soonest first, and idle Omega accounts by label', () => {
    seedCharacter({ characterId: ALICE, name: 'Alice' });
    seedCharacter({ characterId: BOB, name: 'Bob' });
    seedCharacter({ characterId: CAROL, name: 'Carol' });
    train(ALICE, 48);
    train(BOB, -1, 5); // the finished entry ahead of it doesn't count as queued
    train(CAROL, null); // paused: not training
    const account = createAccount('Main');
    setAccountOmega(account.id, true);
    assignAccount(CAROL, account.id);

    expect(attention()).toEqual([
      ['queue-drain', ['Bob', 'Alice']],
      ['omega-idle', ['Main']],
    ]);
  });

  it('separates expired logins from missing scopes, and leaves bridge characters out', () => {
    seedCharacter({ characterId: ALICE, name: 'Alice' });
    seedCharacter({ characterId: BOB, name: 'Bob', scopes: ['esi-skills.read_skills.v1'] });
    seedCharacter({ characterId: CAROL, name: 'Carol' });
    markTokenInvalid(ALICE);
    markTokenInvalid(CAROL);
    setAuthSource([CAROL], 'bridge');

    expect(attention()).toEqual([
      ['login-expired', ['Alice']],
      ['scope-missing', ['Bob']],
    ]);
  });

  it('lists unread mail, most first, until it is read', () => {
    seedCharacter({ characterId: ALICE, name: 'Alice' });
    seedCharacter({ characterId: BOB, name: 'Bob' });
    upsertUnreadMail(ALICE, 2);
    upsertUnreadMail(BOB, 40);
    const [row] = buildAttention(NOW);
    expect(row!.kind).toBe('unread-mail');
    expect(row!.subjects.map((s) => [s.name, s.unread])).toEqual([
      ['Bob', 40],
      ['Alice', 2],
    ]);

    upsertUnreadMail(ALICE, 0);
    upsertUnreadMail(BOB, 0);
    expect(buildAttention(NOW)).toEqual([]);
  });

  it('puts each den in its most urgent row only', () => {
    seedCharacter({ characterId: ALICE, name: 'Alice' });
    replaceMercenaryDens(
      ALICE,
      [1, 2, 3, 4].map((denId) => ({ denId, planetId: 40000000 + denId })),
    );
    den(1, { state: 'Paused', reinforcementEnd: at(10), anarchyLevel: 4 });
    den(2, { state: 'Disabled' });
    den(3, { anarchyLevel: 2 });
    den(4);

    const rows = buildAttention(NOW);
    expect(rows.map((r) => [r.kind, r.subjects.map((s) => s.key)])).toEqual([
      ['den-reinforced', ['den:1']],
      ['den-disabled', ['den:2']],
      ['den-anarchy', ['den:3']],
    ]);
    expect(rows[0]!.subjects[0]!.deadline).toBe(at(10));
  });
});

describe('timeline', () => {
  useFreshProfile();

  it('has one event per running timer, and none for paused or elapsed ones', () => {
    for (const [characterId, name] of [
      [ALICE, 'Alice'],
      [BOB, 'Bob'],
      [CAROL, 'Carol'],
    ] as const) {
      seedCharacter({ characterId, name });
    }
    train(ALICE, 10, 30);
    train(BOB, null);
    upsertCharacterFatigue({
      characterId: ALICE,
      jumpFatigueExpireDate: at(2),
      lastJumpDate: at(-1),
    });
    upsertCharacterFatigue({
      characterId: BOB,
      jumpFatigueExpireDate: at(-2),
      lastJumpDate: at(-9),
    });
    const clone = { jumpCloneId: 1, name: null, locationId: 1, locationType: null, implants: [] };
    const meta = { lastCloneJumpDate: at(-4), homeLocationId: null, homeLocationType: null };
    replaceJumpClones(ALICE, [clone], meta);
    replaceJumpClones(BOB, [], meta); // nowhere to jump
    replaceMercenaryDens(CAROL, [{ denId: 1, planetId: 40000001 }]);
    den(1, { state: 'Paused', reinforcementEnd: at(7) });
    replaceMercenaryOperations(CAROL, [
      { operationId: 'open', denId: 1 },
      { operationId: 'lapsed', denId: 1 },
    ]);
    for (const [operationId, hours] of [
      ['open', 3],
      ['lapsed', -3],
    ] as const) {
      updateMercenaryOperationDetail({
        operationId,
        state: 'Available',
        dungeonTypeId: 1,
        expires: at(hours),
      });
    }

    const byKey = new Map(buildTimeline(NOW).map((e) => [e.key, e]));
    expect([...byKey.keys()].sort()).toEqual([
      `clone-jump:${ALICE}`,
      'den:1',
      `fatigue:${ALICE}`,
      'operation:open',
      `queue:${ALICE}`,
    ]);
    // A queue runs from the skill in training to the last one behind it.
    expect(byKey.get(`queue:${ALICE}`)).toMatchObject({ start: at(-24), end: at(30) });
    // No Infomorph Synchronizing: the full 24 hours from the jump.
    expect(Date.parse(byKey.get(`clone-jump:${ALICE}`)!.end)).toBe(NOW + 20 * HOUR);
  });
});

describe('wallet trend', () => {
  useFreshProfile();

  function bank(characterId: number, day: string, balance: number): void {
    getDb()
      .prepare('INSERT INTO character_wallet_history (character_id, day, balance) VALUES (?, ?, ?)')
      .run(characterId, day, balance);
  }

  it('keeps the last balance of a day, and forgets a removed character', () => {
    seedCharacter({ characterId: ALICE, name: 'Alice' });
    upsertCharacterWallet(ALICE, 100);
    upsertCharacterWallet(ALICE, 250);

    expect(buildWalletTrend().days.map((d) => d.totalIsk)).toEqual([250]);

    getDb().prepare('DELETE FROM characters WHERE id = ?').run(ALICE);
    expect(buildWalletTrend().days).toEqual([]);
  });

  it('reads only the last balance before the window', () => {
    seedCharacter({ characterId: ALICE, name: 'Alice' });
    bank(ALICE, '2026-01-01', 1);
    bank(ALICE, '2026-02-01', 2);
    bank(ALICE, '2026-12-10', 3);
    expect(listWalletHistory('2026-12-01').map((r) => r.day)).toEqual(['2026-02-01', '2026-12-10']);
  });
});

describe('at fleet size', () => {
  useFreshProfile();

  it('stays quick with 100 characters and a year of balances', () => {
    const insert = getDb().prepare(
      'INSERT INTO character_wallet_history (character_id, day, balance) VALUES (?, ?, ?)',
    );
    for (let c = 0; c < 100; c += 1) {
      seedCharacter({ characterId: ALICE + c, name: `Pilot ${c}` });
      train(ALICE + c, ...Array.from({ length: 150 }, (_, i) => i + 1));
    }
    getDb().transaction(() => {
      for (let c = 0; c < 100; c += 1) {
        for (let d = 0; d < 365; d += 1) {
          const day = new Date(NOW - d * 24 * HOUR).toISOString().slice(0, 10);
          insert.run(ALICE + c, day, 1_000);
        }
      }
    })();

    const started = performance.now();
    expect(buildAttention(NOW)).toEqual([]);
    expect(buildTimeline(NOW)).toHaveLength(100);
    expect(buildWalletTrend(new Date(NOW)).days.at(-1)!.totalIsk).toBe(100_000);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
