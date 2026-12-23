import type { EntityName } from '@shared/types';
import { getDb } from '../index';

export type EntityKind = 'corporation' | 'alliance';

/** Record (or refresh) the public name and ticker of a corporation or alliance. */
export function upsertEntityName(
  kind: EntityKind,
  id: number,
  name: string,
  ticker: string | null,
): void {
  getDb()
    .prepare(
      `INSERT INTO entity_names (kind, id, name, ticker, updated_at)
       VALUES (@kind, @id, @name, @ticker, datetime('now'))
       ON CONFLICT(kind, id) DO UPDATE SET
         name = excluded.name,
         ticker = excluded.ticker,
         updated_at = excluded.updated_at`,
    )
    .run({ kind, id, name, ticker });
}

/** Every stored name of one kind, by entity id — one query for the whole roster. */
export function getEntityNames(kind: EntityKind): Map<number, EntityName> {
  const rows = getDb()
    .prepare('SELECT id, name, ticker FROM entity_names WHERE kind = ?')
    .all(kind) as { id: number; name: string; ticker: string | null }[];
  return new Map(rows.map((r) => [r.id, { name: r.name, ticker: r.ticker }]));
}
