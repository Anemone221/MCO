import { safeStorage } from 'electron';
import { getSetting, setSetting } from '../db/repositories/appSettings';
import {
  deleteBridgeRegistration,
  getAuthSource,
  getBridgeGrantScopes,
  getBridgeRegistration,
  saveBridgeRegistration,
} from '../db/repositories/bridge';
import { BridgeError, type BridgeConnectionInfo } from '../esi/bridge';
import { UserFacingError } from '../errors';

/**
 * Where the ESI Bridge is and what MCO holds for it: the active address
 * (`app_settings`) and its API key (`bridge_registrations`, encrypted with
 * safeStorage — the key is a bearer credential for every character the user
 * approves, so it gets the same protection as a refresh token).
 */

const BASE_URL_SETTING = 'bridge.baseUrl';

export function getBridgeBaseUrl(): string | null {
  const value = getSetting(BASE_URL_SETTING);
  return value === null || value === '' ? null : value;
}

export function setBridgeBaseUrl(baseUrl: string | null): void {
  setSetting(BASE_URL_SETTING, baseUrl ?? '');
}

/**
 * Decrypting through the OS keychain is not free and `esiGet` asks for the key
 * on every bridge request, so the last decryption is remembered against the
 * ciphertext it came from: a re-registration writes a new row and misses.
 */
let keyMemo: { encrypted: Buffer; apiKey: string } | null = null;

function decryptKey(encrypted: Buffer): string {
  if (keyMemo && keyMemo.encrypted.equals(encrypted)) return keyMemo.apiKey;
  const apiKey = safeStorage.decryptString(encrypted);
  keyMemo = { encrypted: Buffer.from(encrypted), apiKey };
  return apiKey;
}

/** Encrypt and keep the API key minted for this bridge address. */
export function storeBridgeKey(baseUrl: string, apiKey: string, applicationId: number | null): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new UserFacingError(
      'OS-level encryption is unavailable; the ESI Bridge key cannot be stored securely.',
    );
  }
  saveBridgeRegistration({
    baseUrl,
    apiKeyEncrypted: safeStorage.encryptString(apiKey),
    applicationId,
  });
}

/** Drop a key the bridge rejected (401), so the next connect registers afresh. */
export function forgetBridgeKey(baseUrl: string): void {
  deleteBridgeRegistration(baseUrl);
  keyMemo = null;
}

/** The active bridge and its key, or null when none is set up or registered. */
export function activeBridge(): BridgeConnectionInfo | null {
  const baseUrl = getBridgeBaseUrl();
  if (baseUrl === null) return null;
  const registration = getBridgeRegistration(baseUrl);
  if (!registration) return null;
  return { baseUrl, apiKey: decryptKey(registration.apiKeyEncrypted) };
}

/**
 * How `esiGet` should send an authenticated request for this character: null
 * for its own SSO token, or the bridge to send it through.
 *
 * Throws — before any request — when the character is set to the bridge but
 * MCO has nothing to send: no bridge configured, or no grant on record. Calling
 * `/proxy/...` without a grant would also create an empty, scope-less access
 * request in the bridge's window, which the bridge's guide asks apps not to do.
 */
export function bridgeRouteFor(characterId: number): BridgeConnectionInfo | null {
  if (getAuthSource(characterId) !== 'bridge') return null;
  const bridge = activeBridge();
  if (!bridge) {
    throw new BridgeError(
      'unauthorized',
      'This character reads ESI through ESI Bridge, which is not connected. Connect it in Settings.',
    );
  }
  if (getBridgeGrantScopes(characterId) === null) {
    throw new BridgeError(
      'no-access',
      'ESI Bridge has not approved MCO for this character. Request access in Settings → ESI Bridge.',
    );
  }
  return bridge;
}
