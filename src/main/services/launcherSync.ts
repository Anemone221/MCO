import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import type { LauncherSyncStatus } from '@shared/types';
import { dbMode } from '../db';
import { getFlag, getSetting, setFlag, setSetting } from '../db/repositories/appSettings';
import { listTags } from '../db/repositories/tags';
import { UserFacingError } from '../errors';
import {
  LauncherFormatError,
  applyTagsToLaunchGroups,
  type TagForLauncher,
} from '../launcher/launchGroups';
import { hostFor, type LauncherHost } from '../launcher/host';
import { openState, sealState } from '../launcher/stateCrypto';

/**
 * Keeps the EVE launcher's launch groups in step with MCO's tags. Opt-in twice:
 * the sync as a whole (Settings) and each tag (Tags page).
 *
 * The launcher holds its state in memory and rewrites `state.json` as it runs,
 * so MCO only writes while the launcher is closed; tag changes made meanwhile
 * wait. A cheap poll (one query, one stat, no decryption) compares what was
 * last written with the tags and the file as they are now, which is why nothing
 * in the tag code has to know about this: rule-driven tags, renames, deletions
 * and characters newly added to the launcher are all just a difference.
 *
 * The file also holds the launcher's logins. See `launcher/stateCrypto.ts` for
 * the rules on handling it.
 */

const POLL_MS = 10_000;
const ENABLED_KEY = 'launcher.syncTags';
const LAST_SYNC_KEY = 'launcher.lastSync';
const BACKUPS_KEPT = 3;
const BACKUP_NAME = /^state\.json\.mco-\d+\.bak$/;

const platformHost = hostFor(process.platform);
let host = platformHost;

export function setLauncherHost(next: LauncherHost | null): void {
  host = next ?? platformHost;
  failure = null;
}

const launcherDir = (): string => host.dir(app.getPath('appData'));

interface LastSync {
  at: string;
  tags: string;
  file: string;
  groups: number;
  members: number;
  sameAccount: number;
}

/** The last failed attempt, so the poll does not repeat it until something changes. */
let failure: { tags: string; file: string; message: string } | null = null;
let inFlight: Promise<void> | null = null;
let timer: NodeJS.Timeout | null = null;

function readLastSync(): LastSync | null {
  const raw = getSetting(LAST_SYNC_KEY);
  return raw === null ? null : (JSON.parse(raw) as LastSync);
}

/** The tags picked for syncing. Unpicking one drops it here, so its group is removed. */
function currentTags(): TagForLauncher[] {
  return listTags()
    .filter((tag) => tag.launcherSync)
    .map(({ id, name, characterIds }) => ({
      id,
      name,
      characterIds: [...characterIds].sort((a, b) => a - b),
    }));
}

function hashTags(tags: TagForLauncher[]): string {
  return createHash('sha256').update(JSON.stringify(tags)).digest('hex');
}

function fileStamp(path: string): string {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat ? `${stat.mtimeMs}:${stat.size}` : 'missing';
}

const statePath = (): string => join(launcherDir(), 'state.json');

function backUp(path: string): void {
  const dir = launcherDir();
  copyFileSync(path, `${path}.mco-${Date.now()}.bak`);
  const old = readdirSync(dir)
    .filter((name) => BACKUP_NAME.test(name))
    .sort()
    .slice(0, -BACKUPS_KEPT);
  for (const name of old) rmSync(join(dir, name), { force: true });
}

/** One attempt. Resolves without writing when the launcher is open. */
async function sync(): Promise<void> {
  const dir = launcherDir();
  const path = statePath();
  if (!existsSync(path)) throw new LauncherFormatError('its state.json was not found');
  if (await host.isRunning(dir)) return;

  const tags = currentTags();
  const original = readFileSync(path, 'utf8');
  const stamp = fileStamp(path);
  const key = await host.unlock(dir);
  try {
    const { file, state } = openState(original, key);
    const result = applyTagsToLaunchGroups(state, tags);
    if (result.changed) {
      const next = sealState(file, state, key);
      openState(next, key); // never replace the launcher's logins with something unreadable
      const temp = `${path}.mco-tmp`;
      try {
        writeFileSync(temp, next, { encoding: 'utf8', mode: statSync(path).mode });
        // The launcher may have started since the first check; if so, leave it be.
        if ((await host.isRunning(dir)) || fileStamp(path) !== stamp) return;
        backUp(path);
        renameSync(temp, path);
      } finally {
        rmSync(temp, { force: true });
      }
    }
    const last: LastSync = {
      at: new Date().toISOString(),
      tags: hashTags(tags),
      file: fileStamp(path),
      groups: result.groups,
      members: result.members,
      sameAccount: result.sameAccount,
    };
    setSetting(LAST_SYNC_KEY, JSON.stringify(last));
    failure = null;
    if (result.changed) {
      console.log(`[launcher] synced ${result.groups} launch group(s) from tags`);
    }
  } finally {
    key.key.fill(0);
  }
}

