import { ROAD_CLASS, type RoadClassId, type RoadClassName, type Surface } from '../contracts';

/**
 * Average driving speeds in Mongolia, km/h, by OSM road class and surface.
 *
 * These are the single source of truth for driving times (and for the routing
 * cost), and the About page shows this table as it is. They are realistic
 * AVERAGE speeds for an ordinary car over a whole stretch, not speed limits:
 *
 * - Paved trunk roads (the national roads between aimag centres, e.g. UB –
 *   Darkhan – Erdenet, UB – Kharkhorin): long open stretches at 80–90, but
 *   potholes, livestock on the road, police posts, toll gates and the towns in
 *   between bring the average to about 75. Paved primary and secondary roads
 *   are narrower and in worse repair, hence 65 and 55.
 * - Unpaved roads: a graded gravel road (unpaved trunk or primary) allows
 *   35–40 on average because of corrugation and washouts; a steppe track
 *   ("track", the bulk of the network) about 25, slower in mountains, sand
 *   and mud, faster on flat dry steppe. That is why the track row sits at 25.
 * - Unknown surface: in Mongolian OSM data, trunk and primary roads without a
 *   surface tag are mostly paved, minor roads without one are mostly not. The
 *   value is a cautious blend between the two.
 * - Inside settlements (residential, service, living streets): slow streets,
 *   pedestrians, and in Ulaanbaatar heavy traffic; 25 km/h on paved streets,
 *   less on dirt streets in ger districts.
 * - Motorway: the few kilometres of expressway (UB – new airport).
 *
 * Driving times computed from these speeds do not include stops, and snow,
 * ice and damaged roads make the real trip longer. The UI says so.
 */
export const SPEED_TABLE: Readonly<
  Record<RoadClassName, Readonly<{ paved: number; unpaved: number; unknown: number }>>
> = {
  motorway: { paved: 90, unpaved: 50, unknown: 85 },
  trunk: { paved: 75, unpaved: 40, unknown: 65 },
  primary: { paved: 65, unpaved: 35, unknown: 50 },
  secondary: { paved: 55, unpaved: 32, unknown: 40 },
  tertiary: { paved: 45, unpaved: 30, unknown: 32 },
  unclassified: { paved: 40, unpaved: 28, unknown: 28 },
  track: { paved: 30, unpaved: 25, unknown: 25 },
  residential: { paved: 25, unpaved: 18, unknown: 20 },
  service: { paved: 15, unpaved: 12, unknown: 12 },
  living_street: { paved: 10, unpaved: 8, unknown: 8 },
  road: { paved: 30, unpaved: 25, unknown: 25 },
};

/**
 * Cost multipliers for the profile 'paved' ("Хатуу хучилттай замаар"): one hour
 * on an unpaved road costs as much as three hours on a paved one, so the route
 * accepts a long paved detour before it leaves the asphalt. Unknown surfaces
 * are penalised less, since many of them are paved. Multipliers are ≥ 1, which
 * keeps the A* heuristic (distance / maximum speed) admissible. Reported
 * durations are always nominal times, never these costs.
 */
export const PAVED_PROFILE_PENALTY: Readonly<{ unpaved: number; unknown: number }> = {
  unpaved: 3,
  unknown: 1.5,
};

/** Road class names indexed by RoadClassId. */
export const ROAD_CLASS_NAMES: readonly RoadClassName[] = (() => {
  const names: RoadClassName[] = [];
  for (const [name, id] of Object.entries(ROAD_CLASS) as [RoadClassName, RoadClassId][]) {
    names[id] = name;
  }
  return names;
})();

/** Surface code as stored in graph.bin edgeFlags bits 0–1. */
export const SURFACE_BY_CODE: readonly Surface[] = ['unknown', 'paved', 'unpaved', 'unknown'];

/** Highest speed in the table, km/h. */
export const MAX_SPEED_KMH: number = Math.max(
  ...Object.values(SPEED_TABLE).flatMap((s) => [s.paved, s.unpaved, s.unknown]),
);

/** Average speed in km/h for a road class and surface. Unknown class ids fall back to 'road'. */
export function speedKmh(cls: RoadClassId, surface: Surface): number {
  const name = ROAD_CLASS_NAMES[cls] ?? 'road';
  return SPEED_TABLE[name][surface];
}
