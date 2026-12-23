import { useEffect, useState } from 'react';
import { errorMessage, mco } from '../lib/ipc';
import { draftText } from '../lib/planDraft';

interface CopyPlanButtonProps {
  planId: number;
  onError: (message: string | null) => void;
  className?: string;
  testId?: string;
}

/**
 * Puts a stored plan on the clipboard in the `Skill Name V` form EVE's
 * "import skill plan from clipboard" accepts — the same export the plan
 * creator's "Copy to clipboard" makes. The plan goes through `plans.draft`
 * rather than copying its stored text, so `[Remap]` lines (which EVE can't
 * read) are dropped and levels are normalised to roman numerals.
 */
export default function CopyPlanButton({
  planId,
  onError,
  className = 'ghost',
  testId,
}: CopyPlanButtonProps) {
  const [state, setState] = useState<'idle' | 'busy' | 'copied'>('idle');

  useEffect(() => {
    if (state !== 'copied') return;
    const timer = window.setTimeout(() => setState('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);

  async function copy(): Promise<void> {
    onError(null);
    setState('busy');
    try {
      const { entries } = await mco.plans.draft(planId);
      await mco.system.copyText(draftText(entries, { includeRemaps: false }));
      setState('copied');
    } catch (e) {
      setState('idle');
      onError(errorMessage(e));
    }
  }

  return (
    <button
      type="button"
      className={className}
      disabled={state === 'busy'}
      onClick={() => void copy()}
      title="Copy the skills for EVE's skill plan import (remap points stay in MCO)"
      data-testid={testId}
    >
      {state === 'copied' ? 'Copied ✓' : 'Copy'}
    </button>
  );
}
