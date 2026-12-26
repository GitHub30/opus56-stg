import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// GitHub Pages serves a project site from /<repo>/. Override with BASE_PATH=/ for a custom domain.
const base = process.env.BASE_PATH ?? '/opus56-stg/';

export default defineConfig(({ isSsrBuild }) => ({
  base,
  resolve: {
    alias: {
      '~': fileURLToPath(new URL('./src', import.meta.url)),
      '#shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? '0.0.0'),
  },
  worker: { format: 'es' },
  build: {
    target: ['chrome111', 'edge111', 'firefox128', 'safari16.4'],
    cssCodeSplit: true,
    manifest: !isSsrBuild,
    copyPublicDir: !isSsrBuild,
    // The libraries in the bundle ask for their licences to travel with them.
    license: isSsrBuild ? false : { fileName: 'licenses.txt' },
    modulePreload: { polyfill: false },
    reportCompressedSize: true,
    assetsInlineLimit: 0,
    // The editor chunk carries the demuxer and muxer. It is only fetched once a recording or file is opened.
    chunkSizeWarningLimit: 700,
  },
  server: { port: 5173 },
}));
