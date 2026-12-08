/**
 * network      the data could not be downloaded (offline, server error, 404,
 *              the worker script could not be loaded). Retrying may help.
 * corrupt      the data arrived but is damaged or inconsistent.
 * unsupported  the data format version is newer than this app, or the
 *              browser lacks something the router needs (Web Workers).
 */
export type RoutingErrorKind = 'network' | 'corrupt' | 'unsupported';

/**
 * Why a 'network' error happened, when it is one the UI may word differently:
 * stalled  no bytes arrived for STALL_TIMEOUT_MS (a dead mobile link: the
 *          request hangs instead of failing).
 * timeout  the whole download took longer than DOWNLOAD_TIMEOUT_MS.
 * Both are kind 'network', so the usual error and «Дахин оролдох» apply.
 */
export type RoutingErrorDetail = 'stalled' | 'timeout';

export class RoutingError extends Error {
  readonly kind: RoutingErrorKind;
  readonly detail?: RoutingErrorDetail;

  constructor(
    kind: RoutingErrorKind,
    message: string,
    options?: { cause?: unknown; detail?: RoutingErrorDetail },
  ) {
    super(message, options);
    this.name = 'RoutingError';
    this.kind = kind;
    if (options?.detail) this.detail = options.detail;
  }
}

export function isRoutingError(e: unknown): e is RoutingError {
  return e instanceof RoutingError;
}
