import { RoutingError } from './errors';

/**
 * Downloads a file as bytes, reporting progress per chunk. `total` is the
 * Content-Length when the server sent one for the bytes we actually receive
 * (null when the response is content-encoded, since the browser then hands
 * us more bytes than the header says).
 */
export async function fetchBytes(
  url: string,
  onProgress?: (loaded: number, total: number | null) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (cause) {
    throw new RoutingError('network', `Could not download ${url}`, { cause });
  }
  if (!res.ok) throw new RoutingError('network', `${url}: HTTP ${res.status}`);
  const encoding = res.headers.get('content-encoding');
  const lengthHeader = res.headers.get('content-length');
  const parsed = lengthHeader === null ? NaN : Number(lengthHeader);
  const total = (encoding && encoding !== 'identity') || !(parsed >= 0) ? null : parsed;

  try {
    if (!res.body) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      onProgress?.(bytes.length, total);
      return bytes;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    onProgress?.(0, total);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      onProgress?.(loaded, total);
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(loaded);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  } catch (cause) {
    throw new RoutingError('network', `Download of ${url} was interrupted`, { cause });
  }
}

export async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const bytes = await fetchBytes(url, undefined, signal);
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
    throw new RoutingError('corrupt', 'graph.bin.gz could not be decompressed', { cause });
  }
}

/** The exact bytes as a standalone ArrayBuffer (copying only when the view is partial). */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  return bytes.slice().buffer as ArrayBuffer;
}
