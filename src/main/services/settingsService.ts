import { app, dialog, shell, type BrowserWindow } from 'electron';
import { statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppInfo, CharacterSyncStatus, SyncStatusReport } from '@shared/types';
import { APP_VERSION, ESI_SCOPES, GITHUB_URL } from '../config';
import { getCapturedLog, getPersistedLog } from '../log';
import { formatEsiDiagnostics } from '../esi/esiLog';
import { missingScopes } from '../auth/scopeStatus';
import { grantedScopesByCharacter } from '../auth/token-store';
import { dbFilePath, getDb } from '../db';
import { appliedSchemaVersion } from '../db/migrations';
import { listAccounts } from '../db/repositories/accounts';
import { listCharacters } from '../db/repositories/characters';
import { listAuthSources } from '../db/repositories/bridge';
import { getCachedMany } from '../db/repositories/esiCache';
import { skillsCacheUrl } from '../esi/endpoints';
import { getSdeStatus } from '../db/repositories/sde';
import { countStructures } from '../db/repositories/structures';
import { getInvalidTokenIds } from '../db/repositories/tokens';
import { classifyCharacterSync } from '../sync/characterSyncState';
import { getSchedulerStatus } from './scheduler';

/** Sync health of everything the app keeps fresh, for the Settings page. */
export function buildSyncStatus(): SyncStatusReport {
  const accounts = new Map(listAccounts().map((a) => [a.id, a.label]));
  const invalidTokens = getInvalidTokenIds();
  const all = listCharacters();
  const scopes = grantedScopesByCharacter();
  const sources = listAuthSources();
  const skillsCache = getCachedMany(all.map((c) => skillsCacheUrl(c.id)));

  const characters: CharacterSyncStatus[] = all.map((character) => {
    const cached = skillsCache.get(skillsCacheUrl(character.id));
    return {
      characterId: character.id,
      characterName: character.name,
      accountLabel:
        character.accountId !== null ? (accounts.get(character.accountId) ?? null) : null,
      refreshedAt: character.refreshedAt,
      nextDueAt: cached?.expiresAt ?? null,
      state: classifyCharacterSync({
        refreshedAt: character.refreshedAt,
        cacheExpiresAt: cached?.expiresAt ?? null,
        tokenInvalid: invalidTokens.has(character.id),
      }),
      missingScopes: missingScopes(scopes.get(character.id) ?? [], ESI_SCOPES),
      authSource: sources.get(character.id) ?? 'sso',
    };
  });

  return {
    scheduler: getSchedulerStatus(),
    sde: getSdeStatus(),
    structures: countStructures(),
    characters,
    summary: {
      total: characters.length,
      ok: characters.filter((c) => c.state === 'ok').length,
      due: characters.filter((c) => c.state === 'due').length,
      neverSynced: characters.filter((c) => c.state === 'never-synced').length,
      loginExpired: characters.filter((c) => c.state === 'login-expired').length,
    },
  };
}

export function getAppInfo(): AppInfo {
  return {
    version: APP_VERSION,
    platform: `${process.platform} ${process.arch}`,
    electronVersion: process.versions.electron ?? 'unknown',
    dbPath: dbFilePath(),
    userDataPath: app.getPath('userData'),
    githubUrl: GITHUB_URL,
    // Read from the database rather than reported from LATEST_SCHEMA_VERSION:
    // the two always agree once the app has started (the open-time guard sees to
    // that), so the useful readout is the one that would disagree if it didn't.
    schemaVersion: appliedSchemaVersion(getDb()),
  };
}

