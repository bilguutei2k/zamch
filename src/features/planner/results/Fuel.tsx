/**
 * «Шатахуун»: known fuel stations on the route in the same groups, with the
 * same counts, as the timeline (see fuelGroups), and the longest stretch
 * without one. Honest about OSM coverage. The longest stretch stays in view;
 * the full list, which the timeline already walks through, is folded on
 * phones («Бүх ШТС-ийн жагсаалт (N)») and open from 760 px. Where no stretch
 * without a station is long, one line says so instead of a big number.
 */

import { useState } from 'preact/hooks';
import type { FuelGap, TripPlan } from '../../../contracts';
import { NBSP, formatKm, formatKmRange } from '../../../lib/format';
import { linkAttrs, useLinkGroup, useLinked } from './link';
import { brandList, fuelCount, kmSpan, stationName, stretchLength, type FuelGroup } from './logic';
import { keepRanges } from './when';

export const FUEL_HONESTY =
  'Зөвхөн OpenStreetMap дээр бүртгэгдсэн станцуудыг харуулна. Бүртгэгдээгүй станц байж болох бөгөөд бүртгэгдсэн зарим нь хаагдсан байж магадгүй.';

/** A gap longer than this gets a plain recommendation to fill up before it. */
const LONG_GAP_M = 150_000;
/** Below this the longest stretch without a station is not worth a number: stations are close together. */
const SHORT_GAP_M = 50_000;
/** From this width the full list is open at first (the 680 px measure and the column beside the map). */
const LIST_OPEN_QUERY = '(min-width: 760px)';
/** A group on the open road with no settlement near enough to name it after. */
const OPEN_ROAD = 'Суурингаас гадуур';

interface Props {
  plan: TripPlan;
  groups: FuelGroup[];
}

/** «572 км, Хутаг-Өндөр орчим»: where a gap's end station is, by its group. */
function stationWhere(id: string | undefined, distM: number, groups: readonly FuelGroup[]): string {
  const g = id ? groups.find((x) => x.stations.some((s) => s.item.id === id)) : undefined;
  return g?.label ? `${formatKm(distM)}, ${g.label}` : formatKm(distM);
}

function Gap({ gap, groups }: { gap: FuelGap; groups: readonly FuelGroup[] }) {
  // The length as the difference of the printed ends, so the numbers add up.
  const length = stretchLength(gap.fromDistM, gap.toDistM);
  return (
    <div class="fuel__gap" {...linkAttrs({ fromM: gap.fromDistM, toM: gap.toDistM })}>
      {/* The figure, then where it is; a screen reader hears both in one sentence. */}
      <p class="fuel__gap-num num" aria-hidden="true">
        {length}
      </p>
      <p>
        ШТС-гүй хамгийн урт хэсэг: <span class="vh">{length}, </span>
        <span class="num">{keepRanges(formatKmRange(gap.fromDistM, gap.toDistM))}</span>.
      </p>
      <p class="meta">
        {gap.from ? `Өмнөх ШТС: ${stationWhere(gap.from.id, gap.fromDistM, groups)}.` : 'Гарах цэгээс эхэлнэ.'}{' '}
        {gap.to ? `Дараагийн ШТС: ${stationWhere(gap.to.id, gap.toDistM, groups)}.` : 'Хүрэх цэг хүртэл үргэлжилнэ.'}
      </p>
      {gap.lengthM >= LONG_GAP_M && <p class="meta">Энэ хэсэгт орохоос өмнө шатахуунаа дүүргэнэ{NBSP}үү.</p>}
    </div>
  );
}

export function Fuel({ plan, groups }: Props) {
  const count = groups.reduce((n, g) => n + g.stations.length, 0);
  const gap = plan.fuelGap;
  const linked = useLinked();
  const group = useLinkGroup<HTMLDivElement>(linked);
  // Read once: a list the reader opened or closed stays that way.
  const [listOpen] = useState(() => typeof matchMedia === 'function' && matchMedia(LIST_OPEN_QUERY).matches);
  const close = count > 0 && gap !== null && gap.lengthM < SHORT_GAP_M;

  return (
    <section class="sec fuel" aria-labelledby="fuel-h">
      <h2 id="fuel-h">Шатахуун</h2>
      {count === 0 ? (
        <p>Энэ замын дагуу OpenStreetMap дээр бүртгэгдсэн шатахуун түгээх станц (ШТС) байхгүй.</p>
      ) : (
        <p>Замын дагуу {count} шатахуун түгээх станц (ШТС) бүртгэгдсэн.</p>
      )}

      <div ref={group.ref} class={`fuel__linked${linked ? ' is-linked' : ''}`} {...group.props}>
        {close ? (
          <p class="fuel__close">Замд ШТС ойр ойрхон байна.</p>
        ) : (
          gap && gap.lengthM > 0 && <Gap gap={gap} groups={groups} />
        )}

        {groups.length > 0 && (
          <details class="fuel__all" open={listOpen}>
            <summary>Бүх ШТС-ийн жагсаалт ({count})</summary>
            <ol class="fuel__list">
              {groups.map((g) => {
                const brands = brandList(g.stations.map((s) => stationName(s.item)));
                // The same rounding as the stretch above: a station at 6.6 km is «7 км» in both.
                const km = kmSpan(g.fromM, g.toM);
                return (
                  <li key={g.key} {...linkAttrs(km.wide ? { fromM: g.fromM, toM: g.toM } : { fromM: g.fromM })}>
                    <span class="fuel__km num">{km.text}</span>
                    <span class="fuel__what">
                      <span class="fuel__name">
                        {g.label ?? OPEN_ROAD}
                        {NBSP}
                        <span class="fuel__count">· {fuelCount(g.stations.length)}</span>
                      </span>
                      {brands && <span class="fuel__brands">{brands}</span>}
                    </span>
                  </li>
                );
              })}
            </ol>
          </details>
        )}
      </div>
      <p class="meta">{FUEL_HONESTY}</p>
    </section>
  );
}
