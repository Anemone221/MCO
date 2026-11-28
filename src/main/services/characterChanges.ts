import {
  IpcChannel,
  mergeCharacterChanges,
  type CharacterChangeDomain,
  type CharactersChangedEvent,
} from '@shared/ipc';
import type { GetWindow } from './notificationDelivery';

/**
 * How long a change waits for company before it is sent. Live tracking's two
 * loops land on the same tick every couple of minutes, and a sign-in's first
 * sync can finish beside a sweep; each page reload costs several IPC calls
 * (the Roster's includes plan analysis), so one merged event beats two.
 * Short enough that nobody perceives it.
 */
export const CHANGE_BATCH_MS = 750;

/**
 * Merges change notices arriving within {@link CHANGE_BATCH_MS} of the first
 * into one event. Transport-agnostic (takes a `send`), so tests need no window.
 */
export class ChangeBatcher {
  private pending: CharactersChangedEvent | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly send: (event: CharactersChangedEvent) => void,
    private readonly delayMs = CHANGE_BATCH_MS,
  ) {}

  /** Queue a change; `characterIds` null means "unknown / everyone". */
  notify(domain: CharacterChangeDomain, characterIds: readonly number[] | null): void {
    const next: CharactersChangedEvent = {
      domains: [domain],
      characterIds: characterIds === null ? null : [...characterIds],
    };
    this.pending = this.pending ? mergeCharacterChanges(this.pending, next) : next;
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), this.delayMs);
      this.timer.unref?.();
    }
  }

  /** Send whatever is pending now. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const event = this.pending;
    this.pending = null;
    if (event) this.send(event);
  }
}

let batcher: ChangeBatcher | null = null;

/** Wire change notices to the main window. Called once from IPC registration. */
export function initCharacterChanges(getWindow: GetWindow): void {
  batcher = new ChangeBatcher((event) => {
    getWindow()?.webContents.send(IpcChannel.charactersChanged, event);
  });
}

/**
 * Tell the window that stored character data changed in the background. The
 * one way to raise `characters:changed`: never `webContents.send` it directly,
 * or the event would skip batching and carry no payload. A no-op before
 * {@link initCharacterChanges} (tests, a tray-only start before IPC).
 */
export function notifyCharactersChanged(
  domain: CharacterChangeDomain,
  characterIds: readonly number[] | null,
): void {
  batcher?.notify(domain, characterIds);
}
