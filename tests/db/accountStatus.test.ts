import { describe, expect, it } from 'vitest';
import { getDb } from '@main/db';
import { createAccount, getAccount, setAccountOmega } from '@main/db/repositories/accounts';
import { assignAccount } from '@main/db/repositories/characters';
import { replaceSkillAttributes } from '@main/db/repositories/sde';
import {
  applyDetectedAccountStates,
  assignCharacterAccount,
  listAccountsWithDetection,
} from '@main/services/accountStatusService';
import { syncCharacter } from '@main/services/characterSync';
import { answerCharacter, seedCharacter, useFakeEve } from './support/fakeEve';
import { useFreshProfile } from './support/profile';

const ALICE = 90000001;
const BOB = 90000002;
/** What the fake character's attributes give for perception/willpower: 20 + 20 / 2. */
const FULL_SPEED = 30;

describe('Alpha/Omega detection', () => {
  useFreshProfile();
  const eve = useFakeEve();

  /** A signed-in character whose one queue entry trains at `spPerMinute` (none when null). */
  function character(id: number, name: string, spPerMinute: number | null): void {
    seedCharacter({ characterId: id, name });
    answerCharacter(eve, id, name);
    const start = Date.now() - 3_600_000;
    eve.esi(`/characters/${id}/skillqueue`, {
      body:
        spPerMinute === null
          ? []
          : [
              {
                queue_position: 0,
                skill_id: 3328,
                finished_level: 4,
                start_date: new Date(start).toISOString(),
                finish_date: new Date(start + 1000 * 60_000).toISOString(),
                level_start_sp: 0,
                training_start_sp: 500,
                level_end_sp: 500 + spPerMinute * 1000,
              },
            ],
    });
    replaceSkillAttributes([
      { skillTypeId: 3328, primaryAttributeId: 167, secondaryAttributeId: 168 },
    ]);
  }

  function reduceSkills(id: number): void {
    eve.esi(`/characters/${id}/skills`, {
      body: {
        total_sp: 256_000,
        skills: [
          {
            skill_id: 3300,
            skillpoints_in_skill: 256_000,
            trained_skill_level: 5,
            active_skill_level: 4,
          },
        ],
      },
    });
  }

  it('sets the flag from the queue speed a sync reads', async () => {
    character(ALICE, 'Alice', FULL_SPEED);
    character(BOB, 'Bob', FULL_SPEED / 2);
    const omega = createAccount('Omega');
    const alpha = createAccount('Alpha');
    setAccountOmega(alpha.id, true);
    assignAccount(ALICE, omega.id);
    assignAccount(BOB, alpha.id);

    await syncCharacter(ALICE);
    await syncCharacter(BOB);

    expect(getAccount(omega.id)?.isOmega).toBe(true);
    expect(getAccount(alpha.id)?.isOmega).toBe(false);
    expect(listAccountsWithDetection().map((a) => a.detection?.reason)).toEqual([
      'half-speed',
      'full-speed',
    ]);
  });

  it('lets one character with reduced skills make the whole account Alpha', async () => {
    character(ALICE, 'Alice', FULL_SPEED);
    character(BOB, 'Bob', null);
    reduceSkills(BOB);
    const account = createAccount('Main');
    assignAccount(ALICE, account.id);
    await syncCharacter(ALICE);
    await syncCharacter(BOB);
    expect(getAccount(account.id)?.isOmega).toBe(true);

    assignCharacterAccount(BOB, account.id);

    expect(getAccount(account.id)?.isOmega).toBe(false);
    expect(listAccountsWithDetection()[0]?.detection).toEqual({
      state: 'alpha',
      reason: 'reduced-skills',
      characterId: BOB,
      characterName: 'Bob',
    });
  });

  it('keeps the stored flag when nothing gives the state away', async () => {
    character(ALICE, 'Alice', null);
    const account = createAccount('Main');
    setAccountOmega(account.id, true);
    assignAccount(ALICE, account.id);

    await syncCharacter(ALICE);

    expect(listAccountsWithDetection()).toEqual([
      { id: account.id, label: 'Main', color: null, isOmega: true, detection: null },
    ]);
    expect(getAccount(account.id)?.isOmega).toBe(true);
  });

  it('ignores a character that has not synced for a day', async () => {
    character(ALICE, 'Alice', null);
    reduceSkills(ALICE);
    const account = createAccount('Main');
    assignAccount(ALICE, account.id);
    await syncCharacter(ALICE);
    expect(listAccountsWithDetection()[0]?.detection?.state).toBe('alpha');

    getDb().prepare("UPDATE characters SET refreshed_at = datetime('now', '-2 days')").run();
    setAccountOmega(account.id, true);
    applyDetectedAccountStates();

    expect(getAccount(account.id)?.isOmega).toBe(true);
    expect(listAccountsWithDetection()[0]?.detection).toBeNull();
  });
});
