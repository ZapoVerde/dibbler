/**
 * @file frontend/src/views/chat/ChatBackdrop.tsx
 * @stamp 2026-11-13
 * @architectural-role Pure Presentation — the themed layer behind one chat
 * @description
 * One closed-catalogue id in, one decorative layer out. It sits behind the conversation inside
 * `.chat-main` and never receives pointer events. The bubbles stay opaque, and the layer's scrim
 * is the canvas token, so the same backdrop is legible in light and dark without a second image.
 *
 * This is deliberately not a slot a caller can fill with a component or a URL: the id comes from
 * `theme/backdrops.ts`, whose ids and palettes are checked against each other at build time. A
 * future theme package can contribute a palette by the same route.
 *
 * @api-declaration
 *   ChatBackdrop (default) — props: id (a catalogue id or null), imageUrl (a living theme or null)
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ChatBackdropId } from '../../theme/backdrops';
import './ChatBackdrop.css';

interface ChatBackdropProps {
  /** null means "no fixed tint": the component renders the image if one is supplied, else nothing. */
  id: ChatBackdropId | null;
  /** A living-theme image (an object URL), when one is ready. It wins over the fixed tint. */
  imageUrl?: string | null;
}

export default function ChatBackdrop({ id, imageUrl }: ChatBackdropProps) {
  if (imageUrl) {
    return (
      <div
        className="chat-backdrop chat-backdrop--image"
        style={{ backgroundImage: `url("${imageUrl}")` }}
        aria-hidden="true"
      />
    );
  }
  if (!id) return null;
  return <div className={`chat-backdrop chat-backdrop--${id}`} aria-hidden="true" />;
}
