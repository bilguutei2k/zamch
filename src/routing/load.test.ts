import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoutingError } from './errors';
import { DOWNLOAD_TIMEOUT_MS, STALL_TIMEOUT_MS, STALL_WARN_MS, fetchBytes } from './load';

const GRAPH_URL = 'https://example.test/data/graph.bin.gz';
const FAST = { stallWarnMs: 40, stallTimeoutMs: 250, timeoutMs: 5000 };

/**
 * A response body that sends the given chunks, waiting `gaps[i]` ms before
 * chunk i (Infinity: never sends it). Records whether it was cancelled.
 */
function scripted(chunks: number[], gaps: number[]) {
  const state = { cancelled: false, signal: null as AbortSignal | null };
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    state.signal = init?.signal ?? null;
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(ctrl) {
        if (i >= chunks.length) {
          ctrl.close();
          return;
        }
        const gap = gaps[i] ?? 0;
        if (gap === Infinity) return new Promise<void>(() => {});
        if (gap > 0) await new Promise((r) => setTimeout(r, gap));
        ctrl.enqueue(new Uint8Array(chunks[i]).fill(i + 1));
        i++;
      },
      cancel() {
        state.cancelled = true;
      },
    });
    const total = chunks.reduce((a, b) => a + b, 0);
    return new Response(body, { headers: { 'content-length': String(total) } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return state;
}

async function rejection(p: Promise<unknown>): Promise<RoutingError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(RoutingError);
    return e as RoutingError;
  }
  throw new Error('expected a rejection');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('fetchBytes', () => {
  it('has sane default clocks', () => {
    expect(STALL_WARN_MS).toBeLessThan(STALL_TIMEOUT_MS);
    expect(STALL_TIMEOUT_MS).toBe(20_000);
    expect(DOWNLOAD_TIMEOUT_MS).toBeGreaterThanOrEqual(5 * 60_000);
  });

  it('fails as stalled when the server never answers', async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      // Like a dead mobile link: never resolves, never rejects (ignores the abort too).
      void init;
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal('fetch', fetchMock);
    const stalls: boolean[] = [];
    const t0 = performance.now();
    const err = await rejection(fetchBytes(GRAPH_URL, { ...FAST, onStall: (s) => stalls.push(s) }));
    expect(performance.now() - t0).toBeGreaterThanOrEqual(240);
    expect(err.kind).toBe('network');
    expect(err.detail).toBe('stalled');
    expect(stalls).toEqual([true]);
    // The request itself is cancelled, so the browser drops the connection.
    const signal = fetchMock.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(true);
  });

  it('fails as stalled when bytes stop coming mid-way, and cancels the body', async () => {
    const state = scripted([100, 100, 100], [0, 0, Infinity]);
    const progress: number[] = [];
    const stalls: boolean[] = [];
    const err = await rejection(
      fetchBytes(GRAPH_URL, { ...FAST, onProgress: (l) => progress.push(l), onStall: (s) => stalls.push(s) }),
    );
    expect(err.detail).toBe('stalled');
    expect(err.kind).toBe('network');
    expect(progress).toEqual([0, 100, 200]);
    expect(stalls).toEqual([true]);
    expect(state.signal?.aborted).toBe(true);
  });

  it('reports a pause as a stall and carries on when bytes come back', async () => {
    scripted([10, 10, 10], [0, 120, 0]);
    const stalls: boolean[] = [];
    const bytes = await fetchBytes(GRAPH_URL, { ...FAST, onStall: (s) => stalls.push(s) });
    expect(bytes.length).toBe(30);
    expect(Array.from(bytes.subarray(18, 22))).toEqual([2, 2, 3, 3]);
    expect(stalls).toEqual([true, false]);
  });

  it('gives up on a download that trickles past the overall timeout', async () => {
    scripted(Array.from({ length: 100 }, () => 1), Array.from({ length: 100 }, () => 15));
    const err = await rejection(fetchBytes(GRAPH_URL, { ...FAST, timeoutMs: 120 }));
    expect(err.kind).toBe('network');
    expect(err.detail).toBe('timeout');
  });

  it('stops quietly when the caller aborts', async () => {
    scripted([10, 10], [0, Infinity]);
    const ctrl = new AbortController();
    const p = fetchBytes(GRAPH_URL, { ...FAST, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 10);
    const err = await rejection(p);
    expect(err.kind).toBe('network');
    expect(err.detail).toBeUndefined();
    const already = await rejection(fetchBytes(GRAPH_URL, { ...FAST, signal: AbortSignal.abort() }));
    expect(already.kind).toBe('network');
  });

  it('leaves no clock running after it is done', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))),
    );
    const stalls: boolean[] = [];
    const p = fetchBytes(GRAPH_URL, { onStall: (s) => stalls.push(s) });
    await vi.advanceTimersByTimeAsync(0);
    expect((await p).length).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS);
    expect(stalls).toEqual([]);
  });

  it('turns HTTP errors and failed requests into network errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })));
    const http = await rejection(fetchBytes(GRAPH_URL, FAST));
    expect(http.kind).toBe('network');
    expect(http.detail).toBeUndefined();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    expect((await rejection(fetchBytes(GRAPH_URL, FAST))).kind).toBe('network');
  });
});
