import type { RendererErrorReport } from '@shared/ipc';
import { buildErrorReport, MAX_REPORTS_PER_LOAD, ReportBudget } from './errorReport';
import { mco } from './ipc';

const budget = new ReportBudget();

/** The route on screen — HashRouter keeps it in the hash. */
export function currentRoute(): string {
  return window.location.hash.replace(/^#/, '') || '/';
}

/**
 * Send a renderer failure to the main-process log. Never throws: reporting a
 * failure must not become a second one.
 */
export function reportRendererError(
  source: RendererErrorReport['source'],
  thrown: unknown,
  componentStack: string | null = null,
): void {
  const { allowed, last } = budget.take();
  if (!allowed) return;
  const report = buildErrorReport(source, thrown, currentRoute(), componentStack);
  if (last) {
    report.message += ` (report limit of ${MAX_REPORTS_PER_LOAD} reached; further errors in this window are not logged)`;
  }
  try {
    void mco.system.reportError(report).catch(() => undefined);
  } catch {
    // The bridge itself is broken; nothing left to report through.
  }
}

/**
 * Catch what no error boundary sees: errors thrown from event handlers, timers
 * and effects' async work, and rejected promises nobody awaited. Call once,
 * before the first render.
 */
export function installGlobalErrorReporting(): void {
  window.addEventListener('error', (event) => {
    reportRendererError('window-error', event.error ?? event.message);
  });
  window.addEventListener('unhandledrejection', (event) => {
    reportRendererError('unhandled-rejection', event.reason);
  });
}
