import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { webSecurityHeaders } from './src/site/headers.js';
import { siteUrlOf } from './src/site/seo.js';
import { sitePlugin } from './src/site/vite-plugin.js';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ mode }) => {
  // Public variables only (the same prefix as envPrefix below), for the site pages' links and the
  // hosting headers. The browser code validates them again when it starts (src/env.ts).
  const env = loadEnv(mode, here('.'), 'VITE_PUBLIC_');
  const siteUrl = siteUrlOf(env['VITE_PUBLIC_SITE_URL']);
  const apiUrl = env['VITE_PUBLIC_API_URL'] === '' ? undefined : env['VITE_PUBLIC_API_URL'];
  return {
    plugins: [react(), sitePlugin({ siteUrl, apiUrl })],
    // Only VITE_PUBLIC_* variables reach the browser bundle. Must match PUBLIC_CLIENT_ENV_PREFIX
    // in packages/contracts/src/env.ts. Server variables must never be read here.
    envPrefix: 'VITE_PUBLIC_',
    resolve: {
      // Workspace packages are bundled and tested from source, so they need no prior build.
      alias: [
        {
          find: /^@livetables\/contracts$/,
          replacement: here('../../packages/contracts/src/index.ts'),
        },
        {
          find: /^@livetables\/engine$/,
          replacement: here('../../packages/engine/src/index.ts'),
        },
      ],
    },
    // The end-to-end tests write a build and traces under e2e/dist: without this, running them
    // reloads every open dev page, and an unsaved local workbook with it.
    server: { watch: { ignored: ['**/e2e/dist/**'] } },
    build: {
      // The app, and the site pages (P49) as static pages of their own.
      rolldownOptions: {
        input: {
          app: here('index.html'),
          home: here('home/index.html'),
          terms: here('terms/index.html'),
          privacy: here('privacy/index.html'),
        },
      },
    },
    // `vite preview` (the end-to-end tests) sends the hosting's security headers.
    preview: { headers: { ...webSecurityHeaders(apiUrl) } },
    test: {
      include: ['src/**/*.test.{ts,tsx}'],
      // Load the stylesheets as real text (tests check the design tokens in them).
      css: { include: [/\/src\/styles\/[^/]+\.css(\?.*)?$/] },
    },
  };
});
