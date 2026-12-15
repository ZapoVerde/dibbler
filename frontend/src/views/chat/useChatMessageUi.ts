/**
 * @file frontend/src/views/chat/useChatMessageUi.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — the mounted chat view's per-message edit/copy/reveal flags
 * @description
 * Owns the UI-only state around the transcript: which row is being edited and its draft, which
 * copy button is showing "copied", which touch action row is revealed, and which reasoning
 * disclosures are open. It is a hook rather than state inside ChatView because the chat-switch
 * effect and the message actions both need the setters, and because none of it is chat domain
 * data — it is reset, never persisted. No effects live here.
 *
 * @api-declaration
 * useChatMessageUi() — editingId/editDraft/copiedId/actionsVisibleId/openReasoningKeys and their
 *   setters.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state)
 *     state_ownership: [editingId, editDraft, copiedId, actionsVisibleId, openReasoningKeys]
 *     external_io:     []
 */

import { useState } from 'react';

export function useChatMessageUi() {
  // Per-message edit/copy UI state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // Touch-only action-row reveal: the bubble the reader last tapped. Desktop ignores this and
  // reveals on hover/focus (ChatView.css).
  const [actionsVisibleId, setActionsVisibleId] = useState<string | null>(null);
  // Reasoning disclosures the reader has opened, keyed by reasoningBlockKey (message id, or
  // __live__ for a fresh send's optimistic bubble). Absence = collapsed. Kept here rather than in
  // ReasoningBlock so an expanded block survives the live→persisted handoff for a swipe target.
  const [openReasoningKeys, setOpenReasoningKeys] = useState<Set<string>>(new Set());

  return {
    editingId,
    setEditingId,
    editDraft,
    setEditDraft,
    copiedId,
    setCopiedId,
    actionsVisibleId,
    setActionsVisibleId,
    openReasoningKeys,
    setOpenReasoningKeys,
  };
}
