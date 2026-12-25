import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';


// Preload the two latin variable fonts every page uses (headings +
// body). Without this the browser only discovers them after the CSS
// downloads and parses, so text paints in a fallback font and swaps
// (LCP text re-paint). Hashed filenames are only known at bundle
// time, hence a transformIndexHtml plugin instead of a static link.
function preloadLatinFonts(): Plugin {
  return {
    name: 'preload-latin-fonts',
    transformIndexHtml(html, ctx) {
      if (!ctx.bundle) return html;
      const wanted = [
        /^assets\/fraunces-latin-wght-normal-[^/]+\.woff2$/,
        /^assets\/plus-jakarta-sans-latin-wght-normal-[^/]+\.woff2$/,
      ];
      const tags = Object.keys(ctx.bundle)
        .filter((name) => wanted.some((re) => re.test(name)))
        .map(
          (name) =>
            `<link rel="preload" href="/${name}" as="font" type="font/woff2" crossorigin />`
        );
      return html.replace('</head>', `${tags.join('\n    ')}\n  </head>`);
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    preloadLatinFonts(),
    VitePWA({
      registerType: 'autoUpdate',
      // Registration is done explicitly in src/main.tsx via
      // virtual:pwa-register (periodic update checks + reload when a new
      // SW takes control). The auto-injected registerSW.js only registers,
      // so open tabs kept running the old build after a deploy and lazy
      // route chunks 404'd once the old precache was cleaned up.
      injectRegister: false,
      includeAssets: [
        'favicon.ico',
        'favicon.svg',
        'apple-touch-icon.png',
        'pwa-192.png',
        'pwa-512.png',
        'pwa-512-maskable.png',
      ],
      manifest: {
        name: 'MealMate',
        short_name: 'MealMate',
        description:
          'AI-powered meal planner with pantry-aware recommendations, sustainability scoring, and weekly grocery lists.',
        theme_color: '#0f766e',
        background_color: '#0b1220',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/pwa-512-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // With injectRegister: false the plugin no longer implies these
        // from registerType: 'autoUpdate'; without them a new SW would
        // sit in "waiting" and never take control of open tabs.
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // Offline navigation fallback: opening or reloading any app
        // route with no connection serves the precached shell (which
        // then shows the offline notice) instead of the browser's
        // offline error page. API/static requests are never answered
        // with HTML.
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/static\//],
        // Heavy on-demand chunks (PDF export, recipe import, nutrition
        // charts, AI assistant) are not precached; they runtime-cache
        // below after first use, so offline still works for features
        // already opened once.
        globIgnores: [
          '**/pdf-*.js',
          '**/html2canvas*.js',
          '**/index.es-*.js',
          '**/RecipeImportModal-*.js',
          '**/AddRecipeModal-*.js',
          '**/NutritionCharts-*.js',
          '**/AiAssistant-*.js',
          '**/*.js.map',
        ],
        // Cache GET responses for read-only API endpoints so the planner UI is
        // still usable offline (week plans, recipes, capabilities).
        runtimeCaching: [
          {
            // Hashed build assets: cache-first is safe (new deploy =
            // new filenames) and keeps lazy chunks available offline
            // after their first load.
            urlPattern: ({ url }) => url.pathname.startsWith('/assets/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'mealmate-assets',
              expiration: { maxEntries: 80, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            // Recipes change through create/import/update/delete.
            // NetworkFirst keeps online lists/details current (a stale
            // list after delete was the bug); cache is offline fallback.
            // Favorites are account-specific: never serve one account's
            // favoritesOnly response to another from the shared SW cache.
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/api/recipes') &&
              url.searchParams.get('favoritesOnly') !== 'true',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'mealmate-api',
              networkTimeoutSeconds: 10,
              expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 },
            },
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/api/ai/capabilities'),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'mealmate-api',
              expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 },
            },
          },
        ],
      },
      devOptions: {
        enabled: false, // turn on if you want to test the SW in `npm run dev`
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 3000,
    open: false,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/static': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'build',
    sourcemap: true,
    rollupOptions: {
      output: {
        // Stable vendor chunks: app-code deploys no longer bust the
        // cache for React/router/query/motion.
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-router': ['react-router-dom'],
          'vendor-query': ['@tanstack/react-query'],
          'vendor-motion': ['framer-motion'],
          'vendor-http': ['axios'],
        },
      },
    },
  },
  // `vite preview` serves the production build locally; mirror the dev
  // proxy so the same-origin /api the production code uses still reaches
  // the local API server instead of the SPA fallback.
  preview: {
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/static': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
});
