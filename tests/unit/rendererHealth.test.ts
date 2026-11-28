import { describe, expect, it } from 'vitest';
import {
  CRASH_LOOP_COUNT,
  CRASH_LOOP_WINDOW_MS,
  CrashLoopGuard,
  MAX_REPORT_FIELD,
  formatRendererErrorReport,
  renderGoneDialog,
} from '@main/rendererHealth';
import {
  MAX_REPORTS_PER_LOAD,
  ReportBudget,
  buildErrorReport,
  thrownMessage,
} from '@renderer/lib/errorReport';

describe('formatRendererErrorReport', () => {
  it('logs source, route, message, stack and component stack', () => {
    const line = formatRendererErrorReport({
      source: 'boundary',
      message: 'boom',
      stack: 'TypeError: boom\n    at Roster',
      componentStack: '\n    at Roster\n    at App',
      route: '/roster',
    });
    expect(line).toBe(
      '[renderer] boundary on /roster: boom\nTypeError: boom\n    at Roster\n' +
        'Component stack:\n    at Roster\n    at App',
    );
  });

  it('tolerates a malformed payload instead of throwing', () => {
    expect(formatRendererErrorReport(null)).toBe('[renderer] unknown on ?: (no message)');
    expect(formatRendererErrorReport({ source: 'evil', message: 42 })).toBe(
      '[renderer] unknown on ?: (no message)',
    );
  });

  it('truncates oversized fields', () => {
    const line = formatRendererErrorReport({
      source: 'window-error',
      message: 'x'.repeat(MAX_REPORT_FIELD + 500),
      route: '/',
    });
    expect(line.length).toBeLessThan(MAX_REPORT_FIELD + 100);
    expect(line).toContain('… [truncated]');
  });
});

describe('renderGoneDialog', () => {
  it('says nothing for a clean exit', () => {
    expect(renderGoneDialog('clean-exit', 0, 0)).toBeNull();
  });

  it('defaults to Reload for an occasional crash', () => {
    const copy = renderGoneDialog('crashed', 1, 1);
    expect(copy?.defaultId).toBe(0);
    expect(copy?.message).toContain('crashed');
    expect(copy?.detail).toContain('reason: crashed, exit code 1');
  });

  it('stops suggesting Reload during a crash loop', () => {
    const copy = renderGoneDialog('oom', 9, CRASH_LOOP_COUNT);
    expect(copy?.defaultId).toBe(1);
    expect(copy?.message).toContain('out of memory');
    expect(copy?.detail).toContain(`${CRASH_LOOP_COUNT} times`);
  });
});

describe('CrashLoopGuard', () => {
  it('counts only crashes inside the window', () => {
    const guard = new CrashLoopGuard();
    expect(guard.record(0)).toBe(1);
    expect(guard.record(1000)).toBe(2);
    expect(guard.record(CRASH_LOOP_WINDOW_MS + 500)).toBe(2); // the first has aged out
  });
});

describe('buildErrorReport', () => {
  it('keeps an Error’s message and stack', () => {
    const err = new TypeError('bad');
    const report = buildErrorReport('boundary', err, '/fits/3', '\n    at FitDetail');
    expect(report).toEqual({
      source: 'boundary',
      message: 'bad',
      stack: err.stack,
      componentStack: '\n    at FitDetail',
      route: '/fits/3',
    });
  });

  it('handles non-Error throws', () => {
    expect(buildErrorReport('unhandled-rejection', 'nope', '').message).toBe('nope');
    expect(buildErrorReport('unhandled-rejection', { code: 7 }, '').message).toBe('{"code":7}');
    expect(buildErrorReport('window-error', undefined, '').route).toBe('/');
    expect(thrownMessage(new Error(''))).toBe('Error');
  });
});

describe('ReportBudget', () => {
  it('allows a fixed number of reports and flags the last one', () => {
    const budget = new ReportBudget();
    const results = Array.from({ length: MAX_REPORTS_PER_LOAD + 2 }, () => budget.take());
    expect(results.filter((r) => r.allowed)).toHaveLength(MAX_REPORTS_PER_LOAD);
    expect(results[MAX_REPORTS_PER_LOAD - 1]).toEqual({ allowed: true, last: true });
    expect(results[MAX_REPORTS_PER_LOAD]).toEqual({ allowed: false, last: false });
  });
});
