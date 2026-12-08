/**
 * Small marks shared by the summary, the trip strip and the legends, so the
 * same thing is drawn the same way everywhere: road surface as line style
 * (solid paved, dashed unpaved, dotted unknown, all in ink, never colour
 * alone) and darkness as a hatch, never a hue that could be read as cold.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Route, Surface } from '../../../contracts';

let hatchSeq = 0;

export const SURFACE_LABEL: Record<Surface, string> = {
  paved: 'хатуу хучилт',
  unpaved: 'шороон зам',
  unknown: 'хучилт тодорхойгүй',
};

/** Below this a surface is not worth a legend entry (the summary uses the same rule). */
export const SURFACE_MIN_M = 500;

export function surfacesPresent(route: Pick<Route, 'surfaceM'>): Surface[] {
  return (['paved', 'unpaved', 'unknown'] as const).filter((k) => route.surfaceM[k] >= SURFACE_MIN_M);
}

/** Stroke pattern of each surface, used by the strip and by every legend mark. */
export const SURFACE_DASH: Record<Surface, string | undefined> = {
  paved: undefined,
  unpaved: '6 4',
  unknown: '0.01 7',
};

export function SurfaceMark({ surface }: { surface: Surface }) {
  return (
    <svg class="surf-mark" width="22" height="6" viewBox="0 0 22 6" aria-hidden="true" focusable="false">
      <line
        x1={surface === 'unknown' ? 2 : 0}
        x2={22}
        y1={3}
        y2={3}
        class={`surf-line surf-line--${surface}`}
        stroke-dasharray={SURFACE_DASH[surface]}
      />
    </svg>
  );
}

/** Pattern id for darkness; defined once inside each SVG that uses it. */
export function HatchDefs({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="5" height="5" class="hatch-bg" />
        <line x1="0" y1="0" x2="0" y2="5" class="hatch-line" />
      </pattern>
    </defs>
  );
}

/** A legend swatch: hatched for darkness, otherwise a block in the condition's colour. */
export function Swatch({ tone }: { tone: 'dark' | 'cold' | 'caution' | 'severe' }) {
  const [id] = useState(() => `hatch-${++hatchSeq}`);
  if (tone === 'dark') {
    return (
      <svg class="swatch" width="16" height="10" viewBox="0 0 16 10" aria-hidden="true" focusable="false">
        <HatchDefs id={id} />
        <rect width="16" height="10" rx="2" fill={`url(#${id})`} class="hatch-edge" />
      </svg>
    );
  }
  return <span class={`swatch swatch--${tone}`} aria-hidden="true" />;
}

/**
 * Width and label font size of a chart container, kept up to date. Charts
 * draw in real pixels so text never scales; the font size is read from CSS so
 * a larger minimum font size grows the label rows instead of clipping them.
 */
export function useChartBox<T extends HTMLElement>(fallbackWidth: number): [{ current: T | null }, number, number] {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ w: fallbackWidth, f: 12 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.clientWidth);
      const f = parseFloat(getComputedStyle(el).fontSize) || 12;
      setBox((b) => (w > 0 && (w !== b.w || f !== b.f) ? { w, f } : b));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, box.w, box.f];
}
