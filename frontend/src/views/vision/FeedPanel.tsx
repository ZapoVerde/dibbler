/**
 * @file frontend/src/views/vision/FeedPanel.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the vision feed: filters, grid, and empty state
 * @description
 * Draws the image count/cost line, the type and status filter chips, and the thumbnail grid. It
 * receives the already-loaded images, their object-URL thumbnails, and the current selections; it
 * loads nothing and owns no state. The JSX is the view's original feed section moved here unchanged.
 *
 * @api-declaration
 * FeedPanel — props are the totals, the filtered images, the two filters, and the selection.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { VisionImageSummary, VisionImageType, VisionBalanceStatus } from '../../api/types';
import { Chip } from '../../ui';
import { TYPE_LABEL, STATUS_LABEL, money, cents, formatWhen } from '../visionFormat';

interface FeedPanelProps {
  totals: { count: number; costUsd: number | null };
  images: VisionImageSummary[];
  typeFilter: 'all' | VisionImageType;
  setTypeFilter: (value: 'all' | VisionImageType) => void;
  statusFilter: 'all' | VisionBalanceStatus;
  setStatusFilter: (value: 'all' | VisionBalanceStatus) => void;
  selectedId: string | null;
  setSelectedId: (value: string) => void;
  thumbs: Record<string, string>;
}

export default function FeedPanel({
  totals,
  images,
  typeFilter,
  setTypeFilter,
  statusFilter,
  setStatusFilter,
  selectedId,
  setSelectedId,
  thumbs,
}: FeedPanelProps) {
  return (
    <section className="vision-feed">
      <div className="vision-feed-head">
        <h2>Feed</h2>
        <span className="vision-hint">
          {totals.count} image{totals.count === 1 ? '' : 's'} · {cents(totals.costUsd)} spent
        </span>
      </div>

      <div className="vision-filters" role="group" aria-label="Image filters">
        {(['all', 'receipt', 'document', 'scene'] as const).map((type) => (
          <Chip key={type} selected={typeFilter === type} onClick={() => setTypeFilter(type)}>
            {type === 'all' ? 'All' : TYPE_LABEL[type]}
          </Chip>
        ))}
        <span className="vision-filter-sep" />
        {(['all', 'ok', 'flagged', 'unverified'] as const).map((state) => (
          <Chip key={state} selected={statusFilter === state} onClick={() => setStatusFilter(state)}>
            {state === 'all' ? 'Any status' : STATUS_LABEL[state]}
          </Chip>
        ))}
      </div>

      {images.length === 0 ? (
        <div className="vision-empty">Nothing here yet. Add an image above.</div>
      ) : (
        <div className="vision-grid">
          {images.map((image) => (
            <button
              key={image.imageId}
              className={`vision-tile ${image.imageId === selectedId ? 'active' : ''}`}
              onClick={() => setSelectedId(image.imageId)}
            >
              {image.imagePath && thumbs[image.imageId] ? (
                <img
                  className="vision-thumb"
                  src={thumbs[image.imageId]}
                  alt={image.description ?? 'stored image'}
                  loading="lazy"
                />
              ) : (
                <div className="vision-thumb placeholder">no image stored</div>
              )}
              <div className="vision-tile-body">
                <div className="vision-tile-top">
                  <span className={`vision-tag type-${image.imageType ?? 'none'}`}>
                    {image.imageType ? TYPE_LABEL[image.imageType] : 'Unknown'}
                  </span>
                  <span className={`vision-tag status-${image.balanceStatus}`}>
                    {STATUS_LABEL[image.balanceStatus]}
                  </span>
                </div>
                <div className="vision-tile-title">
                  {image.merchant ?? image.description?.slice(0, 60) ?? image.imageId.slice(0, 8)}
                </div>
                <div className="vision-tile-meta">
                  <span>{formatWhen(image.createdAt)}</span>
                  <span>{image.printedTotal === null ? '—' : money(image.printedTotal, image.currency)}</span>
                  <span>{cents(image.costUsd)}</span>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
