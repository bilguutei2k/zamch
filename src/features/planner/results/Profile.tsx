/**
 * «Өндөр ба температур»: two small charts on one distance axis. Above, the
 * ground height at the forecast points (Open-Meteo's elevation model), passes
 * marked. Below, the air temperature you meet at each place when you pass it,
 * computed the way the plan computes it, with the extreme-cold threshold.
 * A written summary and a table follow.
 */

import type { Forecast, Route, TripPlan } from '../../../contracts';
import { HAZARD_THRESHOLDS, type PlannedTrip } from '../../../forecast';
import { formatElevation, formatInt, formatKm, formatTemp } from '../../../lib/format';
import { sortedCopy } from '../../../ui/sort';
import type { ForecastState } from '../controller';
import { forecastWindow, profilePoints, sampleSpacingKm, tempAlong, type TempSample } from './logic';
import { useChartBox } from './marks';
import { etaText } from './when';

const PLOT_H = 76;
const RIGHT = 8;
/** Advance of an average label character relative to the font size. */
const CHAR_EM = 0.58;

function niceStep(range: number, target: number): number {
  const raw = range / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
}

function ticks(min: number, max: number, step: number): number[] {
  const out: number[] = [];
  for (let v = min; v <= max + 1e-6; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

export function Profile({ forecast, route, plan, now }: { forecast: ForecastState; route: Route; plan: TripPlan; now: number }) {
  return (
    <section class="sec profile" aria-labelledby="prof-h">
      <h2 id="prof-h">Өндөр ба температур</h2>
      {forecast.status === 'ok' ? (
        <ProfileChart forecast={forecast.forecast} route={route} plan={plan} now={now} />
      ) : forecast.status === 'error' ? (
        <p class="meta">Өндөр, температурыг урьдчилсан мэдээтэй хамт авдаг тул одоогоор харуулах боломжгүй.</p>
      ) : (
        <p class="meta profile__pending">Урьдчилсан мэдээ ирмэгц өндөр, температурыг зураглана.</p>
      )}
    </section>
  );
}

function ProfileChart({ forecast, route, plan, now }: { forecast: Forecast; route: Route; plan: TripPlan; now: number }) {
  const [ref, width, font] = useChartBox<HTMLDivElement>(328);
  const pts = profilePoints(forecast.points, route, plan.departure, plan.speedFactor);
  const temps = tempAlong(forecast.points, route, plan.departure, plan.speedFactor, forecastWindow(forecast));
  if (pts.length < 2) {
    return <p class="meta">Зам богино тул өндрийн зураглал хийх цэг хүрэлцэхгүй.</p>;
  }
  const total = route.distanceM || 1;
  const charW = font * CHAR_EM;
  const lineH = Math.ceil(font * 1.35);
  const left = Math.ceil(charW * 5) + 8;
  const w = Math.max(200, width);
  const iw = w - left - RIGHT;
  const x = (d: number) => left + (Math.min(Math.max(d, 0), total) / total) * iw;

  /* Distance ticks, shared by both panels. */
  const kmStep = niceStep(total / 1000, w < 400 ? 3 : 5);
  const endLabel = formatKm(total);
  const xTicks = ticks(0, total / 1000, kmStep).filter((k) => x(k * 1000) + (String(k).length * charW) / 2 < x(total) - endLabel.length * charW - 6);

  /* Elevation panel. */
  const elevs = pts.map((p) => p.elevation);
  let eMin = Math.min(...elevs);
  let eMax = Math.max(...elevs);
  const eStep = niceStep(Math.max(200, eMax - eMin), 2);
  eMin = Math.floor(eMin / eStep) * eStep;
  eMax = Math.ceil(eMax / eStep) * eStep;
  if (eMax === eMin) eMax = eMin + eStep;
  const elevAt = (d: number) => {
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].distM >= d) {
        const a = pts[i - 1];
        const b = pts[i];
        const f = b.distM > a.distM ? (d - a.distM) / (b.distM - a.distM) : 0;
        return a.elevation + (b.elevation - a.elevation) * f;
      }
    }
    return pts[pts.length - 1].elevation;
  };

  // Pass labels in their own band above the plot, kept inside it, the highest pass first. A label
  // that collides goes to a second row; one that fits nowhere keeps its tick (the text lists all passes).
  const passes = plan.stops.filter((s) => s.kind === 'pass');
  const labels = new Map<number, { x: number; row: number }>();
  const taken: [number, number][][] = [[], []];
  const row0Ticks: number[] = [];
  for (const c of sortedCopy(
    passes.map((s, i) => ({ i, px: x(s.distM), w: s.label.length * charW, ele: s.place?.ele ?? elevAt(s.distM) })),
    (a, b) => b.ele - a.ele,
  )) {
    const lx = Math.min(Math.max(c.px - c.w / 2, left), left + iw - c.w);
    if (lx < left - 0.5) continue;
    const free = (r: number) => !taken[r].some(([l, rr]) => lx < rr + 8 && lx + c.w > l - 8);
    // A first-row tick runs down through the second row: it must not cross a label there.
    const crosses = (px: number, r: number) => taken[r].some(([l, rr]) => px > l - 4 && px < rr + 4);
    const row = free(0) && !crosses(c.px, 1) ? 0 : free(1) && !row0Ticks.some((px) => px > lx - 4 && px < lx + c.w + 4) ? 1 : -1;
    if (row < 0) continue;
    taken[row].push([lx, lx + c.w]);
    if (row === 0) row0Ticks.push(c.px);
    labels.set(c.i, { x: lx + c.w / 2, row });
  }
  const passRows = taken[1].length ? 2 : taken[0].length ? 1 : 0;
  const passBand = passRows * lineH + 4;
  const eTop = passBand;
  const eH = eTop + PLOT_H + 2;
  const ye = (e: number) => eTop + PLOT_H - ((e - eMin) / (eMax - eMin)) * PLOT_H;
  const area =
    `M${x(pts[0].distM)},${eTop + PLOT_H} ` +
    pts.map((p) => `L${x(p.distM).toFixed(1)},${ye(p.elevation).toFixed(1)}`).join(' ') +
    ` L${x(pts[pts.length - 1].distM)},${eTop + PLOT_H} Z`;
  const ridge = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.distM).toFixed(1)},${ye(p.elevation).toFixed(1)}`).join(' ');

  /* Temperature panel. */
  const coldC = HAZARD_THRESHOLDS.cold.tempC;
  const known = temps.filter((t): t is TempSample & { temp: number } => t.temp !== null);
  let tMin = known.length ? Math.min(...known.map((t) => t.temp)) : -10;
  let tMax = known.length ? Math.max(...known.map((t) => t.temp)) : 0;
  const showCold = known.length > 0 && tMin <= coldC + 8;
  if (showCold) tMin = Math.min(tMin, coldC);
  const tStep = niceStep(Math.max(10, tMax - tMin), 3);
  tMin = Math.floor(tMin / tStep) * tStep;
  tMax = Math.ceil(tMax / tStep) * tStep;
  if (tMax === tMin) tMax = tMin + tStep;
  const tTop = Math.ceil(lineH / 2);
  const tH = tTop + PLOT_H + lineH + 8;
  const yt = (t: number) => tTop + PLOT_H - ((t - tMin) / (tMax - tMin)) * PLOT_H;
  const tTicks = ticks(tMin, tMax, tStep).filter((t) => !showCold || Math.abs(yt(t) - yt(coldC)) >= lineH);

  // The line, broken where the forecast does not reach; below the threshold drawn again in the cold colour.
  const path = (pred: (t: number) => boolean) => {
    let d = '';
    let open = false;
    for (const s of temps) {
      if (s.temp === null || !pred(s.temp)) {
        open = false;
        continue;
      }
      d += `${open ? 'L' : 'M'}${x(s.distM).toFixed(1)},${yt(s.temp).toFixed(1)}`;
      open = true;
    }
    return d;
  };
  const tempPath = path(() => true);
  const coldPath = showCold ? path((t) => t <= coldC) : '';

  const highest = pts.reduce((a, b) => (b.elevation > a.elevation ? b : a));
  // The plan's own coldest moment (planTrip also checks the stops), so this sentence and the summary agree.
  const planned = (plan as Partial<PlannedTrip>).coldest;
  const coldest = planned
    ? { temp: planned.value, distM: planned.distM, eta: planned.time }
    : known.length
      ? known.reduce((a, b) => (b.temp < a.temp ? b : a))
      : null;
  const warmest = known.length ? known.reduce((a, b) => (b.temp > a.temp ? b : a)) : null;
  const spacing = sampleSpacingKm(forecast.points);
  const when = (t: number) => etaText(t, plan.departure, now);

  return (
    <>
      <div ref={ref} class="profile__figure">
        <p class="chart__title" aria-hidden="true">
          Газрын өндөр, м
        </p>
        <svg width={w} height={eH} viewBox={`0 0 ${w} ${eH}`} aria-hidden="true" focusable="false">
          {ticks(eMin, eMax, eStep).map((e) => (
            <g key={`e${e}`}>
              <line x1={left} x2={left + iw} y1={ye(e)} y2={ye(e)} class="chart__grid" />
              <text x={left - 6} y={ye(e) + font * 0.35} text-anchor="end" class="chart__axis">
                {formatInt(e)}
              </text>
            </g>
          ))}
          <path d={area} class="profile__terrain" />
          <path d={ridge} class="profile__ridge" />
          {passes.map((s, i) => {
            const px = x(s.distM);
            const l = labels.get(i);
            // The tick reaches up to its own label's row.
            const top = l ? l.row * lineH + lineH + 2 : eTop - 2;
            return (
              <g key={`p${i}`}>
                <line x1={px} x2={px} y1={ye(elevAt(s.distM))} y2={top} class="profile__pass" />
                {l && (
                  <text x={l.x} y={l.row * lineH + font} text-anchor="middle" class="chart__label">
                    {s.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        <p class="chart__title" aria-hidden="true">
          Замд таарах агаарын температур
        </p>
        <svg width={w} height={tH} viewBox={`0 0 ${w} ${tH}`} aria-hidden="true" focusable="false">
          {tTicks.map((t) => (
            <g key={`t${t}`}>
              <line x1={left} x2={left + iw} y1={yt(t)} y2={yt(t)} class="chart__grid" />
              <text x={left - 6} y={yt(t) + font * 0.35} text-anchor="end" class="chart__axis">
                {formatTemp(t)}
              </text>
            </g>
          ))}
          {showCold && (
            <g>
              <line x1={left} x2={left + iw} y1={yt(coldC)} y2={yt(coldC)} class="profile__cold" />
              <text x={left - 6} y={yt(coldC) + font * 0.35} text-anchor="end" class="chart__axis chart__axis--cold">
                {formatTemp(coldC)}
              </text>
              <text x={left + iw - 2} y={yt(coldC) - 4} text-anchor="end" class="chart__label chart__label--cold">
                хэт хүйтэн
              </text>
            </g>
          )}
          <path d={tempPath} class="profile__temp" />
          {coldPath && <path d={coldPath} class="profile__temp profile__temp--cold" />}
          <line x1={left} x2={left + iw} y1={tTop + PLOT_H} y2={tTop + PLOT_H} class="chart__base" />
          {xTicks.map((k) => (
            <g key={`x${k}`}>
              <line x1={x(k * 1000)} x2={x(k * 1000)} y1={tTop + PLOT_H} y2={tTop + PLOT_H + 4} class="chart__base" />
              <text x={x(k * 1000)} y={tTop + PLOT_H + 4 + font} text-anchor={k === 0 ? 'start' : 'middle'} class="chart__axis">
                {k}
              </text>
            </g>
          ))}
          <line x1={x(total)} x2={x(total)} y1={tTop + PLOT_H} y2={tTop + PLOT_H + 4} class="chart__base" />
          <text x={x(total)} y={tTop + PLOT_H + 4 + font} text-anchor="end" class="chart__axis">
            {endLabel}
          </text>
        </svg>
      </div>
      <div class="profile__text">
        <p>
          Шалгасан цэгүүдээс хамгийн өндөр нь ойролцоогоор {formatElevation(Math.round(highest.elevation / 10) * 10)},{' '}
          {formatKm(highest.distM)} орчимд.
          {passes.length > 0 && (
            <>
              {' '}
              Замд таарах даваанууд:{' '}
              {passes
                .map((s) => {
                  const ele = typeof s.place?.ele === 'number' ? `, ${formatElevation(s.place.ele)}` : '';
                  return `${s.label} (${formatKm(s.distM)}${ele})`;
                })
                .join(', ')}
              .
            </>
          )}
          {coldest && warmest && (
            <>
              {' '}
              Замд хамгийн хүйтэн нь {formatTemp(coldest.temp)} ({formatKm(coldest.distM)}, {when(coldest.eta)}), хамгийн
              дулаан нь {formatTemp(warmest.temp)} ({formatKm(warmest.distM)}, {when(warmest.eta)}).
            </>
          )}
        </p>
        <p class="meta">
          Газрын өндрийг Open-Meteo-гийн 90 м-ийн нарийвчлалтай өндрийн загвараас замын дагуу
          {spacing ? ` ойролцоогоор ${spacing} км тутамд` : ''} авсан. Цэгүүдийн хоорондох даваа, хөндий зураглалд
          харагдахгүй байж болно. Температурыг цэг бүрийн урьдчилсан мэдээнээс тухайн газраар өнгөрөх цагт нь
          тооцоолсон.
        </p>
        <details class="profile__table">
          <summary>Хүснэгтээр харах</summary>
          <table>
            <thead>
              <tr>
                <th scope="col">Зай</th>
                <th scope="col">Өндөр</th>
                <th scope="col">Цаг</th>
                <th scope="col">Температур</th>
              </tr>
            </thead>
            <tbody>
              {pts.map((p, i) => (
                <tr key={i}>
                  <td class="num">{formatKm(p.distM)}</td>
                  <td class="num">{formatElevation(p.elevation)}</td>
                  <td class="num">{when(p.eta)}</td>
                  <td class="num">{p.temp === null ? '—' : formatTemp(p.temp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>
    </>
  );
}
