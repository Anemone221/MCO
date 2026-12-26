import { getDb } from '../index';

export function upsertUnreadMail(characterId: number, unreadCount: number): void {
  getDb()
    .prepare(
      `INSERT INTO character_mail (character_id, unread_count, updated_at)
       VALUES (@characterId, @unreadCount, datetime('now'))
       ON CONFLICT(character_id) DO UPDATE SET
         unread_count = excluded.unread_count,
         updated_at = excluded.updated_at`,
    )
    .run({ characterId, unreadCount });
}

export interface UnreadMailRow {
  characterId: number;
  characterName: string;
  unreadCount: number;
}

/** Characters with unread mail as of their last sync, most unread first. */
export function listUnreadMail(): UnreadMailRow[] {
  return getDb()
    .prepare(
      `SELECT m.character_id AS characterId, c.name AS characterName, m.unread_count AS unreadCount
       FROM character_mail m JOIN characters c ON c.id = m.character_id
       WHERE m.unread_count > 0
       ORDER BY m.unread_count DESC, c.name`,
    )
    .all() as UnreadMailRow[];
}
