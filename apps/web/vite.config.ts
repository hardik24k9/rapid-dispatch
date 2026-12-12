import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defaultServerConditions, defineConfig } from 'vite';

import {
  DEV_SERVER_SECURITY_HEADERS,
  PREVIEW_SECURITY_HEADERS,
  resolveApiProxyTarget,
  rewriteApiPath,
} from './server-config.ts';

/**
 * The API listens on loopback only and has no authentication. The dashboard calls it through
 * this same-origin `/api` proxy, so the browser never needs CORS. The target is the API's
 * loopback-published port (Compose or `npm run dev`); set API_PROXY_TARGET to use another
 * loopback port, for example http://127.0.0.1:13000 for the isolated Docker smoke-test stack.
 */
const apiProxy = {
  '/api': {
    target: resolveApiProxyTarget(process.env['API_PROXY_TARGET']),
    changeOrigin: true,
    rewrite: rewriteApiPath,
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // Use the shared contracts' TypeScript sources directly.
    conditions: ['source', ...defaultClientConditions],
  },
  ssr: {
    resolve: {
      conditions: ['source', ...defaultServerConditions],
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: apiProxy,
    headers: { ...DEV_SERVER_SECURITY_HEADERS },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    proxy: apiProxy,
    headers: { ...PREVIEW_SECURITY_HEADERS },
  },
  build: {
    sourcemap: false,
  },
});
