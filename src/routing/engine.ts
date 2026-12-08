import type { AlongItem, FuelStation, LatLon, Place, Profile, RoadClassId, RouteResult } from '../contracts';
import { haversineM } from '../lib/geo';
import { assembleRoute } from './assemble';
import { PathFinder, type PathResult } from './astar';
import { itemsAlong, type RouteLine } from './corridor';
import type { Graph } from './format';
import { RoadNetwork } from './network';
import { roadsInBox, type RoadLinesResult } from './roads';
import { SnapIndex, type Snap } from './snap';

/** A requested point farther than this from any road cannot be routed. */
export const MAX_SNAP_M = 25_000;
/** Ends closer than this are the same place. */
export const SAME_POINT_M = 50;

/**
 * The routing engine, independent of the worker: everything here is
 * synchronous and runs equally in a Web Worker and in Node (tests, benches).
 */
export class RoutingEngine {
  readonly network: RoadNetwork;
  readonly snapIndex: SnapIndex;
  private readonly finder: PathFinder;
  private readonly places: readonly Place[];
  private readonly fuel: readonly FuelStation[];

  constructor(graph: Graph, places: readonly Place[] = [], fuel: readonly FuelStation[] = []) {
    this.network = new RoadNetwork(graph);
    this.snapIndex = new SnapIndex(this.network);
    this.finder = new PathFinder(this.network);
    this.places = places;
    this.fuel = fuel;
  }

  snap(p: LatLon, maxM: number = MAX_SNAP_M): Snap | null {
    return this.snapIndex.nearest(p.lat, p.lon, maxM);
  }

  /** Lower-level search between two snaps (exposed for tests and diagnostics). */
  findPath(src: Snap, dst: Snap, profile: Profile): PathResult | null {
    return this.finder.find(src, dst, profile);
  }

  route(from: LatLon, to: LatLon, profile: Profile): RouteResult {
    if (haversineM(from.lat, from.lon, to.lat, to.lon) < SAME_POINT_M) return { ok: false, reason: 'same-point' };
    const src = this.snap(from);
    const dst = this.snap(to);
    if (!src || !dst) return { ok: false, reason: 'too-far-from-road' };
    if (
      (src.edge === dst.edge && src.frac === dst.frac) ||
      haversineM(src.lat, src.lon, dst.lat, dst.lon) < SAME_POINT_M
    ) {
      return { ok: false, reason: 'same-point' };
    }
    const path = this.finder.find(src, dst, profile);
    if (!path) return { ok: false, reason: 'no-route' };
    return { ok: true, route: assembleRoute(this.network, from, to, src, dst, path, profile) };
  }

  placesAlong(line: RouteLine, maxOffsetM: number): AlongItem<Place>[] {
    return itemsAlong(line, this.places, maxOffsetM);
  }

  fuelAlong(line: RouteLine, maxOffsetM: number): AlongItem<FuelStation>[] {
    return itemsAlong(line, this.fuel, maxOffsetM);
  }

  /** Roads of the given classes meeting bbox [w, s, e, n], for the map (see roads.ts). */
  roads(bbox: readonly [number, number, number, number], classes: readonly RoadClassId[], maxVertices?: number): RoadLinesResult {
    return roadsInBox(this.network, this.snapIndex, bbox, classes, maxVertices);
  }
}
