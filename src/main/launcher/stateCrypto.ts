import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { LauncherFormatError } from './launchGroups';

/**
 * Reads and writes the EVE launcher's `state.json`, which it encrypts with
 * Electron's `safeStorage`. MCO's own `safeStorage` holds a different key, so
 * it cannot be used here. Both formats start with "v10":
 *
 * - Windows: 12-byte nonce + AES-256-GCM + 16-byte tag, under a key kept
 *   DPAPI-wrapped in the launcher's `Local State`.
 * - macOS: AES-128-CBC with a fixed IV, under a key derived from a password in
 *   the login Keychain. Nothing authenticates it, so the checks after decrypting
 *   (padding, strict UTF-8, JSON) are what catch a wrong key or a damaged file.
 *   Constants: Chromium's `os_crypt/async/browser/keychain_key_provider.mm`.
 *
 * The plaintext contains every launcher account's sign-in tokens. Nothing in
 * this file may log it, cache it, or put any of it in an error message —
 * including `JSON.parse` errors, which quote the text they failed on.
 */

const VERSION = Buffer.from('v10');
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const DPAPI_PREFIX = 'DPAPI';
const CBC_IV = Buffer.alloc(16, ' ');

/** The launcher's key and the cipher its operating system uses it with. */
export interface StateKey {
  scheme: 'aes-256-gcm' | 'aes-128-cbc';
  key: Buffer;
}

export type JsonObject = Record<string, unknown>;

function parseObject(text: string, what: string): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new LauncherFormatError(`${what} is not valid JSON`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new LauncherFormatError(`${what} has an unknown format`);
  }
  return value as JsonObject;
}

/** The DPAPI-wrapped key inside the launcher's `Local State` file. */
export function wrappedKeyFrom(localState: string): Buffer {
  const crypt = parseObject(localState, "the launcher's Local State")['os_crypt'];
  const encoded = (crypt as JsonObject | undefined)?.['encrypted_key'];
  const raw = Buffer.from(typeof encoded === 'string' ? encoded : '', 'base64');
  if (raw.subarray(0, DPAPI_PREFIX.length).toString('latin1') !== DPAPI_PREFIX) {
    throw new LauncherFormatError("the launcher's encryption key was not found");
  }
  return raw.subarray(DPAPI_PREFIX.length);
}

/** The macOS key, from the password `safeStorage` keeps in the Keychain. */
export function macStateKey(password: string): StateKey {
  return { scheme: 'aes-128-cbc', key: pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1') };
}

function decrypt(body: Buffer, { scheme, key }: StateKey): Buffer {
  if (scheme === 'aes-128-cbc') {
    const decipher = createDecipheriv(scheme, key, CBC_IV);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  }
  const decipher = createDecipheriv(scheme, key, body.subarray(0, NONCE_BYTES), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAuthTag(body.subarray(-TAG_BYTES));
  return Buffer.concat([decipher.update(body.subarray(NONCE_BYTES, -TAG_BYTES)), decipher.final()]);
}

function encrypt(plain: string, { scheme, key }: StateKey): Buffer {
  if (scheme === 'aes-128-cbc') {
    const cipher = createCipheriv(scheme, key, CBC_IV);
    return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  }
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(scheme, key, nonce);
  return Buffer.concat([nonce, cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);
}

/** Decrypt the state blob; `file` is the whole of `state.json`, kept so other keys survive a rewrite. */
export function openState(stateJson: string, key: StateKey): { file: JsonObject; state: JsonObject } {
  const file = parseObject(stateJson, 'state.json');
  const blob = Buffer.from(typeof file['state'] === 'string' ? file['state'] : '', 'base64');
  if (!blob.subarray(0, VERSION.length).equals(VERSION)) {
    throw new LauncherFormatError('state.json is not encrypted the way this version of MCO expects');
  }
  let plain: string;
  try {
    // `fatal`: damaged text must stop the sync, not be written back with replacement characters.
    plain = new TextDecoder('utf-8', { fatal: true }).decode(
      decrypt(blob.subarray(VERSION.length), key),
    );
  } catch {
    throw new LauncherFormatError('state.json could not be decrypted');
  }
  return { file, state: parseObject(plain, "the launcher's saved state") };
}

/** The new contents of `state.json`, laid out as the launcher writes it. */
export function sealState(file: JsonObject, state: JsonObject, key: StateKey): string {
  const blob = Buffer.concat([VERSION, encrypt(JSON.stringify(state), key)]);
  return JSON.stringify({ ...file, state: blob.toString('base64') }, null, '\t');
}

const UNPROTECT = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$k=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')
[Console]::Out.Write([Convert]::ToBase64String($k))`;

/**
 * Unwrap the key with Windows DPAPI, as the signed-in user. Node has no DPAPI
 * binding, so PowerShell does it; the key travels over pipes, never on a
 * command line another process could read.
 */
export function unwrapKey(wrapped: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', UNPROTECT],
      { windowsHide: true, timeout: 30_000 },
      (err, stdout) => {
        const key = Buffer.from(stdout.trim(), 'base64');
        if (err || key.length !== 32) {
          reject(new LauncherFormatError("Windows would not unlock the launcher's encryption key"));
        } else resolve(key);
      },
    );
    child.stdin?.on('error', () => {}); // reported through the callback
    child.stdin?.end(wrapped.toString('base64'));
  });
}
