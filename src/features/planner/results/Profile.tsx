/**
 * «Өндөр ба температур»: two small charts on one distance axis. Above, the
 * ground height along the route from Open-Meteo's elevation model, sampled
 * every few km and once at each pass (fetchElevationProfile); until that
 * arrives, or if it cannot be had, the heights of the forecast points. Each
 * pass sits at its own height, labelled with the number it has in the list
 * under the chart (passes too close to tell apart share one label, «1–5»).
 * Below, the air temperature you meet: a dot at each forecast point, its
 * forecast at the moment you pass it, joined by straight lines (tempAlong),
 * with the extreme-cold threshold. A written summary names the coldest and
 * warmest forecast points; the numbered passes and a table follow.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Forecast, Route, TimelineStop, TripPlan } from '../../../contracts';
import { HAZARD_THRESHOLDS, fetchElevationProfile, type ElevationProfile } from '../../../forecast';
import { formatElevation, formatInt, formatKm, formatTemp } from '../../../lib/format';
import type { ForecastState } from '../controller';
import {
  belowLine,
  denseSpacingKm,
  forecastWindow,
  groundAt,
  groundLine,
  passLabels,
  profilePoints,
  sampleSpacingKm,
  tempAlong,
  tempExtremes,
  tripStops,
  type GroundSample,
  type TempExtreme,
  type TempSample,
} from './logic';
import { useChartBox } from './marks';
import { etaText } from './when';

const RIGHT = 8;
/** Advance of an average label character relative to the font size. */
const CHAR_EM = 0.58;

/** Plot height: taller where the column is wider (the desktop column), never cramped on a phone. */
const plotHeight = (w: number) => Math.round(Math.min(140, Math.max(88, w * 0.3)));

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

type PassStop = TimelineStop & { place: NonNullable<TimelineStop['place']> };

type DenseState = { status: 'idle' | 'loading' } | { status: 'ok'; profile: ElevationProfile } | { status: 'error' };

/**
 * True once the element has come within about a screen of the viewport, and
 * stays true. Without IntersectionObserver, true at once.
 */
function useNearView(ref: { current: Element | null }): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), {
      rootMargin: '800px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return near;
}

/**
 * The dense elevation profile of this route, fetched once the forecast has
 * settled (so it never competes with the forecast on a weak connection) and
 * the section is about to be read (Open-Meteo's free quota is per IP address,
 * shared by everyone behind one mobile-carrier address, so nothing is asked
 * for that nobody looks at); cached on the device by the forecast module.
 */
function useDenseGround(route: Route, passes: readonly PassStop[], start: boolean): DenseState {
  const key = passes.map((s) => `${s.place.id}@${Math.round(s.distM)}`).join(',');
  const [state, setState] = useState<{
    route: Route;
    key: string;
    s: DenseState;
  } | null>(null);
  useEffect(() => {
    if (!start) return;
    const ac = new AbortController();
    const input = passes.map((s) => ({
      id: s.place.id,
      distM: s.distM,
      lat: s.place.lat,
      lon: s.place.lon,
    }));
    fetchElevationProfile(route, input, { signal: ac.signal }).then(
      (profile) => {
        if (!ac.signal.aborted) setState({ route, key, s: { status: 'ok', profile } });
      },
      () => {
        if (!ac.signal.aborted) setState({ route, key, s: { status: 'error' } });
      },
    );
    return () => ac.abort();
    // `passes` is described by `key`.
  }, [route, key, start]);
  if (state && state.route === route && state.key === key) return state.s;
  return { status: start ? 'loading' : 'idle' };
}

