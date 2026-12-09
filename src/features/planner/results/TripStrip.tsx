/**
 * The trip strip: the trip as a bar its own length (distance). The road is
 * drawn solid where paved, dashed where unpaved and dotted where the surface
 * is unknown (the key is in the summary and on the map); below it one lane
 * per condition: darkness (hatched), then each kind of weather hazard. The
 * same information follows as text, the road surface included.
 *
 * Side by side with the map, pointing at a stretch (or focusing its line in
 * the text) marks it on the route.
 */

import type { HazardKind, Route, Surface, TripPlan } from '../../../contracts';
import type { ForecastState } from '../controller';
import { HAZARD_ORDER } from '../../../forecast';
import { formatKmRange, formatTime, hazardName, hazardNameLower, hazardPeak, hazardTone } from '../../../lib/format';
import { sortedCopy } from '../../../ui/sort';
import { mergeSpans, surfaceShares, type Coverage } from './logic';
import { linkAttrs, useLinkGroup, useLinked } from './link';
import { HatchDefs, SURFACE_DASH, Swatch, surfacesPresent, useChartBox } from './marks';
import { etaText, keepRanges, timeRangeText } from './when';

const PAD = 2;
const ROAD_Y = 12;
const LANE_TOP = 26;
const LANE_H = 10;
const LANE_GAP = 6;
/** Advance of an average label character relative to the font size (IBM Plex Sans). */
const CHAR_EM = 0.56;
/** A stretch narrower than this is drawn as part of its neighbour. */
const MIN_RUN_PX = 2;
/**
 * In the text, a surface stretch shorter than this (or than a fortieth of a
 * short trip) is part of its neighbour.
 */
const MIN_RUN_TEXT_M = 1000;

/** A stretch shorter than this share of the bar is drawn at least MIN_DRAWN_PX long, so it is seen. */
const SHORT_SHARE = 0.02;
const MIN_DRAWN_PX = 6;

/** The surface row's values, all adjectives: its key already says «Хучилт», so the word is not repeated. */
const SURFACE_VALUE: Record<Surface, string> = {
  paved: 'хатуу хучилттай',
  unpaved: 'шороон',
  unknown: 'тодорхойгүй',
};

const TONE_VAR = { cold: 'var(--cold)', caution: 'var(--caution)', severe: 'var(--severe)' };

/**
 * Where a stretch is drawn on the bar: as it is, or, when it is under
 * SHORT_SHARE of the bar, MIN_DRAWN_PX long around its middle (inside the bar).
 */
export function drawnSpan(x0: number, x1: number, barFrom: number, barTo: number): [number, number] {
  const w = x1 - x0;
  if (w >= MIN_DRAWN_PX || w >= SHORT_SHARE * (barTo - barFrom)) return [x0, x1];
  const mid = Math.min(Math.max((x0 + x1) / 2, barFrom + MIN_DRAWN_PX / 2), barTo - MIN_DRAWN_PX / 2);
  return [mid - MIN_DRAWN_PX / 2, mid + MIN_DRAWN_PX / 2];
}

interface Run {
  from: number;
  to: number;
  surface: Surface;
}

/**
 * Segments joined into runs of one surface. A run shorter than minM becomes
 * part of the longer run beside it, shortest first, so a few metres of dirt at
 * a gate do not turn the city streets after them into «шороон зам».
 */
export function surfaceRuns(route: Pick<Route, 'segments' | 'cumDistM'>, minM: number): Run[] {
  const runs: Run[] = [];
  for (const s of route.segments) {
    const from = route.cumDistM[s.startIdx];
    const to = route.cumDistM[s.endIdx];
    if (!(to > from)) continue;
    const last = runs[runs.length - 1];
    if (last && last.surface === s.surface) last.to = to;
    else runs.push({ from, to, surface: s.surface });
  }
  const len = (r: Run) => r.to - r.from;
  while (runs.length > 1) {
    let k = -1;
    for (let i = 0; i < runs.length; i++) {
      if (len(runs[i]) < minM && (k < 0 || len(runs[i]) < len(runs[k]))) k = i;
    }
    if (k < 0) break;
    const prev = runs[k - 1];
    const next = runs[k + 1];
    const into = !prev ? next : !next ? prev : len(prev) >= len(next) ? prev : next;
    into.from = Math.min(into.from, runs[k].from);
    into.to = Math.max(into.to, runs[k].to);
    runs.splice(k, 1);
    // The runs on either side may now be one surface.
    if (prev && next && prev.surface === next.surface) {
      prev.to = next.to;
      runs.splice(k, 1);
    }
  }
  return runs;
}

