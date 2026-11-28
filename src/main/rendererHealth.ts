/**
 * Renderer-failure policy. Pure, so unit tests need no Electron:
 * `rendererRecovery.ts` wires these to the window's events and dialogs.
 */
import type { RendererErrorReport } from '@shared/ipc';

/**
 * Cap per text field of a renderer report. The renderer is our own code, but a
 * runaway error loop (or a stack through a huge minified line) must not be able
 * to flood the log file, which is capped at a few MB in total.
 */
export const MAX_REPORT_FIELD = 4000;

const SOURCES: readonly RendererErrorReport['source'][] = [
  'boundary',
  'window-error',
  'unhandled-rejection',
];

function text(value: unknown, max = MAX_REPORT_FIELD): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  return value.length > max ? `${value.slice(0, max)}… [truncated]` : value;
}

/**
 * One log entry for a renderer report. Takes `unknown` because it arrives over
 * IPC, where the McoApi types are a convention, not a guarantee.
 */
export function formatRendererErrorReport(report: unknown): string {
  const r = (typeof report === 'object' && report !== null ? report : {}) as Record<
    string,
    unknown
  >;
  const source = SOURCES.includes(r['source'] as RendererErrorReport['source'])
    ? (r['source'] as string)
    : 'unknown';
  const route = text(r['route'], 200) ?? '?';
  const message = text(r['message']) ?? '(no message)';
  const lines = [`[renderer] ${source} on ${route}: ${message}`];
  const stack = text(r['stack']);
  // A stack's first line repeats the message; keep it anyway, it is the
  // part that says which Error subclass it was.
  if (stack) lines.push(stack);
  const componentStack = text(r['componentStack']);
  if (componentStack) lines.push(`Component stack:${componentStack}`);
  return lines.join('\n');
}

export type RenderGoneReason =
  | 'clean-exit'
  | 'abnormal-exit'
  | 'killed'
  | 'crashed'
  | 'oom'
  | 'launch-failed'
  | 'integrity-failure'
  | 'memory-eviction';

/** Plain-language reason for the crash dialog. */
function describeReason(reason: RenderGoneReason): string {
  switch (reason) {
    case 'oom':
      return 'it ran out of memory';
    case 'killed':
      return 'its process was ended';
    case 'launch-failed':
      return 'its process could not start';
    case 'integrity-failure':
      return 'a code-integrity check failed';
    case 'memory-eviction':
      return 'the system reclaimed its memory';
    default:
      return 'its process crashed';
  }
}

/** Crashes within this window count toward a crash loop. */
export const CRASH_LOOP_WINDOW_MS = 2 * 60_000;
/** This many crashes inside the window is a loop: stop suggesting Reload first. */
export const CRASH_LOOP_COUNT = 3;

/**
 * Remembers recent renderer crashes so a page that crashes the renderer on
 * every load doesn't trap the user in "Reload → crash → Reload".
 */
export class CrashLoopGuard {
  private times: number[] = [];

  /** Record a crash at `now`; returns how many fall inside the window, this one included. */
  record(now: number): number {
    this.times = this.times.filter((t) => now - t < CRASH_LOOP_WINDOW_MS);
    this.times.push(now);
    return this.times.length;
  }
}

export interface RenderGoneDialog {
  message: string;
  detail: string;
  /** Index into ['Reload', 'Close window'] to focus by default. */
  defaultId: 0 | 1;
}

/**
 * What to tell the user when the renderer process is gone, or null when there
 * is nothing to tell (a clean exit is the window closing normally).
 */
export function renderGoneDialog(
  reason: RenderGoneReason,
  exitCode: number,
  recentCrashes: number,
): RenderGoneDialog | null {
  if (reason === 'clean-exit') return null;
  const looping = recentCrashes >= CRASH_LOOP_COUNT;
  return {
    message: `MCO's window stopped working: ${describeReason(reason)}.`,
    detail: [
      'Your data is safe — the database and background sync live in the main process, ' +
        'which is still running.',
      looping
        ? `This has happened ${recentCrashes} times in the last few minutes, so reloading ` +
          'may not help. Settings → Export logs has the details for a bug report.'
        : 'Reload to bring the window back. The failure is in the log (Settings → Export logs).',
      `(reason: ${reason}, exit code ${exitCode})`,
    ].join('\n\n'),
    defaultId: looping ? 1 : 0,
  };
}
