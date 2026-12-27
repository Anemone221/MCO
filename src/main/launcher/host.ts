import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { LauncherFormatError } from './launchGroups';
import { macStateKey, unwrapKey, wrappedKeyFrom, type StateKey } from './stateCrypto';

/** The parts of the launcher sync that differ by operating system, replaceable in tests. */
export interface LauncherHost {
  supported: boolean;
  /** Unlocking may put a system password dialog on screen, so it must not happen casually. */
  promptsToUnlock: boolean;
  /** The launcher's data folder, given the per-user app data folder. */
  dir: (appData: string) => string;
  /** Free check for a running launcher, made on every poll. May miss one; `isRunning` is the authority. */
  isLocked: (dir: string) => boolean;
  isRunning: (dir: string) => Promise<boolean>;
  unlock: (dir: string) => Promise<StateKey>;
}

const launcherData = (appData: string): string => join(appData, 'EVE Online');

/**
 * Chromium holds `lockfile` open with delete-on-close for as long as the
 * launcher lives (its tray icon included).
 */
function windowsLocked(dir: string): boolean {
  return existsSync(join(dir, 'lockfile'));
}

const windowsHost: LauncherHost = {
  supported: true,
  promptsToUnlock: false,
  dir: launcherData,
  isLocked: windowsLocked,
  isRunning: async (dir) =>
    windowsLocked(dir) ||
    new Promise((resolve) => {
      execFile(
        'tasklist.exe',
        ['/FI', 'IMAGENAME eq eve-online.exe', '/FO', 'CSV', '/NH'],
        { windowsHide: true, timeout: 15_000 },
        // An unreadable process list counts as running.
        (err, stdout) => resolve(err !== null || stdout.toLowerCase().includes('eve-online.exe')),
      );
    }),
  unlock: async (dir) => ({
    scheme: 'aes-256-gcm',
    key: await unwrapKey(wrappedKeyFrom(readFileSync(join(dir, 'Local State'), 'utf8'))),
  }),
};

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only asks
    return true;
  } catch {
    return false; // gone, or another user's process and so not this user's launcher
  }
}

/**
 * On macOS Chromium's lock is a symlink to "<hostname>-<pid>", a target that
 * never exists as a file (so `existsSync` always says no). It outlives a crash,
 * so it only counts while its process does.
 */
export function macLocked(dir: string, alive: (pid: number) => boolean = isAlive): boolean {
  let target: string;
  try {
    target = readlinkSync(join(dir, 'SingletonLock'));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  const pid = Number(/-(\d+)$/.exec(target)?.[1] ?? 0);
  return pid <= 0 || alive(pid);
}

/** Whether `ps -axo comm=` output (one executable path per line) lists the launcher. */
export function macLauncherListed(ps: string): boolean {
  return ps.split('\n').some((line) => /(^|\/)eve[ -]online$/i.test(line.trim()));
}

/** What `security` exits with when the Keychain has no such item. */
const KEYCHAIN_ITEM_NOT_FOUND = 44;

/**
 * The password Electron's `safeStorage` keeps for the launcher. macOS asks the
 * user before handing it over, hence the generous timeout.
 */
function readKeychainPassword(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-s', 'EVE Online Safe Storage', '-w'],
      { timeout: 120_000 },
      (err, stdout) => {
        const password = stdout.replace(/\n$/, '');
        if (!err && password !== '') resolve(password);
        else if (err?.code === KEYCHAIN_ITEM_NOT_FOUND) {
          reject(new LauncherFormatError("the launcher's encryption key was not found in the Keychain"));
        } else {
          reject(new LauncherFormatError("macOS did not allow access to the launcher's Keychain item"));
        }
      },
    );
  });
}

const macHost: LauncherHost = {
  supported: true,
  promptsToUnlock: true,
  dir: launcherData,
  isLocked: (dir) => macLocked(dir),
  isRunning: async (dir) =>
    macLocked(dir) ||
    new Promise((resolve) => {
      execFile('/bin/ps', ['-axo', 'comm='], { timeout: 15_000, maxBuffer: 8 << 20 }, (err, stdout) =>
        resolve(err !== null || macLauncherListed(stdout)),
      );
    }),
  unlock: async () => macStateKey(await readKeychainPassword()),
};

const unsupportedHost: LauncherHost = {
  supported: false,
  promptsToUnlock: false,
  dir: launcherData,
  isLocked: () => false,
  isRunning: async () => false,
  unlock: async () => {
    throw new LauncherFormatError('this operating system is not supported');
  },
};

export function hostFor(platform: NodeJS.Platform): LauncherHost {
  if (platform === 'win32') return windowsHost;
  return platform === 'darwin' ? macHost : unsupportedHost;
}
