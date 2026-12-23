import { useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage, mco } from '../lib/ipc';
import { useMcoData } from '../lib/useMcoData';
import { formatDate } from '../lib/format';
import CopyPlanButton from '../components/CopyPlanButton';

/** The per-plan visibility flags, each with its own setter channel. */
type VisibilityFlag = 'showOnCharacterSheet' | 'showOnRoster';

export default function Plans() {
  const [name, setName] = useState('');
  const [planText, setPlanText] = useState('');
  const [busy, setBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const { data, error, reload, setData, setError } = useMcoData(() => mco.plans.list());
  const plans = data ?? [];

  async function importPlan(): Promise<void> {
    const trimmedName = name.trim();
    const trimmedText = planText.trim();
    if (!trimmedName || !trimmedText) return;
    setBusy(true);
    setError(null);
    try {
      await mco.plans.import(trimmedName, trimmedText);
      setName('');
      setPlanText('');
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // Patched in place rather than re-listed: the flag is the only thing that
  // changed, and a full reload would flicker the table under the cursor. The
  // patch lands before the round-trip so the checkbox tracks the click instead
  // of snapping back to its old state until the write returns; a failed write
  // puts it back.
  async function setVisibility(id: number, flag: VisibilityFlag, show: boolean): Promise<void> {
    setError(null);
    const patch = (value: boolean): void =>
      setData((prev) => prev?.map((p) => (p.id === id ? { ...p, [flag]: value } : p)) ?? prev);
    patch(show);
    try {
      const updated =
        flag === 'showOnRoster'
          ? await mco.plans.setRosterVisibility(id, show)
          : await mco.plans.setSheetVisibility(id, show);
      setData((prev) => prev?.map((p) => (p.id === id ? updated : p)) ?? prev);
    } catch (e) {
      patch(!show);
      setError(errorMessage(e));
    }
  }

  async function removePlan(id: number, name: string): Promise<void> {
    if (!(await mco.system.confirm(`Remove skill plan "${name}"?`, 'Remove'))) return;
    setError(null);
    try {
      await mco.plans.remove(id);
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // The paste form is always shown while the list is empty; once plans exist it
  // collapses behind a toolbar button so the list gets the space.
  const showImport = importOpen || plans.length === 0;

  return (
    <section className="page">
      <div className="toolbar">
        <h2>Skill Plans ({plans.length})</h2>
        <div className="toolbar__actions">
          {plans.length > 0 && (
            <button
              type="button"
              className="ghost"
              onClick={() => setImportOpen((prev) => !prev)}
              data-testid="toggle-import-plan"
            >
              {showImport ? 'Hide import' : 'Import plan…'}
            </button>
          )}
          {plans.length >= 2 && (
            <Link to="/plans/compare" className="link-btn" data-testid="compare-plans">
              Compare plans…
            </Link>
          )}
          <Link to="/plans/new" className="link-btn" data-testid="create-plan">
            Create plan…
          </Link>
        </div>
      </div>

      {showImport && (
        <div className="card">
          <h3>Import a skill plan</h3>
          <p className="muted">
            Paste a list of skills, one per line, each ending in a level (e.g. "Gunnery V").
          </p>
          <div className="toolbar__actions">
            <input
              value={name}
              placeholder="Plan name"
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              data-testid="plan-name-input"
            />
          </div>
          <textarea
            className="eft-input"
            rows={8}
            value={planText}
            placeholder={'Gunnery V\nSmall Hybrid Turret IV\n...'}
            onChange={(e) => setPlanText(e.target.value)}
            data-testid="plan-text-input"
          />
          <div className="toolbar__actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => void importPlan()}
              data-testid="import-plan"
            >
              {busy ? 'Importing…' : 'Import plan'}
            </button>
          </div>
        </div>
      )}

      {error && <div className="error-box" data-testid="plans-error">{error}</div>}

      {plans.length === 0 ? (
        <div className="empty-state">
          <h3>No skill plans yet</h3>
          <p>
            Paste a list of skills above to track your roster's progress against it, or build one
            skill by skill in the <Link to="/plans/new">plan creator</Link>.
          </p>
        </div>
      ) : (
        <table className="data-table" data-testid="plans-table">
          <thead>
            <tr>
              <th>Plan</th>
              <th>Imported</th>
              <th title="Show this plan's progress bar on every character sheet">
                On character sheets
              </th>
              <th title="Give this plan a progress column on the Roster table">On roster</th>
              <th aria-label="actions" />
            </tr>
          </thead>
          <tbody>
            {plans.map((plan) => (
              <tr key={plan.id} data-testid={`plan-row-${plan.id}`}>
                <td>
                  <Link to={`/plans/${plan.id}`}>{plan.name}</Link>
                </td>
                <td className="muted">{formatDate(plan.importedAt)}</td>
                <td>
                  <label className="sheet-toggle">
                    <input
                      type="checkbox"
                      checked={plan.showOnCharacterSheet}
                      onChange={(e) =>
                        void setVisibility(plan.id, 'showOnCharacterSheet', e.target.checked)
                      }
                      data-testid={`plan-sheet-toggle-${plan.id}`}
                    />{' '}
                    {plan.showOnCharacterSheet ? 'Shown' : 'Hidden'}
                  </label>
                </td>
                <td>
                  <label className="sheet-toggle">
                    <input
                      type="checkbox"
                      checked={plan.showOnRoster}
                      onChange={(e) => void setVisibility(plan.id, 'showOnRoster', e.target.checked)}
                      data-testid={`plan-roster-toggle-${plan.id}`}
                    />{' '}
                    {plan.showOnRoster ? 'Shown' : 'Hidden'}
                  </label>
                </td>
                <td className="row-actions">
                  <Link
                    to={`/plans/${plan.id}/edit`}
                    className="link-btn"
                    data-testid={`edit-plan-${plan.id}`}
                  >
                    Edit
                  </Link>
                  <CopyPlanButton
                    planId={plan.id}
                    onError={setError}
                    className="ghost btn-sm"
                    testId={`copy-plan-${plan.id}`}
                  />
                  <button
                    type="button"
                    className="danger btn-sm"
                    onClick={() => void removePlan(plan.id, plan.name)}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
