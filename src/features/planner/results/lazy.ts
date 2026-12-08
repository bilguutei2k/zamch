/**
 * The results below the summary (trip strip, departures, timeline, profile,
 * fuel, share) are a chunk of their own, so the first paint carries only the
 * form, the summary and the maps (DESIGN.md, performance budget). The chunk
 * is asked for as soon as a trip is chosen, alongside the road graph, so it
 * is here long before the plan is. Their styles stay in the main stylesheet
 * (results.css is imported by Summary.tsx), so nothing is drawn unstyled.
 */

import { useEffect, useState } from 'preact/hooks';

type ResultsModule = typeof import('./Results');

let loaded: ResultsModule | null = null;
let pending: Promise<ResultsModule> | null = null;

export function loadResults(): Promise<ResultsModule> {
  pending ??= import('./Results').then(
    (m) => (loaded = m),
    (err: unknown) => {
      // A failed chunk request can be asked for again.
      pending = null;
      throw err;
    },
  );
  return pending;
}

export interface LazyResults {
  /** The module once loaded, else null. */
  mod: ResultsModule | null;
  failed: boolean;
  retry(): void;
}

/** Loads the results chunk once `want` is true. */
export function useResultsModule(want: boolean): LazyResults {
  const [mod, setMod] = useState<ResultsModule | null>(loaded);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!want || mod) return;
    let live = true;
    loadResults().then(
      (m) => {
        if (live) setMod(m);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [want, mod, attempt]);
  return {
    mod,
    failed,
    retry: () => {
      setFailed(false);
      setAttempt((a) => a + 1);
    },
  };
}
