import { SCOPE_READ_ONLINE } from '../config';
import { grantedScopesByCharacter } from '../auth/token-store';
import { listCharacterOnline } from '../db/repositories/characterOnline';
import { getInvalidTokenIds } from '../db/repositories/tokens';

/**
 * Who is logged into Tranquility, for display: characterId → online. A
 * character missing from the map is *unknown*, never "offline".
 *
 * The stored row alone is not enough: a character whose login expired, or whose
 * token lacks the online scope, is no longer polled, so its last value is
 * frozen at whatever it was and would be shown as current forever.
 */
export function onlineByCharacter(): Map<number, boolean> {
  const invalid = getInvalidTokenIds();
  const scopes = grantedScopesByCharacter();
  const result = new Map<number, boolean>();
  for (const { characterId, online } of listCharacterOnline()) {
    if (invalid.has(characterId)) continue;
    if (!scopes.get(characterId)?.includes(SCOPE_READ_ONLINE)) continue;
    result.set(characterId, online);
  }
  return result;
}
