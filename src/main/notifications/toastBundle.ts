/**
 * Turns one sweep's new notifications into the OS toasts to show for them.
 *
 * The bell keeps one row per notification, but the OS gets one toast per
 * *kind* per sweep: ten alts that jumped together clear fatigue together, and
 * ten Windows toasts for that is noise. A kind with a single new notification
 * keeps its own sentence; a kind with several collapses into one summary.
 */

/** One notification that was actually new this sweep. */
export interface ToastSource {
  id: number;
  kind: string;
  title: string;
  body: string;
  /** Who or what it is about, for the summary's list of names. */
  subject?: string;
  /** The summary's title when several of this kind arrive together. */
  bundleTitle?: (count: number) => string;
}

export interface Toast {
  title: string;
  body: string;
  /** Every notification the toast stands for; clicking it marks them all read. */
  ids: number[];
}

/** How many names a summary body lists before "and N more". */
export const BUNDLE_NAME_LIMIT = 5;

function listNames(names: string[]): string {
  if (names.length <= BUNDLE_NAME_LIMIT) {
    const last = names.at(-1) ?? '';
    return names.length === 1 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
  }
  const rest = names.length - BUNDLE_NAME_LIMIT;
  return `${names.slice(0, BUNDLE_NAME_LIMIT).join(', ')} and ${rest} more`;
}

export function bundleToasts(sources: ToastSource[]): Toast[] {
  // Map keeps insertion order, so toasts appear in the order kinds were raised.
  const byKind = new Map<string, ToastSource[]>();
  for (const source of sources) {
    const group = byKind.get(source.kind);
    if (group) group.push(source);
    else byKind.set(source.kind, [source]);
  }

  return [...byKind.values()].map(([first, ...rest]) => {
    // A group is created with its first member, so it is never empty.
    const head = first!;
    if (rest.length === 0) return { title: head.title, body: head.body, ids: [head.id] };
    const group = [head, ...rest];
    const title = head.bundleTitle?.(group.length) ?? `${group.length} new notifications`;
    // Without a subject the title is the best short name a notification has.
    const names = group.map((n) => n.subject ?? n.title);
    return { title, body: `${listNames(names)}.`, ids: group.map((n) => n.id) };
  });
}
