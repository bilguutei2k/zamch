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
  /**
   * places: the main thread's copy of places.json (the worker then does not
   * download it again), or 'later' when it is still downloading there and
   * follows in a 'places' message. graph: 'later' when the page is
   * downloading the road network itself (routing/early.ts); its progress
   * follows in 'graph-progress' messages and its bytes in a 'graph' message.
   */
  | { id: number; type: 'load'; baseUrl: string; places?: Place[] | 'later'; graph?: 'later' }
  /** The places a 'load' with places: 'later' waits for; null: download them yourself. No reply. */
  | { id: number; type: 'places'; places: Place[] | null }
  /**
   * The road network a 'load' with graph: 'later' waits for, its buffer
   * transferred; or how its download failed. No reply.
   */
  | { id: number; type: 'graph'; bytes: Uint8Array; error?: undefined }
  | { id: number; type: 'graph'; bytes: null; error: { kind: RoutingErrorKind; message: string; detail?: RoutingErrorDetail } }
  /** How the page's download of the road network goes (see fetchBytes' onProgress, onStall). No reply. */
  | { id: number; type: 'graph-progress'; loaded: number; total: number | null }
  | { id: number; type: 'graph-progress'; stalled: boolean }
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
