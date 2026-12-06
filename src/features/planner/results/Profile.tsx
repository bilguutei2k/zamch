/**
 * «Өндөр ба температур»: terrain height along the route (from the forecast
 * model's grid cells, so approximate) with the air temperature you will meet
 * at each point when you pass it. Passes are labelled. A written summary and
 * a table follow the chart.
 */

import type { Forecast, Route, TripPlan } from '../../../contracts';
import { HAZARD_THRESHOLDS } from '../../../forecast';
import { formatElevation, formatKm, formatTemp, formatTime } from '../../../lib/format';
import { sortedCopy } from '../../../ui/sort';
import { useWidth } from '../../../ui/useWidth';
import type { ForecastState } from '../controller';
import { profilePoints, type ProfilePoint } from './logic';

const H = 176;
const M = { top: 22, right: 38, bottom: 22, left: 46 };
/** Rough advance of a 12 px medium label character, for label collision. */
const PASS_CHAR_W = 6.8;

function niceStep(range: number, target: number): number {
  const raw = range / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
}

export function Profile({
  forecast,
  route,
  plan,
}: {
  forecast: ForecastState;
  route: Route;
  plan: TripPlan;
}) {
  return (
    <section class="sec profile" aria-labelledby="prof-h">
      <h2 id="prof-h">Өндөр ба температур</h2>
      {forecast.status === 'ok' ? (
        <ProfileChart forecast={forecast.forecast} route={route} plan={plan} />
      ) : forecast.status === 'error' ? (
        <p class="meta">Өндөр, температурыг урьдчилсан мэдээтэй хамт авдаг тул одоогоор харуулах боломжгүй.</p>
      ) : (
        <p class="meta profile__pending">Урьдчилсан мэдээ ирмэгц өндөр, температурыг зураглана.</p>
      )}
    </section>
  );
}

