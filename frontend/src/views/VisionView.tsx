/**
 * @file frontend/src/views/VisionView.tsx
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — owns the loaded vision images, config, filters, and upload
 * @description
 * The vision feed's stateful owner. It loads the config, model catalogs, image feed, line items,
 * and authenticated thumbnails; it holds the filters and the in-flight upload; and it composes the
 * presentational panels. Display formatting lives in visionFormat.ts, browser file reading in
 * visionFiles.ts, and the render sections under vision/, so this file is only state, effects, and
 * the calls to api/client that keep that state current.
 *
 * Order matters: upload, feed, and the selected image's detail come first because they are the
 * page's work, and the Reader setup is the last, collapsed disclosure. It used to open the page,
 * which put a prompt most visits never edit in front of the images.
 *
 * @api-declaration
 * VisionView — the /vision route; takes apiKey and renders the feed or its loading state.
 * @contract
 *   assertions:
 *     purity:          impure (fetches config, images, lines, and thumbnails; uploads files)
 *     state_ownership: [config, catalogs, model filter, prompt, selected/fallback models, image feed, totals, type/status filters, selection, line items, thumbnail object URLs, loading/saving/uploading flags, status and error text]
 *     external_io:     [api/client]
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getVisionConfig,
  getVisionModels,
  saveVisionConfig,
  ingestVisionImage,
  getVisionImages,
  getVisionLines,
  getVisionThumbnail,
} from '../api/client';
import type {
  VisionConfig,
  VisionImageSummary,
  VisionLine,
  VisionImageType,
  VisionBalanceStatus,
  VisionProfileCatalog,
} from '../api/types';
import { Page } from '../ui';
import { errorMessage, money, MIME_BY_EXT } from './visionFormat';
import { readFileAsBase64 } from './visionFiles';
import ReaderPanel from './vision/ReaderPanel';
import UploadPanel from './vision/UploadPanel';
import FeedPanel from './vision/FeedPanel';
import DetailPanel from './vision/DetailPanel';
import { THUMBNAIL_CONCURRENCY, runBounded } from './vision/thumbnailPool';
import './VisionView.css';

interface VisionViewProps {
  apiKey: string | null;
}

export default function VisionView({ apiKey }: VisionViewProps) {
  const [config, setConfig] = useState<VisionConfig | null>(null);
  const [catalogs, setCatalogs] = useState<VisionProfileCatalog[]>([]);
  // OpenRouter's catalog alone is ~450 models, so a bare dropdown is unusable. This narrows the
  // lists without touching capability — principles.md's rule for this feature is that vision
  // capability is not tracked here, so a model that can't read images surfaces its own error
  // rather than being silently hidden behind a filter this code would have to guess at.
  const [modelFilter, setModelFilter] = useState('');
  const [prompt, setPrompt] = useState('');
  const [modelId, setModelId] = useState('');
  const [fallbackModelId, setFallbackModelId] = useState('');
  const [images, setImages] = useState<VisionImageSummary[]>([]);
  const [totals, setTotals] = useState<{ count: number; costUsd: number | null }>({ count: 0, costUsd: null });
  const [typeFilter, setTypeFilter] = useState<'all' | VisionImageType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | VisionBalanceStatus>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lines, setLines] = useState<VisionLine[]>([]);
  // Thumbnails need the auth header, so bytes are fetched into object URLs, owned per key.
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbsRef = useRef<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState('');
  // Save feedback lives beside the save button, not in the page-level banner: the settings are now
  // at the foot of the page, so a top banner would report a result the person cannot see.
  const [saveFeedback, setSaveFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const loadImages = useCallback(async () => {
    const result = await getVisionImages(apiKey, {
      ...(typeFilter === 'all' ? {} : { type: typeFilter }),
      ...(statusFilter === 'all' ? {} : { status: statusFilter }),
      limit: 100,
    });
    setImages(result.images);
    setTotals(result.totals);
    return result.images;
  }, [apiKey, typeFilter, statusFilter]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const loaded = await getVisionConfig(apiKey);
        if (cancelled) return;
        setConfig(loaded);
        setPrompt(loaded.prompt);
        setModelId(loaded.modelId ?? '');
        setFallbackModelId(loaded.fallbackModelId ?? '');
        // The catalog is a separate call because it hits every connection's /models endpoint. A
        // failure here must not blank the page — config is already loaded, so the pickers fall back
        // to each connection's configured model.
        try {
          const catalog = await getVisionModels(apiKey);
          if (!cancelled) setCatalogs(catalog.profiles);
        } catch {
          // Left empty; the selects then show only the saved ids via their fallback option.
        }
        const list = await loadImages();
        if (!cancelled && list.length > 0) setSelectedId(list[0].imageId);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, 'could not load the vision feed'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiKey, loadImages]);

  useEffect(() => {
    if (!selectedId) {
      setLines([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const rows = await getVisionLines(apiKey, selectedId);
        if (!cancelled) setLines(rows);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, 'could not load line items'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiKey, selectedId]);

  useEffect(() => {
    let cancelled = false;
    // Ref-checked, not state-checked: depending on `thumbs` re-ran this effect once per thumbnail.
    const pending = images.filter((image) => image.imagePath && !thumbsRef.current[image.imageId]);
    const fetchOne = async (image: VisionImageSummary) => {
      try {
        const blob = await getVisionThumbnail(apiKey, image.imageId);
        // No await between this check and the store, so a key change cannot orphan this URL.
        if (cancelled) return;
        thumbsRef.current = { ...thumbsRef.current, [image.imageId]: URL.createObjectURL(blob) };
        setThumbs(thumbsRef.current);
      } catch {
        // A missing thumbnail falls back to its placeholder rather than breaking the feed.
      }
    };
    void runBounded(pending, THUMBNAIL_CONCURRENCY, fetchOne, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [apiKey, images]);

  useEffect(() => {
    return () => {
      // Only on key change and unmount, never on an images/thumbs update: a thumbnail still shown
      // under the same key must not be revoked. The URLs die with the key that fetched them.
      for (const url of Object.values(thumbsRef.current)) URL.revokeObjectURL(url);
      thumbsRef.current = {};
      setThumbs({});
    };
  }, [apiKey]);

  const selected = useMemo(
    () => images.find((image) => image.imageId === selectedId) ?? null,
    [images, selectedId],
  );

  async function saveSettings() {
    setSaving(true);
    setSaveFeedback(null);
    try {
      const saved = await saveVisionConfig(apiKey, {
        prompt,
        ...(modelId ? { modelId } : {}),
        // '' means "no fallback" and must be sent as null to clear it, not omitted (omitting would
        // leave a previously-set fallback in place with no way to remove it from the page).
        fallbackModelId: fallbackModelId || null,
      });
      setConfig(saved);
      setPrompt(saved.prompt);
      setModelId(saved.modelId ?? '');
      setFallbackModelId(saved.fallbackModelId ?? '');
      setSaveFeedback({ tone: 'ok', text: 'Vision settings saved.' });
    } catch (err) {
      setSaveFeedback({ tone: 'error', text: errorMessage(err, 'could not save vision settings') });
    } finally {
      setSaving(false);
    }
  }

  async function upload(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError(null);
    setStatus('');
    setSaveFeedback(null);
    let processed = 0;
    const failures: string[] = [];
    try {
      for (const file of Array.from(files)) {
        const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
        if (!MIME_BY_EXT[ext]) {
          failures.push(`${file.name}: unsupported type`);
          continue;
        }
        try {
          const image = await readFileAsBase64(file);
          const result = await ingestVisionImage(apiKey, image, file.name);
          processed += 1;
          if (result.fellBack) {
            failures.push(`${file.name}: primary unavailable, read by ${result.provider}`);
          }
          if (result.status === 'flagged' && result.difference !== null) {
            failures.push(
              `${file.name}: does not balance by ${money(result.difference)} — stored as flagged`,
            );
          }
        } catch (err) {
          failures.push(`${file.name}: ${errorMessage(err, 'ingest failed')}`);
        }
      }
      const list = await loadImages();
      if (list.length > 0) setSelectedId(list[0].imageId);
      setStatus(
        processed === 0 ? 'No images processed.' : `Processed ${processed} image${processed === 1 ? '' : 's'}.`,
      );
      if (failures.length > 0) setError(failures.join('\n'));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  if (loading) return <Page width="wide" className="vision-view-loading">Loading vision feed…</Page>;

  const flaggedCount = images.filter((image) => image.balanceStatus === 'flagged').length;

  return (
    <Page width="wide" className="vision-view">
      <div className="vision-head">
        <div>
          <p className="vision-subtitle">
            Every image is classified and described. Receipts are additionally parsed into line items
            and checked against their own printed total.
          </p>
        </div>
        <span className={`vision-status-pill ${flaggedCount > 0 ? 'warn' : 'ok'}`}>
          {flaggedCount > 0 ? `${flaggedCount} flagged` : 'All balanced'}
        </span>
      </div>

      {error && <div className="vision-error">{error}</div>}
      {status && <div className="vision-status-text">{status}</div>}

      <UploadPanel fileInput={fileInput} upload={upload} uploading={uploading} />

      <FeedPanel
        totals={totals}
        images={images}
        typeFilter={typeFilter}
        setTypeFilter={setTypeFilter}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        selectedId={selectedId}
        setSelectedId={setSelectedId}
        thumbs={thumbs}
      />

      {selected && <DetailPanel selected={selected} lines={lines} />}

      <ReaderPanel
        config={config}
        catalogs={catalogs}
        modelId={modelId}
        setModelId={setModelId}
        fallbackModelId={fallbackModelId}
        setFallbackModelId={setFallbackModelId}
        modelFilter={modelFilter}
        setModelFilter={setModelFilter}
        prompt={prompt}
        setPrompt={setPrompt}
        saving={saving}
        saveSettings={saveSettings}
        feedback={saveFeedback}
      />
    </Page>
  );
}
