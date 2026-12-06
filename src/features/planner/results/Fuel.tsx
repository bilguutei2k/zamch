/**
 * «Шатахуун»: known fuel stations on the route, grouped where they cluster,
 * and the longest stretch without one. Honest about OSM coverage.
 */

import type { AlongItem, FuelStation, TripPlan } from '../../../contracts';
import { formatDistance, formatKm, formatKmRange, nearLabel } from '../../../lib/format';
import type { PlaceIndexLike } from '../controller';
import { brandList, fuelClusters, stationName } from './logic';

export const FUEL_HONESTY =
  'Зөвхөн OpenStreetMap дээр бүртгэгдсэн станцуудыг харуулна. Бодит байдал дээр илүү олон эсвэл цөөн байж болно.';

/** A gap longer than this gets a plain recommendation to fill up before it. */
const LONG_GAP_M = 150_000;

interface Props {
  plan: TripPlan;
  fuel: AlongItem<FuelStation>[];
  index: PlaceIndexLike | null;
}

export function Fuel({ plan, fuel, index }: Props) {
  const clusters = fuelClusters(fuel);
  const gap = plan.fuelGap;
  const where = (f: FuelStation) => {
    const near = index?.nearest({ lat: f.lat, lon: f.lon }, 15000);
    return near ? nearLabel(near.name) : null;
  };
  const describeStation = (f: FuelStation) => {
    const w = where(f);
    const named = !!(f.name?.trim() || f.brand?.trim());
    if (!named) return w ?? stationName(f);
    return w ? `${stationName(f)}, ${w}` : stationName(f);
  };

  return (
    <section class="sec fuel" aria-labelledby="fuel-h">
      <h2 id="fuel-h">Шатахуун</h2>
      {fuel.length === 0 ? (
        <p>Энэ замын дагуу OpenStreetMap дээр бүртгэгдсэн шатахуун түгээх станц алга.</p>
      ) : (
        <p>
          Замын дагуу {fuel.length} шатахуун түгээх станц бүртгэгдсэн.
        </p>
      )}

      {gap && gap.lengthM > 0 && (
        <div class="fuel__gap">
          <p class="fuel__gap-num num">{formatDistance(gap.lengthM)}</p>
          <p>
            ШТС-гүй хамгийн урт хэсэг, <span class="num">{formatKmRange(gap.fromDistM, gap.toDistM)}</span>.
          </p>
          <p class="meta">
            {gap.from ? `Өмнөх станц: ${describeStation(gap.from)}.` : 'Гарах цэгээс эхэлнэ.'}{' '}
            {gap.to ? `Дараагийн станц: ${describeStation(gap.to)}.` : 'Хүрэх цэг хүртэл үргэлжилнэ.'}
          </p>
          {gap.lengthM >= LONG_GAP_M && <p class="meta">Энэ хэсэгт орохоос өмнө түлшээ дүүргэнэ үү.</p>}
        </div>
      )}

      {clusters.length > 0 && (
        <ol class="fuel__list">
          {clusters.map((c) => {
            const first = c[0];
            const place = where(first.item);
            const names = c.map((f) => stationName(f.item));
            const brands = brandList(names);
            return (
              <li key={first.item.id}>
                <span class="fuel__km num">
                  {c.length > 1 ? formatKmRange(first.distM, c[c.length - 1].distM) : formatKm(first.distM)}
                </span>
                <span class="fuel__what">
                  <span class="fuel__name">
                    {place ?? (c.length > 1 ? 'ШТС' : names[0])}
                    {c.length > 1 && <span class="meta"> · {c.length} станц</span>}
                  </span>
                  {brands && brands !== place && <span class="fuel__brands">{brands}</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <p class="meta">{FUEL_HONESTY}</p>
    </section>
  );
}
