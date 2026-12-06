import type { AlongItem, DataMeta, FuelStation, LatLon, LoadProgress, Place, Profile, RouteResult } from '../contracts';
import type { RoutingErrorKind } from './errors';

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
    };

/** Messages from the worker back; `id` matches the request. */
export type WorkerResponse =
  | { id: number; type: 'progress'; progress: LoadProgress }
  | { id: number; type: 'loaded'; meta: DataMeta }
  | { id: number; type: 'route'; result: RouteResult }
  | { id: number; type: 'along'; items: AlongItem<Place>[] | AlongItem<FuelStation>[] }
  | { id: number; type: 'error'; kind: RoutingErrorKind; message: string };
