/**
 * @file frontend/src/views/chat/useChatAttachments.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — the chat tab's staged files and images
 * @description
 * Owns the ephemeral staging area between the composer and history: files uploaded for one turn
 * and images read client-side into base64 plus a thumbnail. Nothing here is persisted by this
 * module; send() clears the lists after they have been folded into the turn. Split from ChatView
 * so the view keeps only the session and turn state.
 *
 * @api-declaration
 * useChatAttachments({ apiKey, setError }) — stagedFiles/stagedImages and their setters,
 *   attaching, fileInputRef, attachFiles(fileList), removeStagedFile(id), removeStagedImage(id).
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state, browser File reads, upload HTTP)
 *     state_ownership: [stagedFiles, stagedImages, attaching, the file input ref]
 *     external_io:     [POST /v1/attachments/extract via uploadAttachment, FileReader/canvas via
 *                       chatImageInput, object URLs]
 */

import { useRef, useState } from 'react';
import { ApiError, uploadAttachment } from '../../api/client';
import { MAX_IMAGE_BYTES, MAX_STAGED_IMAGES, ALLOWED_IMAGE_MIME_TYPES, makeThumbnail, readImageAsBase64 } from '../chatImageInput';
import type { StagedFile } from '../../components/attachments/StagingBar';
import type { StagedImageFile } from '../../components/attachments/ImageStagingBar';

interface UseChatAttachmentsArgs {
  apiKey: string | null;
  setError: (message: string | null) => void;
}

export function useChatAttachments({ apiKey, setError }: UseChatAttachmentsArgs) {
  // Staged file attachments: held only in this tab's own state, never persisted — cleared once
  // the message carrying them is sent (see orchestrator/src/util/attachmentContext.ts).
  const [stagedFiles, setStagedFiles] = useState<StagedFile[]>([]);
  // Staged images: never go through uploadAttachment/POST /v1/attachments/extract at all — read
  // client-side as base64 (see orchestrator/src/io/attachments/dispatchExtraction.ts's own
  // preamble on why there's nothing to extract). Same ephemeral, cleared-on-send lifecycle.
  const [stagedImages, setStagedImages] = useState<StagedImageFile[]>([]);
  const [attaching, setAttaching] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function attachFiles(fileList: FileList | File[] | null) {
    if (!fileList || fileList.length === 0) return;
    setError(null);

    // Images never go through uploadAttachment/POST /v1/attachments/extract — there's nothing to
    // extract (principles.md §2 — interpreting an image is the LLM's job). Split by MIME type
    // so a single file-picker selection can mix ordinary attachments and images.
    const files = Array.from(fileList);
    const imageFiles = files.filter((f) => ALLOWED_IMAGE_MIME_TYPES.has(f.type));
    const otherFiles = files.filter((f) => !ALLOWED_IMAGE_MIME_TYPES.has(f.type));

    if (imageFiles.length > 0) {
      if (stagedImages.length + imageFiles.length > MAX_STAGED_IMAGES) {
        setError(`up to ${MAX_STAGED_IMAGES} images per message`);
      } else {
        const oversized = imageFiles.find((f) => f.size > MAX_IMAGE_BYTES);
        if (oversized) {
          setError(`${oversized.name} exceeds the ${Math.floor(MAX_IMAGE_BYTES / (1024 * 1024))}MB image limit`);
        } else {
          try {
            const encoded = await Promise.all(
              imageFiles.map(async (file) => {
                // Full image for this turn's vision call; thumbnail for the message row that
                // outlives it. Both are read from the same File before it can be cleared.
                const [base64, thumbnail] = await Promise.all([readImageAsBase64(file), makeThumbnail(file)]);
                return {
                  filename: file.name,
                  mimeType: file.type,
                  base64,
                  previewUrl: URL.createObjectURL(file),
                  thumbnail,
                  id: crypto.randomUUID(),
                };
              }),
            );
            setStagedImages((prev) => [...prev, ...encoded]);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'failed to read image');
          }
        }
      }
    }

    if (otherFiles.length > 0) {
      setAttaching(true);
      try {
        const uploaded = await Promise.all(otherFiles.map((file) => uploadAttachment(file, apiKey)));
        const withIds: StagedFile[] = uploaded.map((file) => ({ ...file, id: crypto.randomUUID() }));
        setStagedFiles((prev) => [...prev, ...withIds]);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'failed to attach file');
      } finally {
        setAttaching(false);
      }
    }
  }

  function removeStagedFile(id: string) {
    setStagedFiles((prev) => prev.filter((f) => f.id !== id));
  }

  function removeStagedImage(id: string) {
    setStagedImages((prev) => {
      const removed = prev.find((img) => img.id === id);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((img) => img.id !== id);
    });
  }

  return {
    stagedFiles,
    setStagedFiles,
    stagedImages,
    setStagedImages,
    attaching,
    fileInputRef,
    attachFiles,
    removeStagedFile,
    removeStagedImage,
  };
}
