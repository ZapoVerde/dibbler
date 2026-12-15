/**
 * @file frontend/src/components/attachments/ImageStagingBar.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the staged-image thumbnail row
 * @description
 * The strip of thumbnails shown between the chat history and the composer while images are staged,
 * each with the remove button that takes it out of the pending batch. It is deliberately separate
 * from StagingBar.tsx: an image has no extracted Markdown, so the StagingBar's promote-to-Notes/
 * Documents affordance has nothing to offer it. Folding images into that row would either imply a
 * promotion that cannot happen or force StagingBar to special-case one file type; a second row
 * keeps the differing capabilities visible in the layout.
 *
 * Images never travel through extraction at all — see orchestrator/src/io/attachments/
 * dispatchExtraction.ts's preamble — so this component has no notion of extraction status,
 * promotion, or document identity. It draws a preview from an already-created object URL and
 * reports removal by id; how the batch is assembled and what happens to it on send belong to the
 * composer above it. Returning null for an empty batch lets the row disappear rather than reserve
 * empty space.
 *
 * @api-declaration
 *   StagedImageFile — a StagedImage plus a client-only `id` used for React keys and removal; the id
 *     never reaches the server.
 *   ImageStagingBar — default export; props: images: StagedImageFile[], onRemove(id: string). Maps
 *     the batch to thumbnail cards with a remove button, or renders nothing when the batch is empty.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { StagedImage } from '../../api/types';
import './ImageStagingBar.css';

// A client-only id, never sent to the server — same shape as StagingBar.tsx's StagedFile, for the
// same reason (keying/removal stays correct when a card in the middle of the row is removed).
export interface StagedImageFile extends StagedImage {
  id: string;
}

interface ImageStagingBarProps {
  images: StagedImageFile[];
  onRemove: (id: string) => void;
}

// A thumbnail row, separate from StagingBar.tsx: an image has no extracted Markdown, so there's
// nothing to promote to Notes/Documents (see orchestrator/src/io/attachments/dispatchExtraction.ts's
// own preamble on why images never go through extraction at all) — just a preview and a remove
// button. Rendered alongside StagingBar between the chat history and the composer.
export default function ImageStagingBar({ images, onRemove }: ImageStagingBarProps) {
  if (images.length === 0) return null;

  return (
    <div className="image-staging-bar">
      {images.map((image) => (
        <div key={image.id} className="staged-image-card">
          <img src={image.previewUrl} alt={image.filename} className="staged-image-thumb" />
          <button
            type="button"
            className="staged-image-remove"
            title={`Remove ${image.filename}`}
            onClick={() => onRemove(image.id)}
          >
            &times;
          </button>
        </div>
      ))}
    </div>
  );
}
