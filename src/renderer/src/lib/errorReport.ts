import type { RendererErrorReport } from '@shared/ipc';

/** The message of anything thrown — an Error, a string, or something stranger. */
export function thrownMessage(thrown: unknown): string {
  if (thrown instanceof Error) return thrown.message || thrown.name;
  if (typeof thrown === 'string') return thrown;
  try {
    return JSON.stringify(thrown) ?? String(thrown);
  } catch {
    return String(thrown);
  }
}

/** Build the report the main process logs (see RendererErrorReport). Pure. */
export function buildErrorReport(
  source: RendererErrorReport['source'],
  thrown: unknown,
  route: string,
  componentStack: string | null = null,
): RendererErrorReport {
  return {
    source,
    message: thrownMessage(thrown),
    stack: thrown instanceof Error ? (thrown.stack ?? null) : null,
    componentStack: componentStack || null,
    route: route || '/',
  };
}

/**
 * How many reports one window load sends at most. An error thrown on every
 * frame or every poll would otherwise flood the log; the first few say all
 * there is to say.
 */
export const MAX_REPORTS_PER_LOAD = 25;

/**
 * Counts reports and says whether another may go out. A class rather than a
 * module counter so tests get a fresh one.
 */
export class ReportBudget {
  private sent = 0;

  /** True when this report may be sent; the one that hits the cap returns true and notes it. */
  take(): { allowed: boolean; last: boolean } {
    if (this.sent >= MAX_REPORTS_PER_LOAD) return { allowed: false, last: false };
    this.sent++;
    return { allowed: true, last: this.sent === MAX_REPORTS_PER_LOAD };
  }
}