/** Timestamp suitable for a filename, e.g. 20260716-1432. */
function fileStamp(): string {
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}`
  );
}

/**
 * Read one diagnostics field, degrading to a note rather than throwing.
 *
 * Only worth the wrapper because `buildDiagnosticsText` is also what the crash
 * handler writes: at that point the thing being read (the database, most
 * likely) may be exactly what just failed, and a header that throws would
 * replace the diagnostic with a second crash.
 */
function safely(read: () => string): string {
  try {
    return read();
  } catch (err) {
    return `unavailable (${err instanceof Error ? err.message : String(err)})`;
  }
}

function dbPathWithSize(): string {
  const path = dbFilePath();
  try {
    return `${path} (${statSync(path).size} bytes)`;
  } catch {
    return `${path} (not created yet)`; // fresh profile
  }
}

function sdeSummary(): string {
  const sde = getSdeStatus();
  return sde.installed ? `${sde.version} (imported ${sde.importedAt})` : 'not imported';
}

/** Environment header + ESI activity + the log (the file's, when there is one). */
export function buildDiagnosticsText(title: string): string {
  const header = [
    title,
    `Generated:  ${new Date().toISOString()}`,
    `Version:    MCO ${APP_VERSION}`,
    `Runtime:    Electron ${process.versions.electron}, Chrome ${process.versions.chrome}, Node ${process.versions.node}`,
    `Platform:   ${process.platform} ${process.arch}`,
    `User data:  ${safely(() => app.getPath('userData'))}`,
    `Database:   ${safely(dbPathWithSize)}`,
    `Schema:     ${safely(() => String(appliedSchemaVersion(getDb())))}`,
    `Characters: ${safely(() => String(listCharacters().length))}`,
    `SDE:        ${safely(sdeSummary)}`,
    '',
    '--- ESI activity (this run) ---',
    '',
    safely(formatEsiDiagnostics),
    '',
  ].join('\n');

  // The file reaches back past the last restart; the in-memory buffer is the
  // fallback for a profile folder that could not be written to.
  const persisted = getPersistedLog();
  const log =
    persisted !== null
      ? '--- log (oldest first; earlier sessions, then this one) ---\n\n' + persisted
      : '--- session log (oldest first; only the current run is captured) ---\n\n' +
        getCapturedLog() +
        '\n';

  return header + log;
}

/**
 * Save a diagnostics file (environment header + the log, reaching back past
 * the last restart) to a user-chosen location. Resolves to the path, or null when cancelled.
 */
export async function exportLogs(window: BrowserWindow | null): Promise<string | null> {
  const target = await pickSavePath(window, {
    title: 'Export MCO logs',
    defaultName: `mco-logs-${fileStamp()}.txt`,
    filters: [{ name: 'Log files', extensions: ['txt', 'log'] }],
  });
  if (!target) return null;

  await writeFile(target, buildDiagnosticsText('MCO diagnostics export'), 'utf8');
  return target;
}

/**
 * Save a consistent snapshot of the SQLite database (better-sqlite3 online
 * backup, safe under WAL) to a user-chosen location. Resolves to the path, or
 * null when cancelled. Restore = quit MCO, put the file back as mco.sqlite.
 */
export async function exportBackup(window: BrowserWindow | null): Promise<string | null> {
  const target = await pickSavePath(window, {
    title: 'Back up MCO database',
    defaultName: `mco-backup-${fileStamp()}.sqlite`,
    filters: [{ name: 'SQLite database', extensions: ['sqlite'] }],
  });
  if (!target) return null;

  await getDb().backup(target);
  console.log(`[settings] database backed up to ${target}`);
  return target;
}

/** Open the profile's data folder (mco.sqlite lives there) in the OS file manager. */
export async function openDataFolder(): Promise<void> {
  await shell.openPath(app.getPath('userData'));
}

async function pickSavePath(
  window: BrowserWindow | null,
  options: { title: string; defaultName: string; filters: Electron.FileFilter[] },
): Promise<string | null> {
  const dialogOptions = {
    title: options.title,
    defaultPath: join(app.getPath('downloads'), options.defaultName),
    filters: options.filters,
  };
  const result = window
    ? await dialog.showSaveDialog(window, dialogOptions)
    : await dialog.showSaveDialog(dialogOptions);
  return result.canceled || !result.filePath ? null : result.filePath;
}