function ProfileChart({ forecast, route, plan }: { forecast: Forecast; route: Route; plan: TripPlan }) {
  const [ref, width] = useWidth<HTMLDivElement>(328);
  const pts = profilePoints(forecast.points, route, plan.departure, plan.speedFactor);
  if (pts.length < 2) {
    return <p class="meta">Зам богино тул өндрийн зураглал хийх цэг хүрэлцэхгүй.</p>;
  }
  const total = route.distanceM || 1;
  const w = Math.max(200, width);
  const iw = w - M.left - M.right;
  const ih = H - M.top - M.bottom;

  const elevs = pts.map((p) => p.elevation);
  let eMin = Math.min(...elevs);
  let eMax = Math.max(...elevs);
  const eStep = niceStep(Math.max(200, eMax - eMin), 3);
  eMin = Math.floor(eMin / eStep) * eStep;
  eMax = Math.ceil(eMax / eStep) * eStep;
  if (eMax === eMin) eMax = eMin + eStep;

  const temps = pts.map((p) => p.temp).filter((t): t is number => t !== null);
  let tMin = temps.length ? Math.min(...temps) : 0;
  let tMax = temps.length ? Math.max(...temps) : 0;
  const tStep = niceStep(Math.max(10, tMax - tMin), 3);
  tMin = Math.floor(tMin / tStep) * tStep;
  tMax = Math.ceil(tMax / tStep) * tStep;
  if (tMax === tMin) tMax = tMin + tStep;

  const x = (d: number) => M.left + (d / total) * iw;
  const ye = (e: number) => M.top + ih - ((e - eMin) / (eMax - eMin)) * ih;
  const yt = (t: number) => M.top + ih - ((t - tMin) / (tMax - tMin)) * ih;

  const area =
    `M${x(pts[0].distM)},${M.top + ih} ` +
    pts.map((p) => `L${x(p.distM).toFixed(1)},${ye(p.elevation).toFixed(1)}`).join(' ') +
    ` L${x(pts[pts.length - 1].distM)},${M.top + ih} Z`;
  const ridge = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.distM).toFixed(1)},${ye(p.elevation).toFixed(1)}`).join(' ');

  // Temperature as runs of known values; below the cold threshold drawn in the cold colour.
  const coldC = HAZARD_THRESHOLDS.cold.tempC;
  const tempRuns: ProfilePoint[][] = [];
  for (const p of pts) {
    if (p.temp === null) {
      tempRuns.push([]);
      continue;
    }
    if (!tempRuns.length) tempRuns.push([]);
    tempRuns[tempRuns.length - 1].push(p);
  }
  const line = (run: ProfilePoint[]) =>
    run.map((p, i) => `${i ? 'L' : 'M'}${x(p.distM).toFixed(1)},${yt(p.temp!).toFixed(1)}`).join(' ');

  const eTicks: number[] = [];
  for (let e = eMin; e <= eMax + 1e-6; e += eStep) eTicks.push(e);
  const tTicks: number[] = [];
  for (let t = tMin; t <= tMax + 1e-6; t += tStep) tTicks.push(t);

  const passes = plan.stops.filter((s) => s.kind === 'pass');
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

  // Label the passes that fit, highest first; the rest keep their tick.
  const labelled = new Set<number>();
  const taken: [number, number][] = [];
  const byHeight = sortedCopy(
    passes.map((s, i) => ({ i, px: x(s.distM), w: s.label.length * PASS_CHAR_W, ele: s.place?.ele ?? elevAt(s.distM) })),
    (a, b) => b.ele - a.ele,
  );
  for (const c of byHeight) {
    const left = Math.min(Math.max(c.px - c.w / 2, 0), w - c.w);
    const right = left + c.w;
    if (taken.some(([l, r]) => left < r + 8 && right > l - 8)) continue;
    taken.push([left, right]);
    labelled.add(c.i);
  }

  const highest = pts.reduce((a, b) => (b.elevation > a.elevation ? b : a));
  const known = pts.filter((p) => p.temp !== null);
  const coldest = known.length ? known.reduce((a, b) => (b.temp! < a.temp! ? b : a)) : null;
  const warmest = known.length ? known.reduce((a, b) => (b.temp! > a.temp! ? b : a)) : null;

  return (
    <>
      <div ref={ref} class="profile__figure">
        <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} aria-hidden="true" focusable="false">
          {eTicks.map((e) => (
            <g key={`e${e}`}>
              <line x1={M.left} x2={M.left + iw} y1={ye(e)} y2={ye(e)} class="chart__grid" />
              <text x={M.left - 6} y={ye(e) + 4} text-anchor="end" class="chart__axis">
                {e}
              </text>
            </g>
          ))}
          <text x={M.left - 6} y={M.top - 9} text-anchor="end" class="chart__axis">
            м
          </text>
          {tTicks.map((t) => (
            <text key={`t${t}`} x={M.left + iw + 6} y={yt(t) + 4} class="chart__axis">
              {formatTemp(t)}
            </text>
          ))}
          <path d={area} class="profile__terrain" />
          <path d={ridge} class="profile__ridge" />
          {coldC >= tMin && coldC <= tMax && (
            <g>
              <line x1={M.left} x2={M.left + iw} y1={yt(coldC)} y2={yt(coldC)} class="profile__cold" />
            </g>
          )}
          {tempRuns.map((run, i) =>
            run.length > 1 ? <path key={i} d={line(run)} class="profile__temp" /> : null,
          )}
          {known.map((p, i) => (
            <circle
              key={i}
              cx={x(p.distM)}
              cy={yt(p.temp!)}
              r={2.5}
              class={p.temp! <= coldC ? 'profile__dot is-cold' : 'profile__dot'}
            />
          ))}
          {passes.map((s, i) => {
            const px = x(s.distM);
            const py = ye(s.place?.ele ?? elevAt(s.distM));
            const half = (s.label.length * PASS_CHAR_W) / 2;
            const tx = Math.min(Math.max(px, half), w - half);
            return (
              <g key={`p${i}`}>
                <line x1={px} x2={px} y1={py} y2={M.top - 2} class="profile__pass" />
                {labelled.has(i) && (
                  <text x={tx} y={M.top - 6} text-anchor="middle" class="chart__label">
                    {s.label}
                  </text>
                )}
              </g>
            );
          })}
          <text x={M.left} y={H - 6} class="chart__axis">
            0 км
          </text>
          <text x={M.left + iw} y={H - 6} text-anchor="end" class="chart__axis">
            {formatKm(total)}
          </text>
        </svg>
      </div>
      <ul class="profile__legend" aria-hidden="true">
        <li>
          <span class="legend-swatch legend-swatch--terrain" /> өндөр, м
        </li>
        <li>
          <span class="legend-line legend-line--thin" /> таны таарах температур
        </li>
        <li>
          <span class="legend-dot legend-dot--cold" /> {formatTemp(coldC)} ба түүнээс хүйтэн
        </li>
      </ul>
      <div class="profile__text">
        <p>
          Хамгийн өндөр цэг ойролцоогоор {formatElevation(Math.round(highest.elevation / 10) * 10)},{' '}
          {formatKm(highest.distM)} орчимд.
          {coldest && warmest && (
            <>
              {' '}
              Замд таарах хамгийн хүйтэн нь {formatTemp(coldest.temp!)} ({formatKm(coldest.distM)},{' '}
              {formatTime(coldest.eta)}), хамгийн дулаан нь {formatTemp(warmest.temp!)} (
              {formatKm(warmest.distM)}, {formatTime(warmest.eta)}).
            </>
          )}
        </p>
        <p class="meta">
          Өндрийг цаг агаарын загварын газрын гадаргаас авсан тул ойролцоо утга. Давааны оргил, хөндийн ёроол
          бодитоос зөөлөн харагдана.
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
                  <td class="num">{formatTime(p.eta)}</td>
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
