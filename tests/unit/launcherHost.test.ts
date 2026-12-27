import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hostFor, macLauncherListed, macLocked } from '@main/launcher/host';
import { macStateKey, openState, sealState } from '@main/launcher/stateCrypto';

describe('macOS state encryption', () => {
  // Made with the openssl command line, not with the code under test.
  const VECTOR = 'djEwHgpgVzzbDL3fHzoxnvlkHPGia5ot/BnJZbyE9SkwICU=';

  it('reads and writes the safeStorage format', () => {
    const key = macStateKey('keychain-password');
    const { file, state } = openState(JSON.stringify({ version: 1, state: VECTOR }), key);
    expect(state).toEqual({ hello: 'capsuleer é' });
    expect(JSON.parse(sealState(file, state, key))).toEqual({ version: 1, state: VECTOR });
  });

  it('refuses a wrong password and a damaged file', () => {
    const key = macStateKey('keychain-password');
    const file = JSON.stringify({ state: VECTOR });
    expect(() => openState(file, macStateKey('other'))).toThrow();
    const sealed = JSON.parse(sealState({}, { text: 'x'.repeat(4096) }, key)) as { state: string };
    const blob = Buffer.from(sealed.state, 'base64');
    randomBytes(512).copy(blob, 1027);
    expect(() => openState(JSON.stringify({ state: blob.toString('base64') }), key)).toThrow(
      'could not be decrypted',
    );
  });
});

describe('macOS running check', () => {
  it('finds the launcher among process paths, not its helpers or MCO', () => {
    const app = '/Applications/EVE Online.app/Contents';
    expect(macLauncherListed(`/sbin/launchd\n${app}/MacOS/EVE Online\n`)).toBe(true);
    expect(macLauncherListed(`${app}/MacOS/eve-online\n`)).toBe(true);
    expect(macLauncherListed('/sbin/launchd\n/Applications/MCO.app/Contents/MacOS/MCO\n')).toBe(false);
    expect(macLauncherListed(`${app}/Frameworks/EVE Online Helper.app/Contents/MacOS/EVE Online Helper\n`)).toBe(false);
  });

  // Creating a symlink needs extra rights on Windows.
  describe.skipIf(process.platform === 'win32')('SingletonLock', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'mco-launcher-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('counts only while its process lives', () => {
      expect(macLocked(dir)).toBe(false);
      symlinkSync('my-mac.local-4242', join(dir, 'SingletonLock'));
      expect(macLocked(dir, (pid) => pid === 4242)).toBe(true);
      expect(macLocked(dir, () => false)).toBe(false);
    });

    it('treats a lock it cannot understand as held', () => {
      symlinkSync('something-else', join(dir, 'SingletonLock'));
      expect(macLocked(dir, () => false)).toBe(true);
    });
  });
});

it('supports Windows and macOS only', () => {
  expect(hostFor('win32').supported).toBe(true);
  expect(hostFor('darwin').supported).toBe(true);
  expect(hostFor('linux').supported).toBe(false);
});
