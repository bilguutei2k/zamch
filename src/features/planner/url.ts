/**
 * Plan inputs live in the URL so a plan can be shared as a link and back /
 * forward work: #/?a=<placeId|lat,lon>&b=<placeId|lat,lon>&t=<unix>&p=fastest|paved
 */

import type { Profile } from '../../contracts';

export type EndpointRef = { kind: 'place'; id: string } | { kind: 'point'; lat: number; lon: number };

export interface PlanInputs {
  a: EndpointRef | null;
  b: EndpointRef | null;
  /** Departure, unix seconds; null = the default (next whole hour). */
  t: number | null;
  p: Profile;
}

export const EMPTY_INPUTS: PlanInputs = { a: null, b: null, t: null, p: 'fastest' };

/** Coordinates in links are rounded to 4 decimals (about 10 m). */
const COORD_DECIMALS = 4;

const POINT_RE = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/;
const ID_RE = /^[A-Za-z0-9_:-]{1,40}$/;

export function parseRef(raw: string | null): EndpointRef | null {
  if (!raw) return null;
  const s = raw.trim();
  const m = POINT_RE.exec(s);
  if (m) {
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { kind: 'point', lat, lon };
    }
    return null;
  }
  return ID_RE.test(s) ? { kind: 'place', id: s } : null;
}

export function pointRef(lat: number, lon: number): EndpointRef {
  const f = 10 ** COORD_DECIMALS;
  return { kind: 'point', lat: Math.round(lat * f) / f, lon: Math.round(lon * f) / f };
}

export function refToParam(ref: EndpointRef): string {
  if (ref.kind === 'place') return ref.id;
  return `${ref.lat.toFixed(COORD_DECIMALS).replace(/\.?0+$/, '')},${ref.lon
    .toFixed(COORD_DECIMALS)
    .replace(/\.?0+$/, '')}`;
}

export function refKey(ref: EndpointRef | null): string {
  return ref ? refToParam(ref) : '';
}

export function sameRef(x: EndpointRef | null, y: EndpointRef | null): boolean {
  return refKey(x) === refKey(y);
}

/** Departures must be plausible unix seconds (2020..2100). */
function parseTime(raw: string | null): number | null {
  if (!raw || !/^\d{9,11}$/.test(raw)) return null;
  const t = Number(raw);
  return t > 1_577_836_800 && t < 4_102_444_800 ? t : null;
}

export function parsePlanParams(params: URLSearchParams): PlanInputs {
  return {
    a: parseRef(params.get('a')),
    b: parseRef(params.get('b')),
    t: parseTime(params.get('t')),
    p: params.get('p') === 'paved' ? 'paved' : 'fastest',
  };
}

/** Parameters in a stable order. The default profile is left out to keep links short. */
export function planParams(inputs: PlanInputs): URLSearchParams {
  const out = new URLSearchParams();
  if (inputs.a) out.set('a', refToParam(inputs.a));
  if (inputs.b) out.set('b', refToParam(inputs.b));
  if (inputs.t !== null) out.set('t', String(Math.round(inputs.t)));
  if (inputs.p === 'paved') out.set('p', 'paved');
  return out;
}

/** The hash for these inputs; commas stay readable in shared links. */
export function planHash(inputs: PlanInputs): string {
  const q = planParams(inputs).toString().replace(/%2C/gi, ',');
  return q ? `#/?${q}` : '#/';
}

export function sameInputs(x: PlanInputs, y: PlanInputs): boolean {
  return sameRef(x.a, y.a) && sameRef(x.b, y.b) && x.t === y.t && x.p === y.p;
}
