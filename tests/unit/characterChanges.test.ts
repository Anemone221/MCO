import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changeConcerns,
  mergeCharacterChanges,
  type CharactersChangedEvent,
} from '@shared/ipc';
import { CHANGE_BATCH_MS, ChangeBatcher } from '@main/services/characterChanges';
import { wantsReload } from '@renderer/lib/changeFilter';
import { Clock, NOW_TICK_MS } from '@renderer/lib/clock';

const ev = (
  domains: CharactersChangedEvent['domains'],
  characterIds: number[] | null,
): CharactersChangedEvent => ({ domains, characterIds });

describe('mergeCharacterChanges', () => {
  it('unions domains and characters', () => {
    expect(mergeCharacterChanges(ev(['location'], [1, 2]), ev(['presence', 'location'], [2, 3]))).toEqual(
      ev(['location', 'presence'], [1, 2, 3]),
    );
  });

  it('treats an unknown character set as everyone', () => {
    expect(mergeCharacterChanges(ev(['sync'], [1]), ev(['sync'], null)).characterIds).toBeNull();
    expect(mergeCharacterChanges(ev(['sync'], null), ev(['location'], [4])).characterIds).toBeNull();
  });
});

describe('changeConcerns', () => {
  it('matches on domain', () => {
    expect(changeConcerns(ev(['location'], [1]), ['sync'])).toBe(false);
    expect(changeConcerns(ev(['location'], [1]), ['sync', 'location'])).toBe(true);
  });

  it('narrows to one character when asked', () => {
    expect(changeConcerns(ev(['sync'], [1, 2]), ['sync'], 2)).toBe(true);
    expect(changeConcerns(ev(['sync'], [1, 2]), ['sync'], 3)).toBe(false);
    // Unknown set: could be anyone, so it concerns everyone.
    expect(changeConcerns(ev(['sync'], null), ['sync'], 3)).toBe(true);
  });
});

describe('wantsReload', () => {
  it('accepts booleans, domain lists and predicates', () => {
    const e = ev(['presence'], [7]);
    expect(wantsReload(true, e)).toBe(true);
    expect(wantsReload(false, e)).toBe(false);
    expect(wantsReload(['sync'], e)).toBe(false);
    expect(wantsReload(['sync', 'presence'], e)).toBe(true);
    expect(wantsReload((x) => x.characterIds?.includes(7) ?? false, e)).toBe(true);
  });
});

describe('ChangeBatcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('merges a burst into one event', () => {
    const send = vi.fn();
    const batcher = new ChangeBatcher(send);
    batcher.notify('presence', [1]);
    batcher.notify('location', [2]);
    vi.advanceTimersByTime(CHANGE_BATCH_MS - 1);
    batcher.notify('implants', [2]);
    expect(send).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(ev(['presence', 'location', 'implants'], [1, 2]));
  });

  it('starts a fresh batch after sending', () => {
    const send = vi.fn();
    const batcher = new ChangeBatcher(send);
    batcher.notify('sync', [1]);
    vi.advanceTimersByTime(CHANGE_BATCH_MS);
    batcher.notify('sync', [2]);
    vi.advanceTimersByTime(CHANGE_BATCH_MS);
    expect(send.mock.calls).toEqual([[ev(['sync'], [1])], [ev(['sync'], [2])]]);
  });

  it('sends nothing when nothing is pending', () => {
    const send = vi.fn();
    new ChangeBatcher(send).flush();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('Clock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('ticks subscribers on the interval, and stops when the last one leaves', () => {
    let t = 1000;
    const clock = new Clock(() => t);
    const listener = vi.fn();
    const unsubscribe = clock.subscribe(listener);

    t = 2000;
    vi.advanceTimersByTime(NOW_TICK_MS);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(clock.get()).toBe(2000);

    unsubscribe();
    t = 3000;
    vi.advanceTimersByTime(NOW_TICK_MS * 3);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('re-reads the time when the first subscriber arrives', () => {
    let t = 1000;
    const clock = new Clock(() => t);
    t = 50_000;
    clock.subscribe(() => undefined);
    expect(clock.get()).toBe(50_000);
  });
});