export function Profile({
  forecast,
  route,
  plan,
  now,
}: {
  forecast: ForecastState;
  route: Route;
  plan: TripPlan;
  now: number;
}) {
  const passes = plan.stops.filter((s): s is PassStop => s.kind === 'pass' && !!s.place);
  const settled = forecast.status === 'ok' || forecast.status === 'error';
  const sectionRef = useRef<HTMLElement>(null);
  const near = useNearView(sectionRef);
  const dense = useDenseGround(route, passes, settled && near);
  const profile = dense.status === 'ok' ? dense.profile : null;

  let body;
  if (forecast.status === 'ok') {
    body = (
      <ProfileChart forecast={forecast.forecast} dense={profile} route={route} plan={plan} passes={passes} now={now} />
    );
  } else if (forecast.status === 'error' && profile) {
    body = <ProfileChart forecast={null} dense={profile} route={route} plan={plan} passes={passes} now={now} />;
  } else if (forecast.status === 'error' && (dense.status === 'loading' || dense.status === 'idle')) {
    body = <p class="meta">Урьдчилсан мэдээг татаж чадсангүй. Газрын өндрийг татаж байна.</p>;
  } else if (forecast.status === 'error') {
    body = <p class="meta">Урьдчилсан мэдээ болон газрын өндрийг татаж чадаагүй тул энэ хэсгийг харуулах боломжгүй.</p>;
  } else {
    body = <p class="meta profile__pending">Урьдчилсан мэдээ ирмэгц өндөр, температурыг зураглана.</p>;
  }
  return (
    <section class="sec profile" aria-labelledby="prof-h" ref={sectionRef}>
      <h2 id="prof-h">Өндөр ба температур</h2>
      {body}
    </section>
  );
}

interface PassInfo {
  n: number;
  label: string;
  distM: number;
  /** Height the marker is drawn at. */
  markEle: number;
  /** Height for the list: OSM's surveyed height, else the elevation model's at the pass, else none. */
  listEle: number | null;
}

