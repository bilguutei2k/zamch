/**
 * The map's key, in the strip under the map (never over it): only what the
 * map draws, with swatches drawn the same way as the map draws them (and as
 * the trip strip's legend).
 *
 * Two marks of the detail map appear only from some zoom on: the small rings
 * of towns, villages and passes (STOP_RINGS_MINZOOM) and fuel stations
 * (FUEL_MINZOOM). Their entries are listed only while they are drawn; below
 * that zoom the entry keeps its place in the strip but is not shown (nor
 * read out), so the strip, and the map above it, keeps its height when a
 * pinch crosses that zoom.
 */

import type { ComponentChildren } from 'preact';
import type { HazardKind, Surface } from '../contracts';
import { hazardNameLower, hazardTone } from '../lib/format';
import type { LegendFacts } from './data';
import { FUEL_MINZOOM, STOP_RINGS_MINZOOM } from './fit';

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

/** Darkness: the neutral band under the route's paper casing, the line on top, all on one centre line. */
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

/** A town, village or pass on the way: a small open ring, as on the route. */
function RingSwatch() {
  return (
    <Swatch>
      <circle cx="12" cy="6" r="3.25" fill="var(--m-paper)" stroke="var(--m-ink)" stroke-width="1.5" />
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

/** An entry for a mark drawn only from some zoom on: kept in place but hidden below it. */
function ZoomItem({ shown, children }: { shown: boolean; children: ComponentChildren }) {
  return (
    <li class={shown ? undefined : 'map-key__held'} aria-hidden={shown ? undefined : 'true'}>
      {children}
    </li>
  );
}

/** What the small rings stand for on this trip. */
export function ringsText(rings: { settlement: boolean; pass: boolean }): string {
  if (rings.settlement && rings.pass) return 'суурин газар, даваа';
  return rings.pass ? 'даваа' : 'суурин газар';
}

export interface DetailKey {
  /** The detail map's zoom after its last move. */
  zoom: number;
  /** The trip has fuel stations on the route. */
  fuel: boolean;
  /** The trip passes towns, villages or passes (small rings), or null. */
  rings: { settlement: boolean; pass: boolean } | null;
}

interface Props {
  facts: LegendFacts;
  /** Given while the detail map is shown (the overview draws neither rings nor stations). */
  detail?: DetailKey | null;
}

export function Legend({ facts, detail }: Props) {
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
      {detail?.rings && (
        <ZoomItem shown={detail.zoom >= STOP_RINGS_MINZOOM}>
          <RingSwatch />
          {ringsText(detail.rings)}
        </ZoomItem>
      )}
      {detail?.fuel && (
        <ZoomItem shown={detail.zoom >= FUEL_MINZOOM}>
          <FuelSwatch />
          ШТС
        </ZoomItem>
      )}
    </ul>
  );
}
