/**
 * The map's key: only what is drawn on the map at the moment, with swatches
 * drawn the same way as the map draws them (and as the trip strip's legend).
 */

import type { ComponentChildren, Ref } from 'preact';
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

function DarkSwatch() {
  return (
    <Swatch>
      <line x1="1" x2="23" y1="6" y2="6" stroke="var(--m-night)" stroke-width="11" stroke-dasharray="2.4 3.4" />
      <line x1="2.5" x2="21.5" y1="6" y2="6" stroke="var(--m-paper)" stroke-width="5" />
      <line x1="2.5" x2="21.5" y1="6" y2="6" stroke="var(--m-ink)" stroke-width="3" stroke-linecap="round" />
    </Swatch>
  );
}

function FuelSwatch() {
  return (
    <Swatch>
      <rect x="8.5" y="2.5" width="7" height="7" fill="var(--m-ink)" stroke="var(--m-paper)" stroke-width="1.5" paint-order="stroke" />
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

export function Legend({ facts, fuel, legendRef }: { facts: LegendFacts; fuel: boolean; legendRef?: Ref<HTMLUListElement> }) {
  return (
    <ul class="map-key" ref={legendRef} aria-label="Газрын зургийн тайлбар">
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
