/**
 * @file frontend/src/main.tsx
 * @stamp 2026-11-09
 * @architectural-role Orchestrator — the browser entry point: create the React root and hand off to App
 * @description
 * This is the boot sequence, not a component. It finds the `#root` element that `index.html`
 * provides, creates the React root on it, and renders `<App />` once inside `StrictMode`. That is
 * the whole handoff; everything the app does afterwards lives in `App` and below it.
 *
 * It deliberately owns nothing: no router, no providers, no error boundary, no state and no
 * configuration. Adding any of those here would make the entry point a second place where the
 * app's shape is decided, so they belong in `App` where the tree is already visible.
 *
 * The non-null assertion on `document.getElementById('root')` is the one contract this module
 * relies on: a missing root is a broken `index.html`, which should fail loudly at boot rather than
 * silently render nowhere.
 *
 * @api-declaration
 *   nothing — this module runs for its side effect when the bundle is evaluated: it looks up `#root`,
 *   creates the React root, and renders `<StrictMode><App /></StrictMode>` into it.
 *
 * @contract
 *   assertions:
 *     purity:          impure (mounts the React root into the DOM once at boot)
 *     state_ownership: []
 *     external_io:     [the browser DOM root element]
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
