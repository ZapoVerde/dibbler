/**
 * @file frontend/src/components/charts/ArtifactImage.tsx
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — loads an authenticated artifact and renders it as an object URL
 * @description
 * A plain <img src="/v1/artifacts/id"> cannot carry the app's bearer key, and in API-key mode the
 * artifact route will reject it. This component fetches the bytes with the same auth header every
 * other call uses, turns them into a blob URL, and revokes that URL on unmount. Under Cloudflare
 * Access the fetch also carries the Access cookie automatically, so both auth paths work.
 *
 * The artifact is not the canonical record (principles.md §1): it is a derived chart or table
 * export, deletable on expiry. The alt text and caption come from the document, not the bytes.
 *
 * @api-declaration
 * ArtifactImage — props: { artifactId: string; alt: string; apiKey: string | null }
 *
 * @contract
 *   assertions:
 *     purity:          impure (fetch, object URLs, DOM)
 *     state_ownership: [the current object URL]
 *     external_io:     [the orchestrator's artifact route]
 */

import { useEffect, useState } from 'react';
import './ChartBlock.css';

interface ArtifactImageProps {
  artifactId: string;
  alt: string;
  apiKey: string | null;
}

export default function ArtifactImage({ artifactId, alt, apiKey }: ArtifactImageProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;

    setUrl(null);
    setError(null);

    fetch(`/v1/artifacts/${encodeURIComponent(artifactId)}`, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`artifact request returned ${res.status}`);
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'could not load this image');
      });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [artifactId, apiKey]);

  if (error) {
    return (
      <p className="chart-block-error" role="status">
        {error}
      </p>
    );
  }
  if (!url) {
    return <p className="chart-block-loading">Loading image…</p>;
  }
  return <img className="artifact-image" src={url} alt={alt} />;
}
