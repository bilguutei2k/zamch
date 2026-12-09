import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GRAPH_FILE } from './format';

/** index.html's inline script that asks for the road network early. */
function earlyScript(): string {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const found = scripts.find((s) => s.includes('zamchGraph'));
  if (!found) throw new Error('no early graph request in index.html');
  return found;
}

/** Runs the inline script on a page at `href`; returns what it asked for. */
function run(href: string): { asked: string[]; left: { url: string; res: Promise<unknown> } | undefined } {
  const asked: string[] = [];
  const win: Record<string, unknown> = {
    fetch: (url: string) => {
      asked.push(url);
      return Promise.resolve(new Response(''));
    },
  };
  const url = new URL(href);
  vi.stubGlobal('window', win);
  vi.stubGlobal('location', { hash: url.hash, href });
  vi.stubGlobal('document', { baseURI: href, documentElement: { setAttribute() {} }, querySelectorAll: () => [] });
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('fetch', win.fetch);
  new Function(earlyScript())();
  return { asked, left: win.zamchGraph as { url: string; res: Promise<unknown> } | undefined };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the early request for the road network (index.html)', () => {
  it('asks for the graph file the app reads, next to the page, on a link with both ends', () => {
    const { asked, left } = run('https://x.test/zamch/#/?a=n27547986&b=47.9,106.9&p=paved');
    expect(asked).toEqual([`https://x.test/zamch/data/${GRAPH_FILE}`]);
    expect(left?.url).toBe(asked[0]);
    expect(left?.res).toBeInstanceOf(Promise);
  });

  it('asks for nothing without both ends, or on another screen', () => {
    for (const href of [
      'https://x.test/zamch/',
      'https://x.test/zamch/#/',
      'https://x.test/zamch/#/?a=n1',
      'https://x.test/zamch/#/?b=n1&a=',
      'https://x.test/zamch/#/tuhai?a=n1&b=n2',
    ]) {
      const { asked, left } = run(href);
      expect(asked, href).toEqual([]);
      expect(left, href).toBeUndefined();
    }
  });
});
