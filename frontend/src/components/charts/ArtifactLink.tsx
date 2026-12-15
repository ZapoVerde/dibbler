/**
 * @file frontend/src/components/charts/ArtifactLink.tsx
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — downloads an authenticated artifact from a Markdown link
 * @description
 * A Python run can produce a CSV, an XLSX, or a PDF, which the model references as
 * `[name](artifact://<id>)`. A plain `<a href>` cannot carry the bearer key and the artifact route
 * requires it, so the link is a button in disguise: on click it fetches the bytes with the same
 * auth header every other call uses, then hands them to the browser as a download. That keeps
 * API-key mode working without exposing the artifact route, and under Cloudflare Access the fetch
 * still carries the Access cookie.
 *
 * @api-declaration
 * ArtifactLink — props: { artifactId, filename, children, apiKey }
 *
 * @contract
 *   assertions:
 *     purity:          impure (fetch, object URL, DOM click)
 *     state_ownership: []
 *     external_io:     [the orchestrator's artifact route]
 */

import { useState, type ReactNode } from 'react';
import './ChartBlock.css';

interface ArtifactLinkProps {
  artifactId: string;
  filename: string;
  apiKey: string | null;
  children: ReactNode;
}

export default function ArtifactLink({ artifactId, filename, apiKey, children }: ArtifactLinkProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/v1/artifacts/${encodeURIComponent(artifactId)}`, {
        headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      });
      if (!res.ok) throw new Error(`artifact request returned ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      // The click is synchronous with the URL's creation; revoke on the next task so the browser
      // has already started the download.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'could not download this file');
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="artifact-link">
      <button type="button" className="artifact-link-button" onClick={() => void download()} disabled={busy}>
        {children}
        {busy ? ' …' : ''}
      </button>
      {error ? <span className="chart-block-error"> {error}</span> : null}
    </span>
  );
}
