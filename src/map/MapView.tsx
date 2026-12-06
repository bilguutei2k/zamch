/**
 * The map panel. Its space is reserved by CSS from the first paint; MapLibre
 * is imported after first paint (its own chunk). Without WebGL 2 the panel
 * says so in words and the rest of the planner works as before.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Place } from '../contracts';
import type { Theme } from '../app/theme';
import type { MapEngine, MapTrip } from './engine';

export type { MapTrip };

interface Props {
  theme: Theme;
  places: readonly Place[] | null;
  trip: MapTrip | null;
  /** Use two-finger panning (the map sits in the page flow on phones). */
  cooperative: boolean;
}

type Status = 'waiting' | 'ready' | 'no-webgl' | 'failed';

export function hasWebGL2(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!canvas.getContext('webgl2');
  } catch {
    return false;
  }
}

function afterFirstPaint(fn: () => void): () => void {
  let idle: number | undefined;
  const raf = requestAnimationFrame(() => {
    const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
      .requestIdleCallback;
    idle = ric ? ric(fn, { timeout: 1200 }) : window.setTimeout(fn, 150);
  });
  return () => {
    cancelAnimationFrame(raf);
    if (idle !== undefined) {
      const cic = (window as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (cic) cic(idle);
      clearTimeout(idle);
    }
  };
}

export function MapView({ theme, places, trip, cooperative }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const engine = useRef<MapEngine | null>(null);
  const [status, setStatus] = useState<Status>('waiting');
  const latest = useRef({ theme, places, trip });
  latest.current = { theme, places, trip };

  useEffect(() => {
    if (!hasWebGL2()) {
      setStatus('no-webgl');
      return;
    }
    let cancelled = false;
    const cancel = afterFirstPaint(() => {
      import('./engine')
        .then(({ createMapEngine }) => {
          if (cancelled || !container.current) return;
          const { theme: t, places: p, trip: tr } = latest.current;
          const e = createMapEngine(container.current, { theme: t, cooperative });
          e.setPlaces(p);
          e.setTrip(tr);
          engine.current = e;
          setStatus('ready');
        })
        .catch((err: unknown) => {
          console.error('Map failed to start', err);
          if (!cancelled) setStatus('failed');
        });
    });
    return () => {
      cancelled = true;
      cancel();
      engine.current?.destroy();
      engine.current = null;
    };
    // The engine is created once; later prop changes go through the effects below.
  }, []);

  useEffect(() => engine.current?.setTheme(theme), [theme, status]);
  useEffect(() => engine.current?.setPlaces(places), [places, status]);
  useEffect(() => engine.current?.setTrip(trip), [trip, status]);

  return (
    <div class="map" data-status={status}>
      <div class="map__canvas" ref={container} />
      {status === 'no-webgl' && (
        <p class="map__fallback">
          Энэ төхөөрөмж эсвэл хөтөч газрын зураг харуулах боломжгүй (WebGL 2 дэмждэггүй). Зам, цаг агаарын
          тооцоо доор бүрэн харагдана.
        </p>
      )}
      {status === 'failed' && (
        <p class="map__fallback">
          Газрын зургийг ачаалж чадсангүй. Зам, цаг агаарын тооцоо доор бүрэн харагдана.
        </p>
      )}
      <p class="map__attr">
        ©{' '}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
          OpenStreetMap
        </a>{' '}
        ·{' '}
        <a href="https://openfreemap.org" target="_blank" rel="noopener">
          OpenFreeMap
        </a>{' '}
        ·{' '}
        <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">
          OpenMapTiles
        </a>{' '}
        ·{' '}
        <a href="https://open-meteo.com/" target="_blank" rel="noopener">
          Open-Meteo
        </a>
      </p>
    </div>
  );
}
