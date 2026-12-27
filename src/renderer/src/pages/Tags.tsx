import { useEffect, useMemo, useState } from 'react';
import type { Fit, RosterEntry, Tag, TagSkillRule } from '@shared/types';
import { romanLevel } from '../lib/format';
import { errorMessage, mco } from '../lib/ipc';
import {
  addSkillsToGroups,
  describeRuleGroups,
  flattenGroups,
  groupRules,
  sameRuleGroups,
  skillFamilies,
  type RuleGroup,
  type SkillOption,
} from '../lib/tagRules';
import { useMcoData } from '../lib/useMcoData';

const LEVELS = [1, 2, 3, 4, 5];

/** "Sabre — Hyper HIC" — a fit as the rule editor and card summary name it. */
function fitLabel(fitId: number, fits: Fit[]): string {
  const fit = fits.find((f) => f.id === fitId);
  return fit ? `${fit.shipName} — ${fit.name}` : `Fit ${fitId}`;
}

function skillLabel(skillTypeId: number, skillNames: Map<number, string>): string {
  return skillNames.get(skillTypeId) ?? `Skill ${skillTypeId}`;
}

/** "Cynosural Field Theory V, (Amarr Titan or Caldari Titan) V" — a tag's rules on one line. */
function describeRules(rules: TagSkillRule[], skillNames: Map<number, string>): string {
  return describeRuleGroups(groupRules(rules), (id) => skillLabel(id, skillNames), romanLevel);
}

type RuleMode = 'skills' | 'fit';

/**
 * Dialog for what hands a tag out automatically: either skills or a fit.
 *
 * Fit mode: everyone the fit analysis says can fly the fit fully (the Fits
 * page's "Can fly fully" bucket) gets the tag. Choosing a fit replaces the
 * tag's skill rules, and saving skill rules replaces the fit.
 *
 * Skill mode: each row is one
 * requirement and every row must be met (trained level); a row with
 * alternatives ("or") is met by any one of them — how "Titan V, any race" is
 * expressed. Saving applies the rules to the whole roster at once; after that
 * they are re-checked whenever a character syncs. A dialog rather than inline
 * on the card so the tag grid keeps one row height however many skills a tag
 * has. It stays open after saving to report how many characters the rules
 * tagged.
 */
