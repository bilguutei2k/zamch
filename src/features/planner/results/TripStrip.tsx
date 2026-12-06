/**
 * The trip strip: the trip as a bar its own length (distance), with the
 * road drawn solid where paved and dashed where not, and below it one lane
 * per condition: darkness, then each kind of weather hazard. The same
 * information follows as text.
 */

import type { HazardKind, Route, TripPlan } from '../../../contracts';
import { HAZARD_ORDER } from '../../../forecast';
import { formatKmRange, formatTime, hazardName, hazardPeak, hazardTone } from '../../../lib/format';
import { sortedCopy } from '../../../ui/sort';
import { useWidth } from '../../../ui/useWidth';
import { timeRange } from './logic';

const PAD = 1;
const ROAD_Y = 26;
const LANE_TOP = 38;
const LANE_H = 10;
const LANE_GAP = 6;
const LABEL_FONT = 12;
/** Rough advance of IBM Plex Sans at 12 px, for label collision. */
const CHAR_W = 6.6;

const TONE_VAR = { dark: 'var(--night)', cold: 'var(--cold)', caution: 'var(--caution)', severe: 'var(--severe)' };

export function TripStrip({ plan, route, forecastOk }: { plan: TripPlan; route: Route; forecastOk: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>(328);
  const total = route.distanceM || 1;
  const inner = Math.max(10, width - PAD * 2);
  const x = (d: number) => PAD + (Math.min(Math.max(d, 0), total) / total) * inner;

  const kinds: HazardKind[] = [];
  for (const k of ['dark', ...HAZARD_ORDER.filter((h) => h !== 'dark')] as HazardKind[]) {
    if (plan.spans.some((s) => s.kind === k)) kinds.push(k);
  }
  const labelsY = LANE_TOP + kinds.length * (LANE_H + LANE_GAP) + 10;
  const height = labelsY + LABEL_FONT + 4;

  // Main stops to label: ends, capital and aimag centres, passes; greedy left to right.
  const main = plan.stops.filter(
    (s) =>
      s.kind === 'start' ||
      s.kind === 'end' ||
      s.kind === 'pass' ||
      (s.kind === 'place' && (s.place?.kind === 'aimag' || s.place?.kind === 'capital')),
  );
  const placed: { x: number; anchor: 'start' | 'middle' | 'end'; label: string; tick: number }[] = [];
  const endStop = main.find((s) => s.kind === 'end');
  const endW = endStop ? endStop.label.length * CHAR_W : 0;
  let right = -Infinity;
  for (const s of main) {
    const w = s.label.length * CHAR_W;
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
    if (left < right + 8 || left < 0 || rightEdge > width || clashesEnd) {
      placed.push({ x: tx, anchor, label: '', tick: tx });
      continue;
    }
    placed.push({ x: tx, anchor, label: s.label, tick: tx });
    right = rightEdge;
  }

  const segments = route.segments;
  return (
    <section class="sec strip" aria-labelledby="strip-h">
      <h2 id="strip-h">Замын зураглал</h2>
      <div class="strip__times num" aria-hidden="true">
        <span>{formatTime(plan.departure)}</span>
        <span>{formatTime(plan.arrival)}</span>
      </div>
      <div ref={ref} class="strip__figure">
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
          {placed.map((p, i) => (
            <line key={`t${i}`} x1={p.tick} x2={p.tick} y1={ROAD_Y - 7} y2={ROAD_Y + 7} class="strip__tick" />
          ))}
          {segments.length === 0 ? (
            <line x1={x(0)} x2={x(total)} y1={ROAD_Y} y2={ROAD_Y} class="strip__road" />
          ) : (
            segments.map((s, i) => {
              const a = route.cumDistM[s.startIdx];
              const b = route.cumDistM[s.endIdx];
              return (
                <line
                  key={i}
                  x1={x(a)}
                  x2={x(b)}
                  y1={ROAD_Y}
                  y2={ROAD_Y}
                  class={s.surface === 'unpaved' ? 'strip__road strip__road--unpaved' : 'strip__road'}
                />
              );
            })
          )}
          {kinds.map((k, li) => {
            const y = LANE_TOP + li * (LANE_H + LANE_GAP);
            return (
              <g key={k}>
                <line x1={x(0)} x2={x(total)} y1={y + LANE_H / 2} y2={y + LANE_H / 2} class="strip__lane" />
                {plan.spans
                  .filter((s) => s.kind === k)
                  .map((s, i) => (
                    <rect
                      key={i}
                      x={x(s.fromDistM)}
                      y={y}
                      width={Math.max(2, x(s.toDistM) - x(s.fromDistM))}
                      height={LANE_H}
                      rx={2}
                      fill={TONE_VAR[hazardTone(s.kind, s.severe)]}
                    />
                  ))}
              </g>
            );
          })}
          {placed.map((p, i) =>
            p.label ? (
              <text key={`l${i}`} x={p.x} y={labelsY + LABEL_FONT - 2} text-anchor={p.anchor} class="strip__label">
                {p.label}
              </text>
            ) : null,
          )}
        </svg>
      </div>

      <ul class="strip__legend" aria-hidden="true">
        <li>
          <span class="legend-line" /> хатуу хучилт
        </li>
        <li>
          <span class="legend-line legend-line--dashed" /> шороон зам
        </li>
        {kinds.map((k) => {
          const severe = plan.spans.some((s) => s.kind === k && s.severe);
          return (
            <li key={k}>
              <span class="legend-swatch" style={{ background: TONE_VAR[hazardTone(k, false)] }} />
              {severe && <span class="legend-swatch" style={{ background: TONE_VAR.severe }} />}
              {hazardName(k)}
            </li>
          );
        })}
      </ul>

      <ul class="strip__text">
        {plan.spans.length === 0 ? (
          <li>
            {forecastOk
              ? 'Замд харанхуй болон анхаарах цаг агаар таарахгүй.'
              : 'Замд харанхуй таарахгүй. Цаг агаарыг урьдчилсан мэдээ ирсний дараа нэмнэ.'}
          </li>
        ) : (
          sortedCopy(plan.spans, (a, b) => a.fromDistM - b.fromDistM).map((s, i) => {
              const peak = hazardPeak(s.kind, s.peak);
              return (
                <li key={i}>
                  <span class={`chip chip--${hazardTone(s.kind, s.severe)}`}>{hazardName(s.kind, s.severe)}</span>{' '}
                  <span class="num">{formatKmRange(s.fromDistM, s.toDistM)}</span>,{' '}
                  <span class="num">{timeRange(s.fromTime, s.toTime)}</span>
                  {peak && `, ${peak}`}
                </li>
              );
            })
        )}
      </ul>
    </section>
  );
}
