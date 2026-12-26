import { describe, expect, it } from 'vitest';
import { bundleToasts, type ToastSource } from '../../src/main/notifications/toastBundle';

const fatigue = (id: number, name: string): ToastSource => ({
  id,
  kind: 'fatigue-clear',
  title: `${name}: jump fatigue cleared`,
  body: `${name} is clear of jump fatigue.`,
  subject: name,
  bundleTitle: (n) => `${n} characters cleared jump fatigue`,
});

describe('bundleToasts', () => {
  it('keeps a lone notification as its own toast', () => {
    expect(bundleToasts([fatigue(1, 'Alpha')])).toEqual([
      { title: 'Alpha: jump fatigue cleared', body: 'Alpha is clear of jump fatigue.', ids: [1] },
    ]);
  });

  it('collapses several of one kind into one summary toast', () => {
    const toasts = bundleToasts([fatigue(1, 'Alpha'), fatigue(2, 'Bravo'), fatigue(3, 'Charlie')]);
    expect(toasts).toEqual([
      {
        title: '3 characters cleared jump fatigue',
        body: 'Alpha, Bravo and Charlie.',
        ids: [1, 2, 3],
      },
    ]);
  });

  it('truncates a long list of names', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
    expect(bundleToasts(names.map((n, i) => fatigue(i + 1, n)))).toEqual([
      {
        title: '10 characters cleared jump fatigue',
        body: 'A, B, C, D, E and 5 more.',
        ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      },
    ]);
  });

  it('bundles per kind, not across kinds', () => {
    const clone: ToastSource = {
      id: 9,
      kind: 'clone-jump-ready',
      title: 'Zulu: clone jump ready',
      body: 'Zulu can clone-jump again.',
    };
    const toasts = bundleToasts([fatigue(1, 'Alpha'), clone, fatigue(2, 'Bravo')]);
    expect(toasts.map((t) => t.ids)).toEqual([[1, 2], [9]]);
  });

  it('falls back to a generic title and the notification titles', () => {
    const plain = (id: number): ToastSource => ({ id, kind: 'x', title: `T${id}`, body: '' });
    expect(bundleToasts([plain(1), plain(2)])).toEqual([
      { title: '2 new notifications', body: 'T1 and T2.', ids: [1, 2] },
    ]);
  });
});