function TagRuleEditor({
  tag,
  skills,
  skillNames,
  fits,
  busy,
  onSave,
  onSaveFit,
  onClose,
}: {
  tag: Tag;
  skills: SkillOption[];
  skillNames: Map<number, string>;
  fits: Fit[];
  busy: boolean;
  /** Resolves to how many characters the new rules tagged, or null when saving failed. */
  onSave: (rules: TagSkillRule[]) => Promise<number | null>;
  /** Resolves to how many characters the fit tagged, or null when saving failed. */
  onSaveFit: (fitId: number | null) => Promise<number | null>;
  onClose: () => void;
}) {
  const saved = useMemo(() => groupRules(tag.skillRules), [tag.skillRules]);
  const [mode, setMode] = useState<RuleMode>(tag.fitId !== null ? 'fit' : 'skills');
  const [fitDraft, setFitDraft] = useState<number | null>(tag.fitId);
  const sortedFits = useMemo(
    () =>
      fits
        .slice()
        .sort((a, b) => a.shipName.localeCompare(b.shipName) || a.name.localeCompare(b.name)),
    [fits],
  );
  const [draft, setDraft] = useState<RuleGroup[]>(saved);
  const [skillText, setSkillText] = useState('');
  const [level, setLevel] = useState(5);
  /** Row the next pick joins as an alternative ("or"); null adds a new row. */
  const [target, setTarget] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Saving skills while the tag has a fit replaces the fit, so that counts as a change.
  const dirty = !sameRuleGroups(draft, saved) || tag.fitId !== null;
  const fitDirty = fitDraft !== tag.fitId;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // A save result describes the draft it saved; editing again makes it stale.
  useEffect(() => setNote(null), [draft, fitDraft, mode]);

  function saveFit(): void {
    const fitId = fitDraft;
    void onSaveFit(fitId).then((added) => {
      setNote(
        added === null
          ? 'Saving failed — the error is shown on the Tags page.'
          : fitId === null
            ? 'Fit removed; existing tags were kept.'
            : `Fit saved: ${added} character(s) newly tagged.`,
      );
    });
  }

  function save(): void {
    const rules = flattenGroups(draft);
    void onSave(rules).then((added) => {
      setNote(
        added === null
          ? 'Saving failed — the error is shown on the Tags page.'
          : rules.length === 0
            ? 'Skill rules removed; existing tags were kept.'
            : `Rules saved: ${added} character(s) newly tagged.`,
      );
    });
  }

  // "Titan (any race)" picks every racial Titan skill as one requirement.
  const families = useMemo(() => skillFamilies(skills), [skills]);
  const byName = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const f of families) map.set(f.label.toLowerCase(), f.skillTypeIds);
    for (const s of skills) map.set(s.name.toLowerCase(), [s.skillTypeId]);
    return map;
  }, [skills, families]);
  const listId = `tag-rule-skills-${tag.id}`;
  const pickedIds = byName.get(skillText.trim().toLowerCase());

  function addRule(): void {
    if (pickedIds === undefined) return;
    const result = addSkillsToGroups(draft, pickedIds, level, target);
    setDraft(result.groups);
    setTarget(result.target);
    setSkillText('');
  }

  function updateGroup(index: number, change: (g: RuleGroup) => RuleGroup | null): void {
    const changed = change(draft[index]!);
    if (changed && changed.skillTypeIds.length > 0) {
      setDraft(draft.map((g, i) => (i === index ? changed : g)));
      return;
    }
    // The row is gone: later rows shift up, and the "or" target follows its row.
    setDraft(draft.filter((_, i) => i !== index));
    setTarget(target === null || target === index ? null : target > index ? target - 1 : target);
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal tag-rules"
        role="dialog"
        aria-modal="true"
        aria-label={`Auto-assign rules for ${tag.name}`}
        data-testid={`tag-rules-${tag.id}`}
      >
        <div className="bucket-head">
          <h3>Auto-assign · {tag.name}</h3>
          <button type="button" className="ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="toolbar__actions" role="radiogroup" aria-label="Assign by">
          <button
            type="button"
            className={mode === 'skills' ? 'btn-sm' : 'ghost btn-sm'}
            role="radio"
            aria-checked={mode === 'skills'}
            disabled={busy}
            onClick={() => setMode('skills')}
            data-testid={`tag-rule-mode-skills-${tag.id}`}
          >
            By skills
          </button>
          <button
            type="button"
            className={mode === 'fit' ? 'btn-sm' : 'ghost btn-sm'}
            role="radio"
            aria-checked={mode === 'fit'}
            disabled={busy}
            onClick={() => setMode('fit')}
            data-testid={`tag-rule-mode-fit-${tag.id}`}
          >
            By fit
          </button>
        </div>
        {mode === 'fit' ? (
          <>
            <p className="muted">
              Characters who can fly the fit <em>fully</em> — the same check as the fit's "Can fly
              fully" list — get this tag: now, and after every sync from then on, new characters
              included. Rules only add the tag; untick a character by hand and it stays off.
              {tag.skillRules.length > 0 && ' Saving a fit replaces this tag\'s skill rules.'}
            </p>
            <div className="toolbar__actions">
              <select
                value={fitDraft ?? ''}
                disabled={busy || fits.length === 0}
                onChange={(e) => setFitDraft(e.target.value === '' ? null : Number(e.target.value))}
                aria-label="Fit"
                data-testid={`tag-rule-fit-${tag.id}`}
              >
                <option value="">
                  {fits.length === 0 ? 'Import a fit on the Fits page first' : '— No fit —'}
                </option>
                {sortedFits.map((f) => (
                  <option key={f.id} value={f.id}>
                    {fitLabel(f.id, fits)}
                  </option>
                ))}
              </select>
            </div>
            <div className="toolbar__actions">
              <button
                type="button"
                className="btn-sm"
                disabled={busy || !fitDirty}
                onClick={saveFit}
                data-testid={`tag-rule-fit-save-${tag.id}`}
              >
                Save fit
              </button>
              <button type="button" className="ghost btn-sm" disabled={busy} onClick={onClose}>
                {fitDirty ? 'Cancel' : 'Close'}
              </button>
              {note && (
                <span className="muted" data-testid={`tag-rules-note-${tag.id}`}>
                  {note}
                </span>
              )}
            </div>
          </>
        ) : (
          <>
            <p className="muted">
              Characters meeting <em>every</em> row (skill at, at least, the level shown) get this tag:
              now, and after every sync from then on, new characters included. A row with alternatives
              is met by <em>any one</em> of them — pick an "(any race)" entry such as "Titan (any
              race)", or use a row's "or…" to add your own. Rules only add the tag; untick a character
              by hand and it stays off.
              {tag.fitId !== null &&
                ` Saving skill rules replaces this tag's fit (${fitLabel(tag.fitId, fits)}).`}
            </p>
            {draft.length === 0 ? (
              <p className="muted">No rules. This tag is assigned by hand only.</p>
            ) : (
              <ul className="tag-rules__list modal__body">
                {draft.map((group, index) => (
                  <li
                    key={group.skillTypeIds.join(',')}
                    className={target === index ? 'tag-rules__target' : undefined}
                    data-testid={`tag-rule-row-${tag.id}-${index}`}
                  >
                    <span className="tag-rules__alts">
                      {group.skillTypeIds.map((id, i) => (
                        <span key={id} className="tag-rules__alt">
                          {i > 0 && <span className="muted tag-rules__or">or</span>}
                          {skillLabel(id, skillNames)}
                          {group.skillTypeIds.length > 1 && (
                            <button
                              type="button"
                              className="ghost"
                              disabled={busy}
                              onClick={() =>
                                updateGroup(index, (g) => ({
                                  ...g,
                                  skillTypeIds: g.skillTypeIds.filter((s) => s !== id),
                                }))
                              }
                              aria-label={`Remove ${skillLabel(id, skillNames)} from this row`}
                            >
                              ×
                            </button>
                          )}
                        </span>
                      ))}
                    </span>
                    <button
                      type="button"
                      className="ghost btn-sm"
                      disabled={busy}
                      aria-pressed={target === index}
                      onClick={() => setTarget(target === index ? null : index)}
                      title="Add an alternative skill that also meets this row"
                      data-testid={`tag-rule-or-${tag.id}-${index}`}
                    >
                      or…
                    </button>
                    <select
                      value={group.minLevel}
                      disabled={busy}
                      onChange={(e) => {
                        const minLevel = Number(e.target.value);
                        updateGroup(index, (g) => ({ ...g, minLevel }));
                      }}
                      aria-label="Minimum level"
                    >
                      {LEVELS.map((l) => (
                        <option key={l} value={l}>
                          {romanLevel(l)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="ghost btn-sm"
                      disabled={busy}
                      onClick={() => updateGroup(index, () => null)}
                      aria-label="Remove rule"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="toolbar__actions">
              <input
                list={listId}
                value={skillText}
                placeholder={
                  skills.length === 0
                    ? 'Import the SDE to pick skills'
                    : target === null
                      ? 'Skill (e.g. Cynosural Field Theory, Titan (any race))'
                      : 'Alternative skill for the highlighted row'
                }
                disabled={busy || skills.length === 0}
                onChange={(e) => setSkillText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addRule();
                }}
                data-testid={`tag-rule-skill-${tag.id}`}
              />
              <datalist id={listId}>
                {families.map((f) => (
                  <option key={f.label} value={f.label} />
                ))}
                {skills.map((s) => (
                  <option key={s.skillTypeId} value={s.name} />
                ))}
              </datalist>
              {target === null && (
                <select
                  value={level}
                  disabled={busy}
                  onChange={(e) => setLevel(Number(e.target.value))}
                  aria-label="Level for new rule"
                >
                  {LEVELS.map((l) => (
                    <option key={l} value={l}>
                      {romanLevel(l)}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                className="ghost btn-sm"
                disabled={busy || pickedIds === undefined}
                onClick={addRule}
                data-testid={`tag-rule-add-${tag.id}`}
              >
                {target === null ? 'Add skill' : 'Add as alternative'}
              </button>
              {target !== null && (
                <button type="button" className="ghost btn-sm" onClick={() => setTarget(null)}>
                  New row instead
                </button>
              )}
            </div>
            <div className="toolbar__actions">
              <button
                type="button"
                className="btn-sm"
                disabled={busy || !dirty}
                onClick={save}
                data-testid={`tag-rule-save-${tag.id}`}
              >
                Save rules
              </button>
              <button type="button" className="ghost btn-sm" disabled={busy} onClick={onClose}>
                {dirty ? 'Cancel' : 'Close'}
              </button>
              {note && (
                <span className="muted" data-testid={`tag-rules-note-${tag.id}`}>
                  {note}
                </span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function TagCard({
  tag,
  roster,
  skills,
  skillNames,
  fits,
  busy,
  launcher,
  onRename,
  onSetColor,
  onRemove,
  onToggleMember,
  onSetLauncherSync,
  onSaveRules,
  onSaveFit,
  rank,
  total,
  onMove,
}: {
  tag: Tag;
  /** 1-based position in the importance order. */
  rank: number;
  total: number;
  /** Move one place: -1 up (more important), +1 down. */
  onMove: (delta: -1 | 1) => void;
  roster: RosterEntry[];
  skills: SkillOption[];
  skillNames: Map<number, string>;
  fits: Fit[];
  busy: boolean;
  /** Launcher sync as a whole; null hides the option (unsupported here, or not known yet). */
  launcher: { enabled: boolean } | null;
  onRename: (name: string) => void;
  onSetColor: (color: string | null) => void;
  onRemove: () => void;
  onToggleMember: (characterId: number, member: boolean) => void;
  onSetLauncherSync: (enabled: boolean) => void;
  /** Resolves to how many characters the new rules tagged, or null when saving failed. */
  onSaveRules: (rules: TagSkillRule[]) => Promise<number | null>;
  /** Resolves to how many characters the fit tagged, or null when saving failed. */
  onSaveFit: (fitId: number | null) => Promise<number | null>;
}) {
  const [name, setName] = useState(tag.name);
  const [editing, setEditing] = useState(false);
  const [editingRules, setEditingRules] = useState(false);
  const [search, setSearch] = useState('');
  const autoKind = tag.fitId !== null ? 'Fit' : tag.skillRules.length > 0 ? 'Skills' : 'No';
  const autoDetail =
    tag.fitId !== null
      ? `Can fly fully: ${fitLabel(tag.fitId, fits)}`
      : tag.skillRules.length > 0
        ? describeRules(tag.skillRules, skillNames)
        : 'Assigned by hand only';

  useEffect(() => {
    setName(tag.name);
  }, [tag.name]);

  const members = useMemo(() => new Set(tag.characterIds), [tag.characterIds]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return roster;
    return roster.filter((e) => e.character.name.toLowerCase().includes(needle));
  }, [roster, search]);

  function commit(): void {
    const trimmed = name.trim();
    if (trimmed && trimmed !== tag.name) onRename(trimmed);
    else setName(tag.name);
  }

  return (
    <div className="card" data-testid={`tag-row-${tag.id}`}>
      <div className="toolbar">
        <span className="tag-order" title="Importance: lists and character chips show tags in this order">
          <button
            type="button"
            className="ghost"
            disabled={busy || rank === 1}
            onClick={() => onMove(-1)}
            aria-label={`Move ${tag.name} up`}
            data-testid={`tag-move-up-${tag.id}`}
          >
            ↑
          </button>
          <span className="tag-order__rank" data-testid={`tag-rank-${tag.id}`}>
            {rank}
          </span>
          <button
            type="button"
            className="ghost"
            disabled={busy || rank === total}
            onClick={() => onMove(1)}
            aria-label={`Move ${tag.name} down`}
            data-testid={`tag-move-down-${tag.id}`}
          >
            ↓
          </button>
        </span>
        <input
          type="color"
          className="color-swatch"
          value={tag.color ?? '#2f81f7'}
          disabled={busy}
          onChange={(e) => onSetColor(e.target.value)}
          aria-label="Tag color"
          data-testid={`tag-color-${tag.id}`}
        />
        <input
          className="account-name"
          value={name}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          data-testid={`tag-name-${tag.id}`}
        />
        <div className="toolbar__actions">
          <span className="stat-chip">
            <strong>{tag.characterIds.length}</strong> characters
          </span>
          <button
            type="button"
            className="ghost btn-sm"
            onClick={() => setEditing((prev) => !prev)}
            data-testid={`edit-tag-members-${tag.id}`}
          >
            {editing ? 'Done' : 'Assign'}
          </button>
          <button
            type="button"
            className="ghost btn-sm"
            onClick={() => setEditingRules(true)}
            data-testid={`edit-tag-rules-${tag.id}`}
          >
            Rules
          </button>
          <button type="button" className="danger btn-sm" disabled={busy} onClick={onRemove}>
            Delete
          </button>
        </div>
      </div>

      {/* One fixed line whatever the rules are, so every card in the grid
          lines up; the skills or fit themselves are a hover (or the dialog) away. */}
      <p className="muted tag-auto" title={autoDetail} data-testid={`tag-rules-summary-${tag.id}`}>
        Auto: {autoKind}
      </p>

      {launcher && (
        <label
          className="muted tag-auto"
          title={
            launcher.enabled
              ? 'Keep a launch group for this tag in the EVE launcher. Unticking removes that group.'
              : 'Takes effect once launcher sync is turned on in Settings → EVE launcher groups.'
          }
        >
          <input
            type="checkbox"
            checked={tag.launcherSync}
            disabled={busy}
            onChange={(e) => onSetLauncherSync(e.target.checked)}
            data-testid={`tag-launcher-sync-${tag.id}`}
          />{' '}
          Sync to launch group
          {tag.launcherSync && !launcher.enabled && ' (sync is off in Settings)'}
        </label>
      )}

      {editingRules && (
        <TagRuleEditor
          tag={tag}
          skills={skills}
          skillNames={skillNames}
          fits={fits}
          busy={busy}
          onClose={() => setEditingRules(false)}
          onSave={onSaveRules}
          onSaveFit={onSaveFit}
        />
      )}

      {editing && (
        <>
          <div className="filter-bar">
            <input
              type="search"
              placeholder="Search characters…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid={`tag-member-search-${tag.id}`}
            />
            <span className="filter-bar__count">
              {tag.characterIds.length} of {roster.length} have it
            </span>
          </div>
          <div className="member-checklist">
            {visible.map((entry) => {
              const checked = members.has(entry.character.id);
              return (
                <label key={entry.character.id} className="member-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={(e) => onToggleMember(entry.character.id, e.target.checked)}
                    data-testid={`tag-member-check-${tag.id}-${entry.character.id}`}
                  />
                  {entry.character.name}
                </label>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export default function Tags() {
  const [newTag, setNewTag] = useState('');
  const [busy, setBusy] = useState(false);

  // Re-read on characters:changed so tags a sync auto-assigned show up live.
  const { data, error, reload, setError } = useMcoData(
    async () => {
      const [tags, roster, catalog, fits] = await Promise.all([
        mco.tags.list(),
        mco.characters.roster(),
        mco.plans.skillCatalog(),
        mco.fits.list(),
      ]);
      return { tags, roster, catalog, fits };
    },
    { onCharactersChanged: ['sync'] },
  );
  const { tags = [], roster = [], catalog = [], fits = [] } = data ?? {};

  // Separate from the page's data: finding out can take a moment, and tags should not wait for it.
  const { data: launcherStatus } = useMcoData(() => mco.launcher.status());
  const launcher = launcherStatus?.supported ? { enabled: launcherStatus.enabled } : null;

  const skillNames = useMemo(
    () => new Map(catalog.map((s) => [s.skillTypeId, s.name])),
    [catalog],
  );
  const skills = useMemo<SkillOption[]>(
    () =>
      catalog
        .filter((s) => s.published)
        .map((s) => ({ skillTypeId: s.skillTypeId, name: s.name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [catalog],
  );

  async function run(action: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function createTag(): Promise<void> {
    const name = newTag.trim();
    if (!name) return;
    setNewTag('');
    await run(() => mco.tags.create(name));
  }

  async function removeTag(tag: Tag): Promise<void> {
    const count = tag.characterIds.length;
    if (
      count > 0 &&
      !(await mco.system.confirm(
        `"${tag.name}" is on ${count} character(s) and any group roles using it. Delete the tag?`,
        'Delete',
      ))
    ) {
      return;
    }
    void run(() => mco.tags.remove(tag.id));
  }

  async function saveRules(tagId: number, rules: TagSkillRule[]): Promise<number | null> {
    let added: number | null = null;
    await run(async () => {
      added = await mco.tags.setSkillRules(tagId, rules);
    });
    return added;
  }

  async function saveFitRule(tagId: number, fitId: number | null): Promise<number | null> {
    let added: number | null = null;
    await run(async () => {
      added = await mco.tags.setFitRule(tagId, fitId);
    });
    return added;
  }

  /** Swap a tag with its neighbour in the importance order. */
  function moveTag(index: number, delta: -1 | 1): void {
    const other = index + delta;
    if (other < 0 || other >= tags.length) return;
    const ids = tags.map((t) => t.id);
    [ids[index], ids[other]] = [ids[other]!, ids[index]!];
    void run(() => mco.tags.reorder(ids));
  }

  function toggleMember(tagId: number, characterId: number, member: boolean): void {
    void run(() =>
      member
        ? mco.tags.addMember(tagId, characterId)
        : mco.tags.removeMember(tagId, characterId),
    );
  }

  return (
    <section className="page">
      <div className="toolbar">
        <h2>Tags ({tags.length})</h2>
      </div>

      <div className="card">
        <h3>Add tag</h3>
        <p className="muted">
          A tag is a capability — what a character <em>can do</em> (e.g. "Cyno", "Hyper HIC",
          "Fax", "Command Boost"). Tags stay with the character across every group. Give a tag
          rules — a set of skills, or a fit they must be able to fly — and every character who
          meets them is tagged automatically, including characters added later.
        </p>
        <div className="toolbar__actions">
          <input
            value={newTag}
            placeholder="Capability (e.g. Cyno)"
            disabled={busy}
            onChange={(e) => setNewTag(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void createTag();
            }}
            data-testid="new-tag-input"
          />
          <button type="button" disabled={busy} onClick={() => void createTag()} data-testid="add-tag">
            Add
          </button>
        </div>
      </div>

      {error && <div className="error-box" data-testid="tags-error">{error}</div>}

      {tags.length === 0 ? (
        <div className="empty-state">
          <h3>No tags yet</h3>
          <p>
            Create a capability tag above (e.g. "Cyno", "Fax", "Command Boost"), then tick the
            characters able to do it. Within a group you can then assign these as roles.
          </p>
        </div>
      ) : (
        <div className="detail-grid" data-testid="tags-list">
          {tags.map((tag, index) => (
            <TagCard
              key={tag.id}
              tag={tag}
              rank={index + 1}
              total={tags.length}
              onMove={(delta) => moveTag(index, delta)}
              roster={roster}
              skills={skills}
              skillNames={skillNames}
              fits={fits}
              busy={busy}
              launcher={launcher}
              onRename={(name) => void run(() => mco.tags.rename(tag.id, name))}
              onSetColor={(color) => void run(() => mco.tags.setColor(tag.id, color))}
              onRemove={() => void removeTag(tag)}
              onToggleMember={(characterId, member) => toggleMember(tag.id, characterId, member)}
              onSetLauncherSync={(enabled) =>
                void run(() => mco.tags.setLauncherSync(tag.id, enabled))
              }
              onSaveRules={(rules) => saveRules(tag.id, rules)}
              onSaveFit={(fitId) => saveFitRule(tag.id, fitId)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
