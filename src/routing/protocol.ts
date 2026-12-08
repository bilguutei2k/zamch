import type {
  AlongItem,
  DataMeta,
  FuelStation,
  LatLon,
  LoadProgress,
  Place,
  Profile,
  RoadClassId,
  RouteResult,
} from '../contracts';
import type { RoutingErrorDetail, RoutingErrorKind } from './errors';
import type { RoadLinesResult } from './roads';

/**
 * What the road-network load is doing:
 * download  bytes are arriving (or the request has just been sent).
 * stalled   nothing has arrived for STALL_WARN_MS. The download keeps waiting
 *           and fails with RoutingError('network', detail 'stalled') once
 *           STALL_TIMEOUT_MS pass without a byte; it goes back to 'download'
 *           as soon as bytes flow again.
 * build     everything is downloaded; the graph is being decompressed and
 *           indexed (a second or two on a cheap phone).
 */
export type LoadPhase = 'download' | 'stalled' | 'build';

/** LoadProgress with the phase, as RoutingClient reports it. */
export interface RoutingLoadProgress extends LoadProgress {
  phase: LoadPhase;
}

/** Messages from RoutingClient (main thread) to the routing worker. */
export type WorkerRequest =
  | { id: number; type: 'load'; baseUrl: string }
  | { id: number; type: 'route'; from: LatLon; to: LatLon; profile: Profile }
  | {
      id: number;
      type: 'along';
      what: 'places' | 'fuel';
      coords: Float64Array;
      cumDistM: Float64Array;
      maxOffsetM: number;
    }
  | { id: number; type: 'roads'; bbox: [number, number, number, number]; classes: RoadClassId[] };

/** Messages from the worker back; `id` matches the request. */
export type WorkerResponse =
  | { id: number; type: 'progress'; progress: RoutingLoadProgress }
  | { id: number; type: 'loaded'; meta: DataMeta }
  | { id: number; type: 'route'; result: RouteResult }
  | { id: number; type: 'along'; items: AlongItem<Place>[] | AlongItem<FuelStation>[] }
  | { id: number; type: 'roads'; lines: RoadLinesResult }
  | { id: number; type: 'error'; kind: RoutingErrorKind; message: string; detail?: RoutingErrorDetail };
