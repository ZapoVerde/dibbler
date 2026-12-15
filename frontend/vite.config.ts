import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// Dev-only convenience: `npm run dev` here talks to a real deployed (or locally running)
// orchestrator instead of needing a full Docker rebuild per change. Production doesn't use this
// at all — the built dist/ is served directly by the orchestrator itself (httpServer.ts).
const proxyTarget = process.env.DIBBLER_DEV_PROXY_TARGET ?? 'http://127.0.0.1:8787';

const src = fileURLToPath(new URL('./src', import.meta.url));
const plugins = fileURLToPath(new URL('../plugins', import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    // A drop-in package lives outside this tree, so a bare `react` import (including the
    // jsx-runtime the React plugin injects) would resolve from the package's real path and find
    // nothing. Dedupe pins React to this app's copy, which is also what keeps one hooks instance.
    dedupe: ['react', 'react-dom'],
    // The plugin-UI seam (docs/modularity.md §6, gap 2). A package under plugins/<id>/ui is
    // compiled by this build, and it imports the app's primitives and API client through these two
    // aliases rather than climbing out of its own tree with `../../../..`. Both sides are named
    // here rather than inferred, so "what may a plugin's UI reach" has one answer to read.
    //
    // The reverse direction is a plain relative import in App.tsx, which is deliberate: the app
    // knows which packages it renders, and a package does not know it is being rendered.
    alias: {
      '@dibbler/frontend': src,
      '@plugins': plugins,
    },
  },
  server: {
    proxy: {
      '/v1': proxyTarget,
      '/healthz': proxyTarget,
    },
  },
});
