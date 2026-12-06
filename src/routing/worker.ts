/// <reference lib="webworker" />
import { createRoutingHandler } from './handler';
import type { WorkerRequest } from './protocol';

/** Routing Web Worker: holds the road graph and answers RoutingClient requests. */
const scope = self as unknown as DedicatedWorkerGlobalScope;
const handle = createRoutingHandler((msg, transfer) => scope.postMessage(msg, transfer ?? []));
scope.addEventListener('message', (ev: MessageEvent<WorkerRequest>) => {
  void handle(ev.data);
});
