/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Vite + React config for Orbis — a 3D OSM city map.
// Vitest covers the pure logic (OSM tag parsing, click geometry, spatial index,
// footprint geometry, shell building) in a node environment; the map surface
// itself is exercised by scripts/shot.mjs.
export default defineConfig({
  plugins: [
    react(),
    // Offline-first PWA: the app shell is precached so it launches with no
    // network, and the city bundle under /tashkent/ is cached on first use so a
    // visited area keeps working fully offline (airplane mode). The bundle is far
    // too large to precache whole, so it is runtime-cached, not baked into the SW.
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['icon.svg', 'icon-maskable.svg'],
      manifest: {
        name: 'Orbis — 3D-карта Ташкента',
        short_name: 'Orbis',
        description: '3D-карта Ташкента на данных OpenStreetMap. Работает офлайн.',
        lang: 'ru',
        dir: 'ltr',
        theme_color: '#0a0d13',
        background_color: '#0a0d13',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell only — the /tashkent/ bundle is handled by runtimeCaching so
        // hundreds of tiles never bloat the precache manifest.
        globPatterns: ['**/*.{js,css,html}'],
        navigateFallback: 'index.html',
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/tashkent/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'tashkent-bundle-v1',
              expiration: { maxEntries: 5000, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
      // Keep the service worker out of `vite dev` so it never serves stale code
      // while developing; it is generated only for production builds.
      devOptions: { enabled: false },
    }),
  ],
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
    // The build scripts are tested too: the road graph is built there, and its
    // geometry is exactly the kind of code that is wrong in ways only a test
    // notices.
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
  },
});
