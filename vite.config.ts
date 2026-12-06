import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { pwa } from './src/pwa/plugin.ts';

export default defineConfig({
  base: './',
  plugins: [preact(), pwa()],
  build: {
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
  worker: { format: 'es' },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
} as never);
