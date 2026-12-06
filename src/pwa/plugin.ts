/**
 * Vite plugins for the offline app:
 *
 * - `zamch:service-worker` (build only): after the bundle is written, lists
 *   every file in the output directory, hashes it, bundles src/pwa/sw.ts on
 *   its own (IIFE, no imports) and writes dist/sw.js with the precache
 *   manifest in front of it.
 * - `zamch:gzip-as-stored` (dev and preview servers): serves `*.gz` files
 *   the way GitHub Pages does, as `application/gzip` bytes without
 *   `Content-Encoding`, so local runs see what production sees.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { build, type Plugin, type ResolvedConfig } from 'vite';
import { MANIFEST_GLOBAL, REVISION_LENGTH, SW_FILE, type PrecacheEntry, type SwManifest } from './config.ts';

/** Data files the app needs offline; a missing one is a warning, not an error. */
export const EXPECTED_DATA = ['data/graph.bin.gz', 'data/places.json', 'data/fuel.json', 'data/meta.json'];

/** Downloaded on first install only if it can be (see PrecacheEntry.optional). */
export const OPTIONAL_DATA = ['data/graph.bin.gz'];

/** Output files that are never precached. Paths are relative, with forward slashes. */
export const DEFAULT_EXCLUDE: readonly RegExp[] = [
  /\.map$/,
  /(^|\/)\./, // dotfiles (.nojekyll, .DS_Store)
  /^sw\.js$/,
  /^404\.html$/,
  /^CNAME$/,
  /^robots\.txt$/,
  /^sitemap\.xml$/,
  /\.LICENSE\.txt$/,
  /^og[\w-]*\.(?:png|jpe?g|webp)$/, // social preview images
];

/** A shell file this large is probably not meant to be precached; say so in the build log. */
const LARGE_SHELL_FILE = 1.5 * 1024 * 1024;

export interface PwaOptions {
  /** Service worker entry, relative to the Vite root. Default src/pwa/sw.ts. */
  entry?: string;
  exclude?: readonly RegExp[];
  navigationFallback?: string;
}

export interface CollectOptions {
  exclude?: readonly RegExp[];
  navigationFallback?: string;
  warn?: (message: string) => void;
}

export function revisionOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, REVISION_LENGTH);
}

/** Files under dir as sorted relative paths with forward slashes. */
export async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const dirents = await fs.readdir(path.join(dir, rel), { withFileTypes: true });
    for (const d of dirents) {
      const child = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) await walk(child);
      else if (d.isFile()) out.push(child);
    }
  };
  await walk('');
  return out.toSorted();
}

async function entryFor(outDir: string, rel: string, optional: boolean): Promise<PrecacheEntry> {
  const bytes = await fs.readFile(path.join(outDir, rel));
  const entry: PrecacheEntry = { url: rel, revision: revisionOf(bytes), size: bytes.byteLength };
  if (rel.endsWith('.gz')) {
    // Accept the decompressed body too, for servers that add Content-Encoding: gzip.
    try {
      entry.alt = [revisionOf(gunzipSync(bytes))];
    } catch {
      // Not actually gzip; only the stored bytes are accepted.
    }
  }
  if (optional) entry.optional = true;
  return entry;
}

/** The precache manifest for a build output directory, without its version. */
export async function collectPrecache(outDir: string, opts: CollectOptions = {}): Promise<Omit<SwManifest, 'version'>> {
  const exclude = opts.exclude ?? DEFAULT_EXCLUDE;
  const navigationFallback = opts.navigationFallback ?? 'index.html';
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const files = await listFiles(outDir);
  const shell: PrecacheEntry[] = [];
  const data: PrecacheEntry[] = [];
  for (const rel of files) {
    if (exclude.some((re) => re.test(rel))) continue;
    if (rel.startsWith('data/')) data.push(await entryFor(outDir, rel, OPTIONAL_DATA.includes(rel)));
    else shell.push(await entryFor(outDir, rel, false));
  }
  if (!shell.some((e) => e.url === navigationFallback)) {
    throw new Error(`[zamch:service-worker] ${navigationFallback} is missing from the build output`);
  }
  for (const rel of EXPECTED_DATA) {
    if (!data.some((e) => e.url === rel)) {
      warn(`[zamch:service-worker] ${rel} not found; it is left out of the precache (run \`npm run data\` first)`);
    }
  }
  for (const e of shell) {
    if (e.size > LARGE_SHELL_FILE) warn(`[zamch:service-worker] precaching a large file: ${e.url} (${kb(e.size)})`);
  }
  return { shell, data, navigationFallback };
}

