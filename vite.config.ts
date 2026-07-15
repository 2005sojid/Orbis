/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite + React config for the Toshkent 3D map.
// Vitest covers the pure logic (OSM tag parsing, click geometry, spatial index)
// in a node environment; the map surface itself is exercised by scripts/shot.mjs.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
  },
  build: {
    rollupOptions: {
      output: {
        // MapLibre is the bulk of the bundle and changes far less often than app
        // code — its own chunk stays cached across deploys.
        manualChunks: { maplibre: ['maplibre-gl'] },
      },
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
