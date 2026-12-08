/**
 * Theme control: a disclosure button that says what it is and what is chosen
 * («Харагдац: Автомат»; below 480 px only «Харагдац», the choice is then seen
 * in the popover and still read out), opening a small radio group (Автомат /
 * Цайвар / Бараан). The group's name is the button's word, so it is not
 * printed a second time. Arrow keys move between the radios and apply at
 * once; a click or tap chooses and closes; Escape or a press outside closes.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ThemePref } from './theme';

export const THEME_LABELS: Record<ThemePref, string> = { system: 'Автомат', light: 'Цайвар', dark: 'Бараан' };
const HINTS: Partial<Record<ThemePref, string>> = { system: 'Төхөөрөмжийн тохиргоогоор' };
const ORDER: ThemePref[] = ['system', 'light', 'dark'];
export const THEME_TITLE = 'Харагдац';

export function ThemeMenu({ pref, setPref }: { pref: ThemePref; setPref: (p: ThemePref) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // Focus the chosen radio as soon as the menu is drawn (a layout effect, not after the
  // next frame), so an arrow key pressed right after Enter already moves the choice.
  useLayoutEffect(() => {
    if (open) root.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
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
        // Keyboard focus leaving the control closes it. (Pointer presses inside
        // never move focus: see onMouseDown on the popover.)
        const next = e.relatedTarget as Node | null;
        if (open && next && !root.current?.contains(next)) setOpen(false);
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
        {THEME_TITLE}
        <span class="theme__value">: {THEME_LABELS[pref]}</span>
        <svg class="theme__caret" width="10" height="6" viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" />
        </svg>
      </button>
      <fieldset
        id="theme-pop"
        class="theme__pop"
        hidden={!open}
        // A press on a label must not take focus away from the radio: losing
        // focus to nothing used to close the menu before the click landed.
        onMouseDown={(e) => e.preventDefault()}
      >
        <legend class="vh">{THEME_TITLE}</legend>
        {ORDER.map((p) => (
          <label
            key={p}
            class="theme__opt"
            onClick={(e) => {
              // A pointer click (detail > 0) chooses and closes; keys only choose.
              if (e.detail > 0) {
                setPref(p);
                close(true);
              }
            }}
          >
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
            />
            <span class="theme__text">
              {THEME_LABELS[p]}
              {HINTS[p] && <span class="theme__hint">{HINTS[p]}</span>}
            </span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}
