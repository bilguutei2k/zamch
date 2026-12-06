/**
 * Theme control: a disclosure button showing the current choice, opening a
 * small radio group (Систем / Цайвар / Бараан). Arrow keys move between the
 * radios and apply at once; Escape or a click outside closes it.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import type { ThemePref } from './theme';

const LABELS: Record<ThemePref, string> = { system: 'Систем', light: 'Цайвар', dark: 'Бараан' };
const ORDER: ThemePref[] = ['system', 'light', 'dark'];

export function ThemeMenu({ pref, setPref }: { pref: ThemePref; setPref: (p: ThemePref) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  return (
    <div
      class="theme"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          close(true);
        }
      }}
      onFocusOut={(e) => {
        if (open && !root.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        class="theme__btn"
        aria-expanded={open}
        aria-controls="theme-pop"
        onClick={() => setOpen(!open)}
      >
        <span class="vh">Өнгө: </span>
        {LABELS[pref]}
        <svg class="theme__caret" width="10" height="6" viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" />
        </svg>
      </button>
      <fieldset id="theme-pop" class="theme__pop" hidden={!open}>
        <legend class="theme__legend">Өнгө</legend>
        {ORDER.map((p) => (
          <label key={p} class="theme__opt">
            <input
              type="radio"
              name="theme"
              value={p}
              checked={pref === p}
              onChange={() => setPref(p)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  close(true);
                }
              }}
              onClick={(e) => {
                // A pointer click chooses and closes; arrow keys only choose.
                if ((e as MouseEvent).detail > 0) close(true);
              }}
            />
            <span>{LABELS[p]}</span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}
