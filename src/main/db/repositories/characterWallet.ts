import { getDb } from '../index';
import type { BalanceReading } from '../../wallet/balanceTrend';

export interface CharacterWalletRow {
  characterId: number;
  /** Wallet balance in ISK. */
  balance: number;
  updatedAt: string;
}

interface WalletDbRow {
  character_id: number;
  balance: number;
  updated_at: string;
}

function toRow(row: WalletDbRow): CharacterWalletRow {
  return {
    characterId: row.character_id,
    balance: row.balance,
    updatedAt: row.updated_at,
  };
}

/** Store a balance, and make it the character's reading for today (UTC). */
export function upsertCharacterWallet(characterId: number, balance: number): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO character_wallet (character_id, balance, updated_at)
       VALUES (@characterId, @balance, datetime('now'))
       ON CONFLICT(character_id) DO UPDATE SET
         balance = excluded.balance,
         updated_at = excluded.updated_at`,
    ).run({ characterId, balance });
    db.prepare(
      `INSERT INTO character_wallet_history (character_id, day, balance)
       VALUES (@characterId, date('now'), @balance)
       ON CONFLICT(character_id, day) DO UPDATE SET balance = excluded.balance`,
    ).run({ characterId, balance });
  })();
}

/**
 * Daily balance readings from `fromDay` on, in day order, plus each character's
 * last reading before it so the first day opens with every known balance.
 */
export function listWalletHistory(fromDay: string): BalanceReading[] {
  return getDb()
    .prepare(
      `SELECT h.character_id AS characterId, h.day, h.balance
       FROM character_wallet_history h
       WHERE h.day >= COALESCE(
         (SELECT MAX(p.day) FROM character_wallet_history p
          WHERE p.character_id = h.character_id AND p.day < @fromDay),
         @fromDay)
       ORDER BY h.day`,
    )
    .all({ fromDay }) as BalanceReading[];
}

/** Wallet rows for every character that has synced a balance. */
export function listCharacterWallets(): CharacterWalletRow[] {
  const rows = getDb()
    .prepare('SELECT character_id, balance, updated_at FROM character_wallet')
    .all() as WalletDbRow[];
  return rows.map(toRow);
}

export function getCharacterWalletRow(characterId: number): CharacterWalletRow | null {
  const row = getDb()
    .prepare(
      `SELECT character_id, balance, updated_at
       FROM character_wallet WHERE character_id = ?`,
    )
    .get(characterId) as WalletDbRow | undefined;
  return row ? toRow(row) : null;
}
