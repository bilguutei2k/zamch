import { RoutingError, type RoutingErrorDetail } from './errors';

/** Nothing has arrived for this long: the download is reported as stalled (it keeps waiting). */
export const STALL_WARN_MS = 8_000;
/**
 * Nothing has arrived for this long: the download fails with
 * RoutingError('network', detail 'stalled'). A dead mobile link often leaves
 * the request hanging instead of failing; this turns it into an error the
 * person can retry.
 */
export const STALL_TIMEOUT_MS = 20_000;
/**
 * Longest any one file may take in total, even while bytes trickle in. Ten
 * minutes still lets the 2.8 MB graph through at about 5 KB/s (a GPRS-class
 * link); slower than that, a retry later is the better advice.
 */
export const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

export interface FetchOptions {
  /** Aborting it cancels the download (rejects with a 'network' RoutingError). */
  signal?: AbortSignal;
  /** Called on every chunk; `total` as described on fetchBytes. */
  onProgress?: (loaded: number, total: number | null) => void;
  /** true once nothing has arrived for stallWarnMs, false when bytes flow again. */
  onStall?: (stalled: boolean) => void;
  stallWarnMs?: number;
  stallTimeoutMs?: number;
  timeoutMs?: number;
  /**
   * A request already sent for this URL (the page's early graph request,
   * routing/early.ts): its response is read instead of fetching again. The
   * clocks run from this call; stopping cancels the body.
   */
  started?: Promise<Response>;
}

type Timer = ReturnType<typeof setTimeout>;

/**
 * Downloads a file as bytes, reporting progress per chunk. `total` is the
 * Content-Length when the server sent one for the bytes we actually receive
 * (null when the response is content-encoded, since the browser then hands
 * us more bytes than the header says).
 *
 * Never hangs: the request fails with RoutingError('network') and detail
 * 'stalled' when no byte (or no response) arrives for stallTimeoutMs, and
 * with detail 'timeout' after timeoutMs in total. Both clocks also cover
 * waiting for the response headers.
 */
export async function fetchBytes(url: string, opts: FetchOptions = {}): Promise<Uint8Array> {
  const { signal, onProgress, onStall } = opts;
  const stallWarnMs = opts.stallWarnMs ?? STALL_WARN_MS;
  const stallTimeoutMs = opts.stallTimeoutMs ?? STALL_TIMEOUT_MS;
  const timeoutMs = opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;

  const ctrl = new AbortController();
  let stopped = false;
  let rejectStop!: (e: RoutingError) => void;
  // Settles only when the download is stopped; raced against every await so a
  // fetch implementation that ignores the abort signal cannot hang us either.
  const stop = new Promise<never>((_, reject) => (rejectStop = reject));
  stop.catch(() => {});
  const halt = (detail: RoutingErrorDetail | null) => {
    if (stopped) return;
    stopped = true;
    const message =
      detail === 'stalled'
        ? `${url}: no data for ${Math.round(stallTimeoutMs / 1000)} s`
        : detail === 'timeout'
          ? `${url}: not finished after ${Math.round(timeoutMs / 1000)} s`
          : `Download of ${url} was cancelled`;
    rejectStop(new RoutingError('network', message, detail ? { detail } : undefined));
    ctrl.abort();
    // A request sent elsewhere ignores our signal: drop its body instead (once
    // a reader holds it, the read loop below cancels the reader).
    opts.started?.then(
      (r) => r.body?.cancel().catch(() => {}),
      () => {},
    );
  };

  let warnTimer: Timer | undefined;
  let stallTimer: Timer | undefined;
  let stalled = false;
  const arm = () => {
    clearTimeout(warnTimer);
    clearTimeout(stallTimer);
    if (stalled) {
      stalled = false;
      onStall?.(false);
    }
    warnTimer = setTimeout(() => {
      if (stopped) return;
      stalled = true;
      onStall?.(true);
    }, stallWarnMs);
    stallTimer = setTimeout(() => halt('stalled'), stallTimeoutMs);
  };
  const overallTimer = setTimeout(() => halt('timeout'), timeoutMs);
  const onOuterAbort = () => halt(null);
  if (signal?.aborted) halt(null);
  else signal?.addEventListener('abort', onOuterAbort, { once: true });

  try {
    arm();
    let res: Response;
    try {
      res = await Promise.race([opts.started ?? fetch(url, { signal: ctrl.signal }), stop]);
    } catch (cause) {
      if (cause instanceof RoutingError) throw cause;
      throw new RoutingError('network', `Could not download ${url}`, { cause });
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      throw new RoutingError('network', `${url}: HTTP ${res.status}`);
    }
    const encoding = res.headers.get('content-encoding');
    const lengthHeader = res.headers.get('content-length');
    const parsed = lengthHeader === null ? NaN : Number(lengthHeader);
    const total = (encoding && encoding !== 'identity') || !(parsed >= 0) ? null : parsed;

    if (!res.body) {
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await Promise.race([res.arrayBuffer(), stop]));
      } catch (cause) {
        if (cause instanceof RoutingError) throw cause;
        throw new RoutingError('network', `Download of ${url} was interrupted`, { cause });
      }
      onProgress?.(bytes.length, total);
      return bytes;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    onProgress?.(0, total);
    try {
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), stop]);
        if (done) break;
        if (value.length === 0) continue;
        arm();
        chunks.push(value);
        loaded += value.length;
        onProgress?.(loaded, total);
      }
    } catch (cause) {
      reader.cancel().catch(() => {});
      if (cause instanceof RoutingError) throw cause;
      throw new RoutingError('network', `Download of ${url} was interrupted`, { cause });
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(loaded);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  } finally {
    stopped = true;
    clearTimeout(warnTimer);
    clearTimeout(stallTimer);
    clearTimeout(overallTimer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

export async function fetchJson(url: string, opts?: FetchOptions): Promise<unknown> {
  const bytes = await fetchBytes(url, opts);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (cause) {
    throw new RoutingError('corrupt', `${url} is not valid JSON`, { cause });
  }
}

export function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Gunzips with the platform's DecompressionStream, falling back to fflate
 * (old Safari, old Android WebView). Bytes that are not gzip are returned as
 * they are: some servers send .gz files with Content-Encoding: gzip, and the
 * browser has then already decompressed them.
 */
export async function gunzip(bytes: Uint8Array): Promise<ArrayBuffer> {
  if (!isGzip(bytes)) return toArrayBuffer(bytes);
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
      return await new Response(stream).arrayBuffer();
    } catch {
      // Fall through to fflate, which also tells corrupt data apart.
    }
  }
  try {
    const { gunzipSync } = await import('fflate');
    return toArrayBuffer(gunzipSync(bytes));
  } catch (cause) {
    if (cause instanceof RoutingError) throw cause;
    throw new RoutingError('corrupt', 'the road graph could not be decompressed', { cause });
  }
}

/** The exact bytes as a standalone ArrayBuffer (copying only when the view is partial). */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  return bytes.slice().buffer as ArrayBuffer;
}
