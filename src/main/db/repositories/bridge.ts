import type { CharacterAuthSource } from '@shared/types';
import { getDb } from '../index';

/**
 * ESI Bridge state (migration v42): the API key per bridge URL, which
 * transport each character uses, and the grants the bridge last reported.
 */

export interface StoredBridgeRegistration {
  baseUrl: string;
  apiKeyEncrypted: Buffer;
  applicationId: number | null;
  registeredAt: string;
}

export function getBridgeRegistration(baseUrl: string): StoredBridgeRegistration | null {
  const row = getDb()
    .prepare(
      `SELECT base_url, api_key_encrypted, application_id, registered_at
       FROM bridge_registrations WHERE base_url = ?`,
    )
    .get(baseUrl) as
    | { base_url: string; api_key_encrypted: Buffer; application_id: number | null; registered_at: string }
    | undefined;
  if (!row) return null;
  return {
    baseUrl: row.base_url,
    apiKeyEncrypted: row.api_key_encrypted,
    applicationId: row.application_id,
    registeredAt: row.registered_at,
  };
}

export function saveBridgeRegistration(input: {
  baseUrl: string;
  apiKeyEncrypted: Buffer;
  applicationId: number | null;
}): void {
  getDb()
    .prepare(
      `INSERT INTO bridge_registrations (base_url, api_key_encrypted, application_id)
       VALUES (@baseUrl, @apiKeyEncrypted, @applicationId)
       ON CONFLICT(base_url) DO UPDATE SET
         api_key_encrypted = excluded.api_key_encrypted,
         application_id = excluded.application_id,
         registered_at = datetime('now')`,
    )
    .run(input);
}

export function deleteBridgeRegistration(baseUrl: string): void {
  getDb().prepare('DELETE FROM bridge_registrations WHERE base_url = ?').run(baseUrl);
}

/** How the character reaches ESI; null for a character MCO doesn't track. */
export function getAuthSource(characterId: number): CharacterAuthSource | null {
  const row = getDb()
    .prepare('SELECT auth_source FROM characters WHERE id = ?')
    .get(characterId) as { auth_source: CharacterAuthSource } | undefined;
  return row?.auth_source ?? null;
}

/** Move characters onto (or off) the bridge in one transaction. */
export function setAuthSource(characterIds: readonly number[], source: CharacterAuthSource): void {
  const db = getDb();
  const stmt = db.prepare('UPDATE characters SET auth_source = ? WHERE id = ?');
  db.transaction((ids: readonly number[]) => {
    for (const id of ids) stmt.run(source, id);
  })(characterIds);
}

export function listBridgeCharacterIds(): number[] {
  const rows = getDb()
    .prepare("SELECT id FROM characters WHERE auth_source = 'bridge' ORDER BY id")
    .all() as Array<{ id: number }>;
  return rows.map((r) => r.id);
}

/** Every tracked character's transport, in one query. */
export function listAuthSources(): Map<number, CharacterAuthSource> {
  const rows = getDb().prepare('SELECT id, auth_source FROM characters').all() as Array<{
    id: number;
    auth_source: CharacterAuthSource;
  }>;
  return new Map(rows.map((r) => [r.id, r.auth_source]));
}

/** The approved scopes for one character, or null when it has no grant on record. */
export function getBridgeGrantScopes(characterId: number): string[] | null {
  const row = getDb()
    .prepare('SELECT scopes FROM bridge_grants WHERE character_id = ?')
    .get(characterId) as { scopes: string } | undefined;
  return row ? splitScopes(row.scopes) : null;
}

/** Approved scopes for every character with a grant on record. */
export function listBridgeGrantScopes(): Map<number, string[]> {
  const rows = getDb().prepare('SELECT character_id, scopes FROM bridge_grants').all() as Array<{
    character_id: number;
    scopes: string;
  }>;
  return new Map(rows.map((r) => [r.character_id, splitScopes(r.scopes)]));
}

/**
 * Replace the stored grants with what the bridge just reported. Grants for
 * characters MCO doesn't track are ignored (the foreign key would refuse them
 * anyway); a tracked character missing from `grants` loses its row, which is
 * how a revocation in the bridge's window reaches MCO.
 */
export function replaceBridgeGrants(
  grants: ReadonlyArray<{ characterId: number; scopes: readonly string[] }>,
): void {
  const db = getDb();
  const tracked = new Set(
    (db.prepare('SELECT id FROM characters').all() as Array<{ id: number }>).map((r) => r.id),
  );
  const insert = db.prepare('INSERT INTO bridge_grants (character_id, scopes) VALUES (?, ?)');
  db.transaction(() => {
    db.prepare('DELETE FROM bridge_grants').run();
    for (const grant of grants) {
      if (tracked.has(grant.characterId)) insert.run(grant.characterId, grant.scopes.join(' '));
    }
  })();
}

/** Forget one character's grant — the bridge answered 403 for it. */
export function deleteBridgeGrant(characterId: number): void {
  getDb().prepare('DELETE FROM bridge_grants WHERE character_id = ?').run(characterId);
}

function splitScopes(scopes: string): string[] {
  return scopes.split(' ').filter((s) => s.length > 0);
}
