import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'favicon.png',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'glacetor-emblem.png',
          'glacetor-logo-white.png',
          'glacetor-logo-transparent.png',
        ],
        manifest: {
          id: '/',
          name: 'Glacetor Remedies Business Management System',
          short_name: 'Glacetor BMS',
          description:
            'Enterprise ERP, Field Force GPS Tracking, Attendance, Pharmaceutical Inventory, Sales and Reporting for Glacetor Remedies Pvt. Ltd.',
          theme_color: '#0F2744',
          background_color: '#FFFFFF',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/([abc]\.)?tile\.openstreetmap\.org\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'osm-base-tiles',
                expiration: {
                  maxEntries: 500,
                  maxAgeSeconds: 60 * 60 * 24 * 14,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
      {
        name: 'disable-hmr-websocket-when-off',
        apply: 'serve',
        enforce: 'post',
        transform(code: string, id: string) {
          if (process.env.ENABLE_HMR === 'true') {
            return null;
          }
          const normalized = id.replace(/\\/g, '/');
          if (
            (normalized.endsWith('/@vite/client') ||
              normalized.endsWith('vite/dist/client/client.mjs')) &&
            code.includes('transport.connect(createHMRHandler(handleMessage))')
          ) {
            const transformed = code
              .replace(
                'const hmrClient = new HMRClient(',
                'const __noopHmrTransport = { connect: async () => {}, disconnect: async () => {}, send: async () => {}, invoke: async () => undefined };\nconst hmrClient = new HMRClient('
              )
              .replace(
                '}, transport, async function importUpdatedModule',
                '}, __noopHmrTransport, async function importUpdatedModule'
              )
              .replace(
                'transport.connect(createHMRHandler(handleMessage));',
                '/* HMR disabled: WebSocket connection skipped */'
              )
              .replace(
                'setupForwardConsoleHandler(transport, forwardConsole);',
                'setupForwardConsoleHandler(__noopHmrTransport, forwardConsole);'
              );
            return {
              code: transformed,
              map: null,
            };
          }
          return null;
        },
      },
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.ENABLE_HMR === 'true' ? {} : false,
      ws: process.env.ENABLE_HMR === 'true' ? {} : false,
      watch: process.env.ENABLE_HMR === 'true' ? {} : null,
    },
  };
});