interface StripProps {
  plan: TripPlan;
  route: Route;
  forecast: ForecastState['status'];
  coverage: Coverage;
  now: number;
}

export function TripStrip({ plan, route, forecast, coverage, now }: StripProps) {
  const [ref, width, font] = useChartBox<HTMLDivElement>(328);
  const linked = useLinked();
  const figure = useLinkGroup<HTMLDivElement>(linked);
  const total = route.distanceM || 1;
  const inner = Math.max(10, width - PAD * 2);
  const x = (d: number) => PAD + (Math.min(Math.max(d, 0), total) / total) * inner;
  const charW = font * CHAR_EM;

  const kinds: HazardKind[] = [];
  for (const k of ['dark', ...HAZARD_ORDER.filter((h) => h !== 'dark')] as HazardKind[]) {
    if (plan.spans.some((s) => s.kind === k)) kinds.push(k);
  }
  const labelsTop = LANE_TOP + kinds.length * (LANE_H + LANE_GAP) + 4;
  const height = labelsTop + Math.ceil(font * 1.35) + 2;

  // Main stops to label: ends, capital and aimag centres, passes; greedy left to right.
  // Only labelled stops get a tick, so every tick has a name.
  const main = plan.stops.filter(
    (s) =>
      s.kind === 'start' ||
      s.kind === 'end' ||
      s.kind === 'pass' ||
      (s.kind === 'place' && (s.place?.kind === 'aimag' || s.place?.kind === 'capital')),
  );
  const placed: { x: number; anchor: 'start' | 'middle' | 'end'; label: string }[] = [];
  const endStop = main.find((s) => s.kind === 'end');
  const endW = endStop ? endStop.label.length * charW : 0;
  let right = -Infinity;
  for (const s of main) {
    const w = s.label.length * charW;
    const tx = x(s.distM);
    let anchor: 'start' | 'middle' | 'end' = 'middle';
    let left = tx - w / 2;
    if (s.kind === 'start') {
      anchor = 'start';
      left = tx;
    } else if (s.kind === 'end') {
      anchor = 'end';
      left = tx - w;
    }
    const rightEdge = left + w;
    const clashesEnd = s.kind !== 'end' && rightEdge + 8 > x(total) - endW;
    if (left < right + 8 || left < 0 || rightEdge > width || clashesEnd) continue;
    placed.push({ x: tx, anchor, label: s.label });
    right = rightEdge;
  }

  const runs = surfaceRuns(route, (MIN_RUN_PX / inner) * total);
  const drawn = (runs.length ? runs : [{ from: 0, to: total, surface: 'unknown' as Surface }]).map((r) => {
    const [x1, x2] = drawnSpan(x(r.from), x(r.to), x(0), x(total));
    return { ...r, x1, x2, widened: x2 - x1 > x(r.to) - x(r.from) + 0.5 };
  });
  // A widened stretch is drawn over its neighbours, on a paper gap so the neighbour's line does not show through.
  const order = [...drawn.filter((r) => !r.widened), ...drawn.filter((r) => r.widened)];
  const hatchId = 'strip-hatch';

  return (
    <section class="sec strip" aria-labelledby="strip-h">
      <h2 id="strip-h">Замын зураглал</h2>
      <div class="strip__times num" aria-hidden="true">
        <span>{formatTime(plan.departure)}</span>
        <span>{etaText(plan.arrival, plan.departure, now, true)}</span>
      </div>
      <div ref={ref} class={`strip__figure${linked ? ' is-linked' : ''}`} {...figure.props}>
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
          <HatchDefs id={hatchId} />
          {/* Pointer targets for the road's stretches, taller than the line itself. */}
          {linked &&
            runs.map((r, i) => (
              <rect
                key={`h${i}`}
                x={x(r.from)}
                y={ROAD_Y - 8}
                width={Math.max(1, x(r.to) - x(r.from))}
                height={16}
                class="strip__hit"
                {...linkAttrs({ fromM: r.from, toM: r.to })}
              />
            ))}
          {placed.map((p, i) => (
            <line key={`t${i}`} x1={p.x} x2={p.x} y1={ROAD_Y - 7} y2={ROAD_Y + 7} class="strip__tick" />
          ))}
          {order.map((r) => (
            <g key={`r${r.from}`}>
              {r.widened && <line x1={r.x1 - 1} x2={r.x2 + 1} y1={ROAD_Y} y2={ROAD_Y} class="strip__gap" />}
              <line
                x1={r.x1}
                x2={r.x2}
                y1={ROAD_Y}
                y2={ROAD_Y}
                class={`strip__road surf-line surf-line--${r.surface}`}
                stroke-dasharray={SURFACE_DASH[r.surface]}
              />
            </g>
          ))}
          {kinds.map((k, li) => {
            const y = LANE_TOP + li * (LANE_H + LANE_GAP);
            return (
              <g key={k}>
                <line x1={x(0)} x2={x(total)} y1={y + LANE_H / 2} y2={y + LANE_H / 2} class="strip__lane" />
                {plan.spans
                  .filter((s) => s.kind === k)
                  .map((s, i) => {
                    const tone = hazardTone(s.kind, s.severe);
                    const [x1, x2] = drawnSpan(x(s.fromDistM), x(s.toDistM), x(0), x(total));
                    return (
                      <rect
                        key={i}
                        x={x1}
                        y={y}
                        width={Math.max(2, x2 - x1)}
                        height={LANE_H}
                        rx={2}
                        fill={tone === 'dark' ? `url(#${hatchId})` : TONE_VAR[tone]}
                        class={`strip__span${tone === 'dark' ? ' hatch-edge' : ''}`}
                        {...(linked ? linkAttrs({ fromM: s.fromDistM, toM: s.toDistM }) : {})}
                      />
                    );
                  })}
              </g>
            );
          })}
          {placed.map((p, i) => (
            <text key={`l${i}`} x={p.x} y={labelsTop + font} text-anchor={p.anchor} class="strip__label">
              {p.label}
            </text>
          ))}
        </svg>
      </div>

      {kinds.length > 0 && (
        <ul class="strip__legend" aria-hidden="true">
          {kinds.map((k) => {
          const severe = plan.spans.some((s) => s.kind === k && s.severe);
          const mild = plan.spans.some((s) => s.kind === k && !s.severe);
          return (
            <li key={k}>
              {(mild || k === 'dark') && <Swatch tone={hazardTone(k, false)} />}
              {severe && k !== 'dark' && <Swatch tone="severe" />}
              {hazardNameLower(k)}
            </li>
          );
          })}
        </ul>
      )}

      <StripText plan={plan} route={route} forecast={forecast} coverage={coverage} now={now} />
    </section>
  );
}

