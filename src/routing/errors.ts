/**
 * network      the data could not be downloaded (offline, server error, 404,
 *              the worker script could not be loaded). Retrying may help.
 * corrupt      the data arrived but is damaged or inconsistent.
 * unsupported  the data format version is newer than this app, or the
 *              browser lacks something the router needs (Web Workers).
 */
export type RoutingErrorKind = 'network' | 'corrupt' | 'unsupported';

export class RoutingError extends Error {
  readonly kind: RoutingErrorKind;

  constructor(kind: RoutingErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'RoutingError';
    this.kind = kind;
  }
}

export function isRoutingError(e: unknown): e is RoutingError {
  return e instanceof RoutingError;
}
