import { Notification, type BrowserWindow } from 'electron';
import { IpcChannel } from '@shared/ipc';
import { createNotification, markRead } from '../db/repositories/notifications';
import { bundleToasts } from '../notifications/toastBundle';
import { openWindow } from './backgroundMode';
import { isNotificationKindEnabled } from './notificationPreferences';

/** How a caller reaches the main window, which may not exist in tray-only mode. */
export type GetWindow = () => BrowserWindow | null;

/** A notification a rule decided to raise, before it is known whether it is new. */
export interface PendingNotification {
  /** Groups the row by what raised it (`queue-drain`); not shown to the user. */
  kind: string;
  /**
   * Identifies the *occurrence*, not the notification: the dedupe-keyed insert
   * is what makes "notify once per distinct occurrence" hold across a repeated
   * sweep and across restarts. Include everything that makes this occurrence
   * distinct from the next one (`queue-drain:<characterId>:<finishDate>` — a
   * re-queued skill has a new finish date and so earns a new warning) and
   * nothing that changes while it is still the same occurrence.
   */
  dedupeKey: string;
  characterId: number | null;
  title: string;
  body: string;
  /**
   * Who or what this is about (a character name, an account label). Listed in
   * the OS toast when several notifications of this kind arrive in one sweep
   * and are shown as a single summary — see `notifications/toastBundle.ts`.
   */
  subject?: string;
  /** That summary toast's title, e.g. `n => \`${n} characters cleared jump fatigue\``. */
  bundleTitle?: (count: number) => string;
}

/**
 * The delivery half of the notification pipeline: the per-kind switch from
 * Settings (`notificationPreferences.ts`), dedupe-keyed insert, one
 * `notificationsChanged` ping, and OS toasts for the notifications that were
 * actually new — one per notification, or one summary per kind when several of
 * a kind arrive together. Returns how many were delivered.
 *
 * This is the half every notification kind shares. The other half — gather
 * candidates, apply a rule — is the kind's own, and the rule itself belongs in
 * `src/main/notifications/` as a pure function over plain data (see
 * `queueDrain.ts`) so it can be unit-tested without Electron or the DB. A new
 * kind is that rule plus the reads that feed it and the sentence it produces;
 * nothing below this line changes.
 */
export function deliverNotifications(
  pending: PendingNotification[],
  getWindow: GetWindow,
): number {
  // A kind switched off in Settings is dropped here, before the insert: no row,
  // so nothing in the bell either. Its occurrence stays unrecorded, which means
  // one that is still current when the kind is switched back on is raised then.
  const wanted = pending.filter((n) => isNotificationKindEnabled(n.kind));

  // A key already in the table means a previous sweep (or a previous run)
  // reported this occurrence: no row, no toast, no ping.
  const created = wanted.flatMap((n) => {
    const row = createNotification({
      kind: n.kind,
      dedupeKey: n.dedupeKey,
      characterId: n.characterId,
      title: n.title,
      body: n.body,
    });
    return row === null ? [] : [{ ...row, subject: n.subject, bundleTitle: n.bundleTitle }];
  });
  if (created.length === 0) return 0;

  // One ping for the batch, not one per notification: the bell reloads the whole
  // list on the event, so N sends would be N identical reloads.
  getWindow()?.webContents.send(IpcChannel.notificationsChanged);

  // The bell gets every row; the OS gets one toast per kind, so ten alts
  // clearing fatigue in the same sweep are one toast, not ten.
  if (Notification.isSupported()) {
    for (const { title, body, ids } of bundleToasts(created)) {
      const toast = new Notification({ title, body });
      toast.on('click', () => {
        for (const id of ids) markRead(id);
        getWindow()?.webContents.send(IpcChannel.notificationsChanged);
        // Not getWindow()?.show(): in tray-only mode there is no window to show,
        // and clicking the toast would do nothing. This creates one if needed.
        openWindow();
      });
      toast.show();
    }
  }

  return created.length;
}
