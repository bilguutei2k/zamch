/**
 * The map's key, in the strip under the map (never over it): only what the
 * trip puts on the map, with swatches drawn the same way as the map draws
 * them (and as the trip strip's legend). Fuel stations are listed whenever
 * the detail map has some on the route, also below zoom 8 where they are not
 * drawn yet: an entry that came and went with the zoom would change the
 * strip's height, and the map's with it, in the middle of a pinch.
 */

import type { ComponentChildren } from 'preact';
import type { HazardKind, Surface } from '../contracts';
import { hazardNameLower, hazardTone } from '../lib/format';
import type { LegendFacts } from './data';

const SURFACE_TEXT: Record<Surface, string> = {
  paved: 'хатуу хучилт',
  unpaved: 'шороон зам',
  unknown: 'хучилт тодорхойгүй',
};

const TONE_VAR = { cold: 'var(--m-cold)', caution: 'var(--m-caution)', severe: 'var(--m-severe)', dark: 'var(--m-night)' };

function Swatch({ children }: { children: ComponentChildren }) {
  return (
    <svg class="map-key__swatch" width="24" height="12" viewBox="0 0 24 12" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export function SurfaceSwatch({ surface, color = 'var(--m-ink)' }: { surface: Surface; color?: string }) {
  const dash = surface === 'unpaved' ? '6 4' : surface === 'unknown' ? '0 5.4' : undefined;
  const cap = surface === 'unpaved' ? 'butt' : 'round';
  return (
    <Swatch>
      <line x1="2.5" x2="21.5" y1="6" y2="6" stroke={color} stroke-width="3" stroke-linecap={cap} stroke-dasharray={dash} />
    </Swatch>
  );
}

/** Darkness: the neutral band under the route's paper casing, the line on top. */
function DarkSwatch() {
  return (
    <Swatch>
      <line x1="0" x2="24" y1="6" y2="6" stroke="var(--m-night-band)" stroke-width="12" />
      <line x1="2" x2="22" y1="6" y2="6" stroke="var(--m-paper)" stroke-width="6" stroke-linecap="round" />
      <line x1="3.5" x2="20.5" y1="6" y2="6" stroke="var(--m-ink)" stroke-width="2.5" stroke-linecap="round" />
    </Swatch>
  );
}

/** A fuel station: an open square. */
function FuelSwatch() {
  return (
    <Swatch>
      <rect x="8.75" y="2.75" width="6.5" height="6.5" fill="var(--m-surface)" stroke="var(--m-ink2)" stroke-width="1.5" />
    </Swatch>
  );
}

function HazardItem({ kind, severe }: { kind: HazardKind; severe: boolean }) {
  const tone = hazardTone(kind, false);
  return (
    <li>
      <SurfaceSwatch surface="paved" color={TONE_VAR[tone]} />
      {severe && <SurfaceSwatch surface="paved" color={TONE_VAR.severe} />}
      {hazardNameLower(kind)}
    </li>
  );
}

interface Props {
  facts: LegendFacts;
  /** The trip has fuel stations and the detail map is shown. */
  fuel: boolean;
}

export function Legend({ facts, fuel }: Props) {
  return (
    <ul class="map-key" aria-label="Газрын зургийн тайлбар">
      {facts.surfaces.map((s) => (
        <li key={s}>
          <SurfaceSwatch surface={s} />
          {SURFACE_TEXT[s]}
        </li>
      ))}
      {facts.dark && (
        <li>
          <DarkSwatch />
          харанхуй
        </li>
      )}
      {facts.hazards.map((h) => (
        <HazardItem key={h.kind} kind={h.kind} severe={h.severe} />
      ))}
      {fuel && (
        <li>
          <FuelSwatch />
          ШТС
        </li>
      )}
    </ul>
  );
}
