/**
 * «Шатахуун»: known fuel stations on the route in the same groups, with the
 * same counts, as the timeline (see fuelGroups), and the longest stretch
 * without one. Honest about OSM coverage.
 */

import type { FuelGap, TripPlan } from '../../../contracts';
import { formatKm, formatKmRange } from '../../../lib/format';
import { linkAttrs, useLinkGroup, useLinked } from './link';
import { brandList, fuelCount, stationName, stretchLength, type FuelGroup } from './logic';
import { keepRanges } from './when';

export const FUEL_HONESTY =
  'Зөвхөн OpenStreetMap дээр бүртгэгдсэн станцуудыг харуулна. Бүртгэгдээгүй станц байж болох бөгөөд бүртгэгдсэн зарим нь хаагдсан байж магадгүй.';

/** A gap longer than this gets a plain recommendation to fill up before it. */
const LONG_GAP_M = 150_000;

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
      {/* Said again in the sentence below, so read only once. */}
      <p class="fuel__gap-num num" aria-hidden="true">
        {length}
      </p>
      <p>
        ШТС-гүй хамгийн урт хэсэг: <span class="num">{length}</span> (
        <span class="num">{keepRanges(formatKmRange(gap.fromDistM, gap.toDistM))}</span>).
      </p>
      <p class="meta">
        {gap.from ? `Өмнөх ШТС: ${stationWhere(gap.from.id, gap.fromDistM, groups)}.` : 'Гарах цэгээс эхэлнэ.'}{' '}
        {gap.to ? `Дараагийн ШТС: ${stationWhere(gap.to.id, gap.toDistM, groups)}.` : 'Хүрэх цэг хүртэл үргэлжилнэ.'}
      </p>
      {gap.lengthM >= LONG_GAP_M && <p class="meta">Энэ хэсэгт орохоос өмнө шатахуунаа дүүргэнэ үү.</p>}
    </div>
  );
}

export function Fuel({ plan, groups }: Props) {
  const count = groups.reduce((n, g) => n + g.stations.length, 0);
  const gap = plan.fuelGap;
  const linked = useLinked();
  const group = useLinkGroup<HTMLDivElement>(linked);

  return (
    <section class="sec fuel" aria-labelledby="fuel-h">
      <h2 id="fuel-h">Шатахуун</h2>
      {count === 0 ? (
        <p>Энэ замын дагуу OpenStreetMap дээр бүртгэгдсэн шатахуун түгээх станц (ШТС) байхгүй.</p>
      ) : (
        <p>Замын дагуу {count} шатахуун түгээх станц (ШТС) бүртгэгдсэн.</p>
      )}

      <div ref={group.ref} class={`fuel__linked${linked ? ' is-linked' : ''}`} {...group.props}>
        {gap && gap.lengthM > 0 && <Gap gap={gap} groups={groups} />}

        {groups.length > 0 && (
          <ol class="fuel__list">
            {groups.map((g) => {
              const brands = brandList(g.stations.map((s) => stationName(s.item)));
              const wide = g.toM - g.fromM >= 1000;
              const range = wide ? formatKmRange(g.fromM, g.toM) : formatKm(g.fromM);
              return (
                <li key={g.key} {...linkAttrs(wide ? { fromM: g.fromM, toM: g.toM } : { fromM: g.fromM })}>
                  <span class="fuel__km num">{range}</span>
                  <span class="fuel__what">
                    <span class="fuel__name">
                      {g.label ?? 'Замын дагуу'} <span class="fuel__count">· {fuelCount(g.stations.length)}</span>
                    </span>
                    {brands && <span class="fuel__brands">{brands}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      <p class="meta">{FUEL_HONESTY}</p>
    </section>
  );
}