function runSync(): Promise<void> {
  inFlight ??= sync()
    .catch((err: unknown) => {
      // Only our own errors are known to carry nothing from the launcher's file.
      const known = err instanceof LauncherFormatError;
      const code = (err as NodeJS.ErrnoException | null)?.code;
      const reason = known ? err.message : `the file could not be updated${code ? ` (${code})` : ''}`;
      const message = `Could not sync with the EVE launcher: ${reason}. Its groups were not changed.`;
      failure = { tags: hashTags(currentTags()), file: fileStamp(statePath()), message };
      console.error(`[launcher] ${message}`);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** The poll: sync if the tags or the launcher's file differ from the last sync. */
export async function syncLauncherIfNeeded(): Promise<void> {
  if (!host.supported || !getFlag(ENABLED_KEY)) return;
  const path = statePath();
  if (!existsSync(path) || host.isLocked(launcherDir())) return;
  const tags = hashTags(currentTags());
  const file = fileStamp(path);
  // Every launcher run changes its file. Where unlocking can raise a password dialog, that alone
  // is no reason to sync: only tag changes are, and "Sync now".
  const isCurrent = (seen: { tags: string; file: string } | null): boolean =>
    seen?.tags === tags && (host.promptsToUnlock || seen.file === file);
  if (isCurrent(failure) || isCurrent(readLastSync())) return;
  await runSync();
}

export async function launcherSyncStatus(): Promise<LauncherSyncStatus> {
  const installed = host.supported && existsSync(statePath());
  const enabled = getFlag(ENABLED_KEY);
  const last = readLastSync();
  const tags = currentTags();
  const status: LauncherSyncStatus = {
    supported: host.supported,
    promptsToUnlock: host.promptsToUnlock,
    installed,
    enabled,
    automatic: dbMode() === 'prod',
    selectedTags: tags.length,
    state: 'off',
    error: null,
    lastSync: last && {
      at: last.at,
      groups: last.groups,
      members: last.members,
      sameAccount: last.sameAccount,
    },
  };
  if (!installed || !enabled) return status;
  if (failure) return { ...status, state: 'error', error: failure.message };
  if (last?.tags === hashTags(tags)) return { ...status, state: 'synced' };
  const running = await host.isRunning(launcherDir());
  return { ...status, state: running ? 'waiting-for-launcher' : 'pending' };
}

/** Turning this off leaves the launch groups as they are. */
export async function setLauncherSyncEnabled(enabled: boolean): Promise<LauncherSyncStatus> {
  if (enabled && !host.supported) {
    throw new UserFacingError('Launcher sync is only available on Windows and macOS.');
  }
  setFlag(ENABLED_KEY, enabled);
  failure = null;
  if (enabled) await runSync();
  return launcherSyncStatus();
}

/** Sync now, whatever the poll thinks. */
export async function syncLauncherNow(): Promise<LauncherSyncStatus> {
  if (!getFlag(ENABLED_KEY)) throw new UserFacingError('Turn on launcher sync first.');
  if (await host.isRunning(launcherDir())) {
    throw new UserFacingError('Quit the EVE launcher first. Closing its window is not enough.');
  }
  await runSync();
  return launcherSyncStatus();
}

/**
 * Start polling. Not on the dev database: a stale copy of the profile would
 * keep rewriting the real launcher's groups; "Sync now" still works there.
 */
export function startLauncherSync(): void {
  if (timer || !host.supported || dbMode() !== 'prod') return;
  timer = setInterval(() => {
    syncLauncherIfNeeded().catch((err: unknown) => {
      console.error('[launcher] sync check failed:', err);
    });
  }, POLL_MS);
  timer.unref?.();
}

export function stopLauncherSync(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
