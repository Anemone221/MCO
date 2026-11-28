/**
 * How often countdowns re-render. They are shown to the minute ("in 3h 12m"),
 * so a minute is the most a cell can lag.
 */
export const NOW_TICK_MS = 60_000;

/**
 * One clock for every countdown in the window. Each subscriber gets the same
 * timestamp, so a table's cells all move on the same tick; the interval only
 * runs while something is subscribed.
 */
export class Clock {
  private now: number;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly read: () => number = Date.now,
    private readonly tickMs = NOW_TICK_MS,
  ) {
    this.now = read();
  }

  get = (): number => this.now;

  /** Re-read the time and notify subscribers (the interval, or the window reappearing). */
  tick = (): void => {
    this.now = this.read();
    for (const listener of this.listeners) listener();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      // A subscriber arriving after an idle spell must not render a stale time.
      this.now = this.read();
      this.timer = setInterval(this.tick, this.tickMs);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.timer !== null) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  };
}