/** Bundles the worker entry into one self-contained classic script. */
export async function bundleServiceWorker(entry: string, root: string): Promise<string> {
  const result = await build({
    configFile: false,
    root,
    mode: 'production',
    logLevel: 'warn',
    publicDir: false,
    build: {
      write: false,
      copyPublicDir: false,
      emptyOutDir: false,
      minify: true,
      sourcemap: false,
      target: 'es2020',
      reportCompressedSize: false,
      lib: { entry, formats: ['iife'], name: 'zamchServiceWorker', fileName: () => SW_FILE },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  for (const o of outputs) {
    if (!('output' in o)) continue;
    const chunk = o.output.find((c) => c.type === 'chunk');
    if (chunk && chunk.type === 'chunk') return chunk.code;
  }
  throw new Error('[zamch:service-worker] bundling the service worker produced no code');
}

export function manifestVersion(code: string, manifest: Omit<SwManifest, 'version'>): string {
  return createHash('sha256').update(code).update(JSON.stringify(manifest)).digest('hex').slice(0, 12);
}

export function renderServiceWorker(manifest: SwManifest, code: string): string {
  return `self.${MANIFEST_GLOBAL}=${JSON.stringify(manifest)};\n${code}`;
}

function totalSize(list: readonly PrecacheEntry[]): number {
  return list.reduce((s, e) => s + e.size, 0);
}

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function serviceWorkerPlugin(options: PwaOptions = {}): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'zamch:service-worker',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    async closeBundle(error?: Error) {
      // A failed build reports its own error; do not add a confusing second one.
      if (error || config.build.ssr || config.build.write === false) return;
      const outDir = path.resolve(config.root, config.build.outDir);
      const entry = path.resolve(config.root, options.entry ?? 'src/pwa/sw.ts');
      const partial = await collectPrecache(outDir, {
        exclude: options.exclude,
        navigationFallback: options.navigationFallback,
        warn: (m) => config.logger.warn(m),
      });
      const code = await bundleServiceWorker(entry, config.root);
      const manifest: SwManifest = { version: manifestVersion(code, partial), ...partial };
      await fs.writeFile(path.join(outDir, SW_FILE), renderServiceWorker(manifest, code));
      config.logger.info(
        `[zamch:service-worker] ${SW_FILE} ${manifest.version}: ` +
          `${manifest.shell.length} shell files (${kb(totalSize(manifest.shell))}), ` +
          `${manifest.data.length} data files (${kb(totalSize(manifest.data))})`,
      );
    },
  };
}

/**
 * Rewrites the response headers of `*.gz` requests: no Content-Encoding, and
 * Content-Type application/gzip. Vite's static server would otherwise mark
 * them as gzip-encoded and the browser would hand the app decompressed bytes.
 */
export function gzipAsStoredMiddleware(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const pathname = (req.url ?? '').split(/[?#]/)[0];
  if (pathname.endsWith('.gz')) {
    const writeHead = res.writeHead;
    res.writeHead = function (this: ServerResponse, ...args: unknown[]) {
      for (const arg of args) {
        if (arg && typeof arg === 'object' && !Array.isArray(arg)) {
          const headers = arg as Record<string, unknown>;
          for (const name of Object.keys(headers)) {
            const lower = name.toLowerCase();
            if (lower === 'content-encoding' || lower === 'content-type') delete headers[name];
          }
        }
      }
      this.removeHeader('Content-Encoding');
      this.setHeader('Content-Type', 'application/gzip');
      return (writeHead as (...a: unknown[]) => ServerResponse).apply(this, args);
    } as ServerResponse['writeHead'];
  }
  next();
}

export function gzipAsStoredPlugin(): Plugin {
  return {
    name: 'zamch:gzip-as-stored',
    configureServer(server) {
      server.middlewares.use(gzipAsStoredMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(gzipAsStoredMiddleware);
    },
  };
}

/** Everything the offline app needs from Vite. */
export function pwa(options: PwaOptions = {}): Plugin[] {
  return [serviceWorkerPlugin(options), gzipAsStoredPlugin()];
}
