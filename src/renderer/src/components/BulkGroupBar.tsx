import { useEffect, useMemo, useRef, useState } from 'react';
import type { CharacterGroup } from '@shared/types';
import { errorMessage, mco } from '../lib/ipc';
import { sectionTagCoverage } from '../lib/tags';

/**
 * Bulk group membership for a set of characters — the group counterpart of
 * BulkTagBar (same panel, same styles). Clicking an existing group adds every
 * character to it; a new group can be created and filled inline. Each group
 * shows how many of the set are already members. Only adds: removing is a
 * per-character decision made on the Groups page or the Roster.
 */
export default function BulkGroupBar({
  groups,
  characterIds,
  scopeLabel,
  onApplied,
  onError,
  testId,
}: {
  groups: CharacterGroup[];
  /** Every character the action applies to. */
  characterIds: number[];
  /** What the set is, for the hint ("in Jita"). */
  scopeLabel: string;
  /** Called after a successful add so the page can reload group membership. */
  onApplied: () => void | Promise<void>;
  onError?: (message: string) => void;
  testId?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent): void {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const count = characterIds.length;
  // Same membership shape as tags ({ id, characterIds }), so the same count.
  const coverage = useMemo(() => sectionTagCoverage(groups, characterIds), [groups, characterIds]);

  async function run(action: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    try {
      await action();
      await onApplied();
      setNewName('');
      setOpen(false);
    } catch (e) {
      onError?.(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function addToExisting(group: CharacterGroup): void {
    void run(() => mco.groups.addMembers(group.id, characterIds));
  }

  function createAndAdd(): void {
    const name = newName.trim();
    if (!name) return;
    void run(async () => {
      const group = await mco.groups.create(name);
      await mco.groups.addMembers(group.id, characterIds);
    });
  }

  if (count === 0) return null;

  return (
    <div className="bulk-tag" ref={ref}>
      <button
        type="button"
        className="ghost btn-sm"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={`Add all ${count} character${count === 1 ? '' : 's'} ${scopeLabel} to a group`}
        data-testid={testId}
      >
        + Group
      </button>
      {open && (
        <div className="bulk-tag__panel" role="menu">
          <div className="bulk-tag__hint">
            Add all {count} character{count === 1 ? '' : 's'} {scopeLabel} to a group.
          </div>
          {groups.length > 0 && (
            <div className="bulk-tag__list">
              {groups.map((group) => {
                const held = coverage.get(group.id) ?? 0;
                return (
                  <button
                    key={group.id}
                    type="button"
                    className="context-menu__item context-menu__item--button"
                    disabled={busy || held === count}
                    onClick={() => addToExisting(group)}
                    data-testid={testId ? `${testId}-group-${group.id}` : undefined}
                  >
                    <span
                      className="context-menu__dot"
                      style={{ background: group.color ?? 'var(--muted)' }}
                    />
                    <span className="bulk-tag__name">{group.name}</span>
                    {held > 0 && (
                      <span className="bulk-tag__held">
                        {held === count ? '✓ all' : `${held}/${count}`}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <div className="bulk-tag__new">
            <input
              value={newName}
              placeholder="New group…"
              disabled={busy}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') createAndAdd();
              }}
              data-testid={testId ? `${testId}-new` : undefined}
            />
            <button
              type="button"
              className="btn-sm"
              disabled={busy || newName.trim().length === 0}
              onClick={createAndAdd}
              data-testid={testId ? `${testId}-create` : undefined}
            >
              Create &amp; add
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