function ProfileChart({
  forecast,
  dense,
  route,
  plan,
  passes: passStops,
  now,
}: {
  forecast: Forecast | null;
  dense: ElevationProfile | null;
  route: Route;
  plan: TripPlan;
  passes: readonly PassStop[];
  now: number;
}) {
  const [ref, width, font] = useChartBox<HTMLDivElement>(328);
  const window = forecast ? forecastWindow(forecast) : null;
  const pts = forecast ? profilePoints(forecast.points, route, plan.departure, plan.speedFactor, window) : [];
  const ground: GroundSample[] = dense
    ? groundLine(dense)
    : pts.map((p) => ({ distM: p.distM, elevation: p.elevation }));
  if (ground.length < 2) {
    return <p class="meta">Зам богино тул өндрийн зураглал хийх цэг хүрэлцэхгүй.</p>;
  }
  const temps = forecast ? tempAlong(forecast.points, route, plan.departure, plan.speedFactor, window) : [];
  const known = temps.filter((t): t is TempSample & { temp: number } => t.temp !== null);

  const passes: PassInfo[] = passStops.map((s, i) => {
    const own = dense?.passes.find((p) => p.id === s.place.id);
    const markEle = own && Number.isFinite(own.elevation) ? own.elevation : (groundAt(ground, s.distM) ?? 0);
    const listEle = typeof s.place.ele === 'number' ? s.place.ele : own ? Math.round(own.elevation) : null;
    return { n: i + 1, label: s.label, distM: s.distM, markEle, listEle };
  });

  const total = route.distanceM || 1;
  const charW = font * CHAR_EM;
  const lineH = Math.ceil(font * 1.35);
  const left = Math.ceil(charW * 5) + 8;
  const w = Math.max(200, width);
  const iw = w - left - RIGHT;
  const plotH = plotHeight(w);
  const x = (d: number) => left + (Math.min(Math.max(d, 0), total) / total) * iw;

  /* Distance ticks, shared by both panels and drawn under the lower one. */
  const kmStep = niceStep(total / 1000, w < 400 ? 3 : 5);
  const endLabel = formatKm(total);
  const xTicks = ticks(0, total / 1000, kmStep).filter(
    (k) => x(k * 1000) + (String(k).length * charW) / 2 < x(total) - endLabel.length * charW - 6,
  );
  const xAxis = (y0: number) => (
    <>
      <line x1={left} x2={left + iw} y1={y0} y2={y0} class="chart__base" />
      {xTicks.map((k) => (
        <g key={`x${k}`}>
          <line x1={x(k * 1000)} x2={x(k * 1000)} y1={y0} y2={y0 + 4} class="chart__base" />
          <text x={x(k * 1000)} y={y0 + 4 + font} text-anchor={k === 0 ? 'start' : 'middle'} class="chart__axis">
            {k}
          </text>
        </g>
      ))}
      <line x1={x(total)} x2={x(total)} y1={y0} y2={y0 + 4} class="chart__base" />
      <text x={x(total)} y={y0 + 4 + font} text-anchor="end" class="chart__axis">
        {endLabel}
      </text>
    </>
  );
  const axisH = lineH + 8;

  /* Elevation panel: a row above the plot for the label of a pass at the top of it. */
  const elevs = ground.map((p) => p.elevation);
  let eMin = Math.min(...elevs);
  let eMax = Math.max(...elevs);
  const eStep = niceStep(Math.max(200, eMax - eMin), 2);
  eMin = Math.floor(eMin / eStep) * eStep;
  eMax = Math.ceil(eMax / eStep) * eStep;
  if (eMax === eMin) eMax = eMin + eStep;
  // Without passes, half a line so the top tick's label clears the title above.
  const bandH = passes.length ? lineH + 6 : Math.ceil(lineH / 2);
  const eTop = bandH;
  const ye = (e: number) => eTop + plotH - ((e - eMin) / (eMax - eMin)) * plotH;
  const withAxis = known.length === 0;
  const eH = eTop + plotH + (withAxis ? axisH : 2);
  const area =
    `M${x(ground[0].distM)},${eTop + plotH} ` +
    ground.map((p) => `L${x(p.distM).toFixed(1)},${ye(p.elevation).toFixed(1)}`).join(' ') +
    ` L${x(ground[ground.length - 1].distM)},${eTop + plotH} Z`;
  const ridge = ground
    .map((p, i) => `${i ? 'L' : 'M'}${x(p.distM).toFixed(1)},${ye(p.elevation).toFixed(1)}`)
    .join(' ');

  // Each label just above the highest marker of its group.
  const labels = passLabels(
    passes.map((p) => x(p.distM)),
    charW,
    left,
    left + iw,
  ).map((l) => {
    const top = Math.min(...passes.slice(l.first, l.last + 1).map((p) => ye(p.markEle)));
    return { ...l, y: Math.max(font, top - 7) };
  });

  /* Temperature panel. */
  const coldC = HAZARD_THRESHOLDS.cold.tempC;
  let tMin = known.length ? Math.min(...known.map((t) => t.temp)) : -10;
  let tMax = known.length ? Math.max(...known.map((t) => t.temp)) : 0;
  const showCold = known.length > 0 && tMin <= coldC + 8;
  // The threshold line never sits on the axis: at least part of a step below it.
  if (showCold) tMin = Math.min(tMin, coldC - 1);
  const tStep = niceStep(Math.max(10, tMax - tMin), 3);
  tMin = Math.floor(tMin / tStep) * tStep;
  tMax = Math.ceil(tMax / tStep) * tStep;
  if (tMax === tMin) tMax = tMin + tStep;
  const tTop = Math.ceil(lineH / 2);
  const tH = tTop + plotH + axisH;
  const yt = (t: number) => tTop + plotH - ((t - tMin) / (tMax - tMin)) * plotH;
  const tTicks = ticks(tMin, tMax, tStep).filter((t) => !showCold || Math.abs(yt(t) - yt(coldC)) >= lineH);

  // The line, broken where the forecast does not reach; below the threshold drawn again in the cold colour.
  const xy = (d: number, t: number) => `${x(d).toFixed(1)},${yt(t).toFixed(1)}`;
  let tempPath = '';
  let open = false;
  for (const s of temps) {
    if (s.temp === null) {
      open = false;
      continue;
    }
    tempPath += `${open ? 'L' : 'M'}${xy(s.distM, s.temp)}`;
    open = true;
  }
  const coldPath = showCold
    ? belowLine(temps, coldC)
        .map((run) => run.map((p, i) => `${i ? 'L' : 'M'}${xy(p.distM, p.temp)}`).join(''))
        .join('')
    : '';
  const dots = pts.filter((p): p is typeof p & { temp: number } => p.temp !== null);

  const highest = ground.reduce((a, b) => (b.elevation > a.elevation ? b : a));
  const extremes = forecast ? tempExtremes(pts, tripStops(plan)) : null;
  const spacing = dense ? denseSpacingKm(dense.spacingM) : forecast ? sampleSpacingKm(forecast.points) : null;
  const when = (t: number) => etaText(t, plan.departure, now);
  // «Баруунбүрэн орчимд −27° (314 км, 16:00)»; the start needs no distance.
  // An end already named «Хужирт орчим» only takes the case ending.
  const extremeText = (e: TempExtreme) =>
    `${e.place ? (e.place.endsWith(' орчим') ? `${e.place}д ` : `${e.place} орчимд `) : ''}${formatTemp(e.temp)} (${e.distM >= 500 ? `${formatKm(e.distM)}, ` : ''}${when(e.eta)})`;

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
          {passes.map((p) => {
            const px = x(p.distM);
            const py = ye(p.markEle);
            return (
              <path
                key={`p${p.n}`}
                d={`M${px},${py - 4} L${px + 4},${py} L${px},${py + 4} L${px - 4},${py} Z`}
                class="profile__pass-mark"
              />
            );
          })}
          {labels.map((l) => (
            <text key={`n${l.first}`} x={l.x} y={l.y} text-anchor="middle" class="chart__label profile__pass-num">
              {l.text}
            </text>
          ))}
          {withAxis && xAxis(eTop + plotH)}
        </svg>
        {known.length > 0 && (
          <>
            <p class="chart__title" aria-hidden="true">
              Замын дагуух агаарын температур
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
                  <text
                    x={left - 6}
                    y={yt(coldC) + font * 0.35}
                    text-anchor="end"
                    class="chart__axis chart__axis--cold"
                  >
                    {formatTemp(coldC)}
                  </text>
                </g>
              )}
              <path d={tempPath} class="profile__temp" />
              {coldPath && <path d={coldPath} class="profile__temp profile__temp--cold" />}
              {dots.map((p) => (
                <circle
                  key={`d${p.distM}`}
                  cx={x(p.distM)}
                  cy={yt(p.temp)}
                  r={showCold && p.temp <= coldC ? 3 : 2.5}
                  class={showCold && p.temp <= coldC ? 'profile__dot profile__dot--cold' : 'profile__dot'}
                />
              ))}
              {/* Over the line, with a paper halo, so the label reads wherever the temperature runs. */}
              {showCold && (
                <text x={left + iw - 2} y={yt(coldC) - 5} text-anchor="end" class="chart__label chart__label--cold">
                  их хүйтэн
                </text>
              )}
              {xAxis(tTop + plotH)}
            </svg>
          </>
        )}
      </div>
      <div class="profile__text">
        <p>
          Замын хамгийн өндөр цэг {formatKm(highest.distM)} орчимд, далайн түвшнээс{' '}
          {formatElevation(Math.round(highest.elevation / 10) * 10)} өндөрт.
          {extremes &&
            ` Урьдчилсан мэдээ авсан газруудаас хамгийн хүйтэн нь ${extremeText(extremes.coldest)}${
              extremes.warmest ? `, хамгийн дулаан нь ${extremeText(extremes.warmest)}` : ''
            }.`}
          {!forecast && ' Урьдчилсан мэдээгүй тул замын дагуух температурыг харуулах боломжгүй.'}
          {forecast && !extremes && ' Энэ аяллыг урьдчилсан мэдээ хамрахгүй тул замын дагуух температурыг харуулах боломжгүй.'}
        </p>
        {passes.length > 0 && (
          <>
            <p class="profile__passes-h" id="prof-passes">
              Замын дагуух даваанууд
            </p>
            <ol class="profile__passes" aria-labelledby="prof-passes">
              {passes.map((p) => (
                <li key={p.n}>
                  <span class="profile__pass-n num">{p.n}</span>
                  <span>
                    {p.label}{' '}
                    <span class="profile__pass-at num">
                      {formatKm(p.distM)}
                      {p.listEle !== null && `, ${formatElevation(p.listEle)}`}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
        {(spacing !== null || dots.length > 1) && (
          <p class="meta">
            {spacing !== null &&
              `Өндрийг ойролцоогоор ${spacing} км тутамд авсан тул зарим ${dense ? 'жижиг даваа' : 'даваа, хөндий'} харагдахгүй байж болно.`}
            {spacing !== null && dots.length > 1 && ' '}
            {dots.length > 1 &&
              'Температурын шугам дээрх цэгүүд нь урьдчилсан мэдээ авсан газрууд, тэдгээрийн хоорондох утга ойролцоо.'}
          </p>
        )}
        {pts.length > 0 && (
          <details class="profile__table">
            <summary>Хүснэгтээр харах</summary>
            {/* Scrolls inside its own box on a narrow screen or with large text, never the page. */}
            <div class="profile__scroll" role="region" aria-label="Өндөр ба температурын хүснэгт" tabIndex={0}>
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
                      <td class="num profile__when">{etaText(p.eta, plan.departure, now, true)}</td>
                      <td class="num">{p.temp === null ? '—' : formatTemp(p.temp)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </div>
    </>
  );
}
