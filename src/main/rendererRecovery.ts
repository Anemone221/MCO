import { dialog, type BrowserWindow } from 'electron';
import { flushLogFile } from './log';
import { CrashLoopGuard, renderGoneDialog } from './rendererHealth';

/**
 * Keep a dead or hung renderer from being an empty window with no explanation.
 *
 * The main process (database, scheduler, tray) is unaffected when the renderer
 * dies, so recovery is just a reload — the user only needs to be told, and the
 * failure needs to be in the log they can export.
 *
 * Module-level so a crash loop is still noticed when the window is closed into
 * the tray and reopened in between.
 */
const crashes = new CrashLoopGuard();

/** If a kill we started never reports back, stop treating the next crash as ours. */
const KILL_EXPECTATION_MS = 10_000;

export function watchRendererHealth(win: BrowserWindow): void {
  const contents = win.webContents;
  /** Set while we kill a hung renderer ourselves, so its exit raises no crash dialog. */
  let killingForReload = false;
  /** The open "not responding" prompt, closed again if the window recovers. */
  let hangPrompt: AbortController | null = null;

  contents.on('render-process-gone', (_event, details) => {
    hangPrompt?.abort();
    hangPrompt = null;
    if (killingForReload) {
      // Ours: the hang prompt's Reload already restarted it in a new process.
      killingForReload = false;
      return;
    }
    const recent = details.reason === 'clean-exit' ? 0 : crashes.record(Date.now());
    const copy = renderGoneDialog(details.reason, details.exitCode, recent);
    if (!copy) return;
    console.error(
      `[renderer] process gone: ${details.reason} (exit code ${details.exitCode}, ` +
        `${recent} in the last few minutes)`,
    );
    // Written now: the user may well quit from the dialog below.
    flushLogFile();
    if (win.isDestroyed()) return;
    void dialog
      .showMessageBox(win, {
        type: 'error',
        title: 'MCO',
        buttons: ['Reload', 'Close window'],
        defaultId: copy.defaultId,
        cancelId: 1,
        noLink: true,
        message: copy.message,
        detail: copy.detail,
      })
      .then(({ response }) => {
        if (win.isDestroyed()) return;
        // Closing goes through the normal path: quit, or stay in the tray.
        if (response === 0) contents.reload();
        else win.close();
      });
  });

  win.on('unresponsive', () => {
    if (hangPrompt) return;
    console.warn('[renderer] the window is not responding');
    flushLogFile();
    const prompt = new AbortController();
    hangPrompt = prompt;
    void dialog
      .showMessageBox(win, {
        type: 'warning',
        title: 'MCO',
        buttons: ['Keep waiting', 'Reload'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal: prompt.signal,
        message: "MCO's window is not responding.",
        detail:
          'It may be busy with a large page. Keep waiting, or reload the window — your data ' +
          'and background sync are not affected.',
      })
      .then(({ response }) => {
        if (hangPrompt === prompt) hangPrompt = null;
        if (prompt.signal.aborted || response !== 1 || win.isDestroyed()) return;
        console.warn('[renderer] reloading the hung window in a new process');
        killingForReload = true;
        setTimeout(() => {
          killingForReload = false;
        }, KILL_EXPECTATION_MS).unref();
        // A hung renderer can't run a normal reload; kill it, and reload()
        // straight after starts the page in a fresh process.
        contents.forcefullyCrashRenderer();
        contents.reload();
      });
  });

  win.on('responsive', () => {
    if (!hangPrompt) return;
    console.log('[renderer] the window is responding again');
    hangPrompt.abort();
    hangPrompt = null;
  });

  contents.on('preload-error', (_event, preloadPath, error) => {
    console.error(`[renderer] preload script failed (${preloadPath}):`, error);
  });
}