/** Kilometres a list of ranges adds up to as printed («130–158 км» is 28). */
const printedKm = (runs: readonly Run[]) =>
  runs.reduce((n, r) => n + Math.round(r.to / 1000) - Math.round(r.from / 1000), 0);

/** Metres of one surface inside the listed stretches (a stretch may hold short pieces of another surface). */
export function surfaceInRuns(route: Pick<Route, 'segments' | 'cumDistM'>, surface: Surface, runs: readonly Run[]): number {
  let m = 0;
  for (const s of route.segments) {
    if (s.surface !== surface) continue;
    const a = route.cumDistM[s.startIdx];
    const b = route.cumDistM[s.endIdx];
    for (const r of runs) m += Math.max(0, Math.min(b, r.to) - Math.max(a, r.from));
  }
  return m;
}

/**
 * What follows a surface's listed stretches: nothing when they are all of
 * it, else the summary's figure with what makes up the rest, «бусад богино
 * хэсгүүдтэй нийлээд 29 км», so a reader never subtracts the ranges and
 * finds a different number. Only when the short pieces elsewhere come to
 * half a kilometre or more and the figure is more than the ranges print;
 * otherwise the difference is rounding and no total is printed.
 */
export function surfaceRest(
  route: Pick<Route, 'segments' | 'cumDistM' | 'surfaceM'>,
  surface: Surface,
  runs: readonly Run[],
  km: number | null,
): boolean {
  if (runs.length === 0 || km === null) return false;
  const elsewhere = route.surfaceM[surface] - surfaceInRuns(route, surface, runs);
  return elsewhere >= 500 && km > printedKm(runs);
}

/** The line under the strip when nothing is marked on it: no darkness, no weather condition. */
function noneText(forecast: ForecastState['status'], cov: Coverage): string {
  if (forecast === 'error') return 'Харанхуйд явахгүй. Урьдчилсан мэдээ татагдаагүй тул цаг агаарыг харуулахгүй.';
  if (forecast !== 'ok') return 'Харанхуйд явахгүй. Цаг агаарыг урьдчилсан мэдээ ирсний дараа нэмнэ.';
  if (cov.state === 'none') return 'Харанхуйд явахгүй. Энэ аяллыг урьдчилсан мэдээ хамрахгүй тул цаг агаарыг харуулахгүй.';
  if (cov.state === 'partial')
    return 'Харанхуйд явахгүй. Урьдчилсан мэдээ хамрах хэсэгт цаг агаарын хувьд анхаарах зүйл байхгүй.';
  return 'Замд харанхуй болохгүй, цаг агаарын хувьд анхаарах зүйл байхгүй.';
}

