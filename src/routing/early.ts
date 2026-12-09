/**
 * The road network requested by index.html's first inline script when the
 * page opens on a trip (a shared link with both ends): the largest file the
 * first answer needs starts at once, not after the app's script, places.json
 * and the outline (a11y-perf-2). RoutingClient.load takes the request over,
 * reads it here on the page and transfers the bytes to the routing worker,
 * so the file is downloaded once.
 *
 * The inline script sets, for a hash «#/?a=…&b=…» (early.test.ts runs it):
 *
 *   window.zamchGraph = { url, res: fetch(url, { priority: 'low' }) }
 *
 * with url = new URL('data/' + GRAPH_FILE, document.baseURI).href. Low
 * priority: the app's own script, styles and font come first.
 */

export interface EarlyGraph {
  /** Absolute URL of the graph file. */
  url: string;
  /** The request in flight (or settled). */
  res: Promise<Response>;
}

declare global {
  interface Window {
    zamchGraph?: EarlyGraph;
  }
}

/**
 * The page's early request for `url` (absolute), handed over once: a second
 * call, or a call for another URL, gets null and downloads the file itself.
 */
export function takeEarlyGraph(url: string): Promise<Response> | null {
  if (typeof window === 'undefined') return null;
  const early = window.zamchGraph;
  if (!early || early.url !== url || !(early.res instanceof Promise)) return null;
  delete window.zamchGraph;
  return early.res;
}

