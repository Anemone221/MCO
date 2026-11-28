import { useSyncExternalStore } from 'react';
import { Clock } from './clock';

export { NOW_TICK_MS } from './clock';

const clock = new Clock();

// Chromium throttles timers in a hidden or minimised window; when it comes
// back (tray → window, alt-tab) the countdowns should be right at once, not
// up to a minute later.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') clock.tick();
  });
}

/**
 * The current time, re-rendering the caller every minute. Call it in any
 * component that shows a countdown or a "ready / on cooldown" state, so the
 * cell stays true without a reload. Use the returned value where a memo or a
 * comparison needs the time; `formatTimeUntil` reads the clock itself and
 * just needs the re-render.
 */
export function useNow(): number {
  return useSyncExternalStore(clock.subscribe, clock.get);
}