/**
 * The strip as text: the road surface (where it is not paved), then one line
 * per condition with every stretch of it. Both keys are plain labels. Each
 * stretch is a stop of the group's keyboard link with the map. Where short
 * pieces of a surface lie outside its listed stretches, the line ends with
 * the summary's figure and says so (surfaceRest), so the two never disagree.
 */
function StripText({ plan, route, forecast, coverage, now }: StripProps) {
  const linked = useLinked();
  const group = useLinkGroup<HTMLDListElement>(linked);
  const rough = surfaceRuns(route, Math.min(MIN_RUN_TEXT_M, route.distanceM / 40)).filter((r) => r.surface !== 'paved');
  const shares = surfaceShares(route, surfacesPresent(route));
  const rows = shares
    .filter((sh) => sh.surface !== 'paved')
    .map((sh) => {
      const runs = rough.filter((r) => r.surface === sh.surface);
      const total = runs.length === 0 || surfaceRest(route, sh.surface, runs, sh.km) ? sh.text : null;
      return { surface: sh.surface, runs, total };
    });
  // A surface with no stretch long enough to list: only its total, in pieces.
  const listed = rows.filter((r) => r.runs.length > 0);
  const kinds = sortedCopy(
    [...new Set(plan.spans.map((s) => s.kind))],
    (a, b) => (a === 'dark' ? -1 : b === 'dark' ? 1 : HAZARD_ORDER.indexOf(a) - HAZARD_ORDER.indexOf(b)),
  );
  return (
    <>
      <dl ref={group.ref} class={`strip__text${linked ? ' is-linked' : ''}`} {...group.props}>
        <div>
          <dt class="strip__key">Хучилт</dt>
          <dd>
            {rows.length === 0 && 'бүхэлдээ хатуу хучилттай'}
            {rows.length > 0 && listed.length === 0 && 'ихэнх нь хатуу хучилттай; '}
            {rows.map((row, i) => (
              <span key={row.surface}>
                {SURFACE_VALUE[row.surface]}{' '}
                {row.runs.map((r, j) => (
                  <span key={r.from} class="strip__piece" {...linkAttrs({ fromM: r.from, toM: r.to })}>
                    <span class="num">{keepRanges(formatKmRange(r.from, r.to))}</span>
                    {j < row.runs.length - 1 ? ', ' : ''}
                  </span>
                ))}
                {row.total &&
                  (row.runs.length > 0 ? (
                    <>
                      , бусад богино хэсгүүдтэй нийлээд <span class="num">{row.total}</span>
                    </>
                  ) : (
                    <>
                      нийт <span class="num">{row.total}</span>, хэсэг хэсгээр
                    </>
                  ))}
                {i < rows.length - 1 ? '; ' : ''}
              </span>
            ))}
          </dd>
        </div>
        {kinds.map((k) => {
          const spans = sortedCopy(
            plan.spans.filter((s) => s.kind === k),
            (a, b) => a.fromDistM - b.fromDistM,
          );
          const whole = mergeSpans(spans)[0];
          const severe = spans.some((s) => s.severe);
          const peak = hazardPeak(k, whole.peak);
          return (
            <div key={k}>
              <dt class="strip__key" {...linkAttrs({ fromM: whole.fromDistM, toM: whole.toDistM })}>
                {hazardName(k, severe)}
              </dt>
              <dd>
                {spans.map((s, i) => (
                  <span key={i} class="strip__piece" {...linkAttrs({ fromM: s.fromDistM, toM: s.toDistM })}>
                    <span class="num">{keepRanges(formatKmRange(s.fromDistM, s.toDistM))}</span>,{' '}
                    <TimeRange text={keepRanges(timeRangeText(s.fromTime, s.toTime, plan.departure, now))} />
                    {i < spans.length - 1 ? '; ' : ''}
                  </span>
                ))}
                {peak && <span class="strip__peak">{peak}</span>}
              </dd>
            </div>
          );
        })}
      </dl>
      {plan.spans.length === 0 && <p class="strip__none">{noneText(forecast, coverage)}</p>}
    </>
  );
}

/**
 * A time range kept whole on its line; one that ends on another day
 * («17:35 – маргааш 02:23») may break after its dash only, where large text
 * leaves the column too narrow for it.
 */
function TimeRange({ text }: { text: string }) {
  const parts = text.split(' – ');
  if (parts.length !== 2) return <span class="num">{text}</span>;
  return (
    <>
      <span class="num">{parts[0]} –</span> <span class="num">{parts[1]}</span>
    </>
  );
}
