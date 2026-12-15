/**
 * @file frontend/src/components/chat/ChatMessageRow.tsx
 * @stamp 2026-10-22
 * @architectural-role Pure Presentation — pure presentational renderer for one bubble in the chat
 * transcript (content, reasoning and observed tool steps, edit form, action row, swipe controls)
 * @description
 * Pulled out of ChatView's messages.map so the view's lifecycle code (turns, swipes, edits,
 * polling) stays separate from the rendering of one message. Every action arrives as a callback;
 * this module owns no chat state and never calls the API. All derivation — which row is the live
 * swipe target, whether the reply is the chat's tail, whether its actions are revealed — is decided
 * by ChatView and passed in.
 *
 * Three display modes share the same bubble:
 *   - persisted: message.content/reasoning, with the per-message action row and (for the tail
 *     assistant reply) swipe/regenerate controls.
 *   - live target: a swipe/regeneration is writing over an existing row; `live` carries the
 *     accumulating text/reasoning while the row keeps its identity and controls.
 *   - optimistic: a fresh send's assistant bubble, rendered with no message id and `live` set;
 *     it has no actions because nothing is persisted to act on yet.
 *
 * The edit form is in-place for every message (Save), plus Save & resend for user messages, where
 * resending means truncate-from-here followed by a fresh streaming turn. Buttons live inside a
 * container that stops click propagation, so using one never toggles the bubble's touch-revealed
 * action row.
 *
 * @api-declaration
 *   ChatMessageRow (default) — props: ChatMessageRowProps below. Its display shapes
 *   (DisplayMessage, LiveMessageState) come from ./types, not from the view.
 *
 * @contract
 *   assertions:
 *     purity:          pure (no data loading, no state)
 *     state_ownership: []
 *     external_io:     []
 */

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { useRef } from 'react';
import ReasoningBlock from './ReasoningBlock';
import { useChartMarkdownComponents, chartUrlTransform } from '../charts/ChartMarkdown';
import { useAutoGrowTextarea } from '../../hooks/useAutoGrowTextarea';
import { Icon } from '../../ui';
import type { DisplayMessage, LiveMessageState } from './types';

interface ChatMessageRowProps {
  message: DisplayMessage;
  /** The bearer key the artifact renderer needs when this row contains a Python-generated image.
   *  Under Cloudflare Access this is null and the cookie path authenticates instead. */
  apiKey: string | null;
  /** This is the newest assistant reply in the chat (the one swipe controls belong to). */
  isLastAssistant: boolean;
  /** It is also the chat's actual tail message, so a swipe/regeneration is valid server-side. */
  canSwipe: boolean;
  /** `sending || swiping` — every mutating control is disabled while a turn is in flight. */
  busy: boolean;
  /** Present only when this row is the live swipe/regeneration target or the optimistic bubble. */
  live?: LiveMessageState;
  editing: boolean;
  editDraft: string;
  onEditDraftChange: (value: string) => void;
  /** `resend` true = truncate from this message and run a fresh turn (user messages only). */
  onSaveEdit: (resend: boolean) => void;
  onCancelEdit: () => void;
  onStartEdit: () => void;
  onSwipe: (direction: 'prev' | 'next') => void;
  onRegenerate: () => void;
  /** Copies the currently shown text (live text while streaming, persisted text otherwise). */
  onCopy: (content: string) => void;
  onFork: () => void;
  onDelete: () => void;
  onTruncateFrom: () => void;
  /** Touch: whether this bubble's action rows are revealed by a tap. Desktop uses hover/focus. */
  actionsVisible: boolean;
  onToggleActions: () => void;
  copied: boolean;
  /** Reasoner disclosure state, owned by ChatView so it survives live→persisted. */
  reasoningOpen: boolean;
  onToggleReasoning: (open: boolean) => void;
}

export default function ChatMessageRow({
  message,
  apiKey,
  isLastAssistant,
  canSwipe,
  busy,
  live,
  editing,
  editDraft,
  onEditDraftChange,
  onSaveEdit,
  onCancelEdit,
  onStartEdit,
  onSwipe,
  onRegenerate,
  onCopy,
  onFork,
  onDelete,
  onTruncateFrom,
  actionsVisible,
  onToggleActions,
  copied,
  reasoningOpen,
  onToggleReasoning,
}: ChatMessageRowProps) {
  const isLive = live !== undefined;
  // A live row with no message id is the optimistic bubble for a fresh send: nothing is persisted
  // yet, so it gets no action row and the muted "pending" treatment.
  const pending = isLive && message.messageId === undefined;
  const shownContent = live ? live.content : message.content;
  const shownReasoning = live ? live.reasoning : message.reasoning;
  // Steps are live-only: the projection is the sole source, so a persisted row never has them.
  const shownSteps = live?.steps ?? [];
  const waiting = isLive && shownContent.length === 0;
  const markdownComponents = useChartMarkdownComponents(apiKey);

  const swipeIndex = message.swipes?.index ?? 0;
  const swipeCount = message.swipes?.count ?? 1;
  const showSwipeControls = isLastAssistant && canSwipe && message.messageId !== undefined;
  const showCounter = swipeCount > 1;

  // The in-place editor grows with the draft instead of sitting at a fixed three rows: on a phone
  // the message being rewritten is usually longer than that, and a box that scrolls internally
  // hides most of the text the reader is editing. ChatView.css owns the ceiling.
  const editRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrowTextarea(editRef, editDraft, { active: editing });

  return (
    <div
      className={`chat-bubble ${message.role}${pending ? ' pending chat-streaming-bubble' : ''}${
        editing ? ' editing' : ''
      }${actionsVisible ? ' actions-visible' : ''}${showSwipeControls ? ' tail' : ''}`}
      onClick={message.messageId && !editing ? onToggleActions : undefined}
    >
      {editing ? (
        <div className="message-edit">
          <textarea
            ref={editRef}
            value={editDraft}
            onChange={(e) => onEditDraftChange(e.target.value)}
            rows={3}
            autoFocus
          />
          <div className="message-edit-actions" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => onSaveEdit(false)} disabled={!editDraft.trim() || busy}>
              Save
            </button>
            {message.role === 'user' && (
              <button type="button" onClick={() => onSaveEdit(true)} disabled={!editDraft.trim() || busy}>
                Save &amp; resend
              </button>
            )}
            <button type="button" onClick={onCancelEdit}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          {(shownReasoning || shownSteps.length > 0) ? (
            <ReasoningBlock
              text={shownReasoning ?? ''}
              steps={shownSteps}
              // The header tracks the end of *thinking*, not the end of persistence: once the
              // answer itself starts streaming there is a visible reply to read, so the block
              // settles to its finished wording even while the rest of the answer is still arriving.
              live={isLive && shownContent.length === 0}
              open={reasoningOpen}
              onToggle={onToggleReasoning}
            />
          ) : null}

          {message.thumbnails && message.thumbnails.length > 0 && (
            <div className="message-thumbnails">
              {message.thumbnails.map((thumbnail, thumbnailIndex) => (
                <img
                  // No persisted per-thumbnail id: ordinal order is the stable identity.
                  key={thumbnailIndex}
                  className="message-thumbnail"
                  src={`data:${thumbnail.mimeType};base64,${thumbnail.base64}`}
                  alt="Attached image"
                />
              ))}
            </div>
          )}

          {shownContent ? (
            <div className="markdown-content">
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkBreaks]}
                components={markdownComponents}
                urlTransform={chartUrlTransform}
              >
                {shownContent}
              </ReactMarkdown>
            </div>
          ) : null}

          {isLive && shownContent ? <span className="chat-streaming-cursor" aria-hidden="true" /> : null}
          {waiting && shownSteps.length === 0 ? (
            // Before the first token (or between tool rounds) there is no text to stream yet; the
            // server's current tool description is the only useful thing to show. When a step
            // trace exists the disclosure's own summary names the running step instead, so showing
            // both would say the same thing twice.
            <span className="message-live-status">{live.status ?? 'Thinking…'}</span>
          ) : null}

          {message.messageId !== undefined && !pending && (
            <>
              <div className="message-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => onCopy(shownContent)}
                  title="Copy this message"
                  aria-label={copied ? 'Copied' : 'Copy this message'}
                >
                  <Icon name="copy" size={0.85} />
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={onStartEdit}
                  disabled={busy}
                  title="Edit this message"
                  aria-label="Edit this message"
                >
                  <Icon name="edit" size={0.85} />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  onClick={onFork}
                  disabled={busy}
                  title="Branch a new chat from this point, leaving this one untouched"
                  aria-label="Fork a new chat from here"
                >
                  <Icon name="fork" size={0.85} />
                  <span>Fork</span>
                </button>
                <span className="message-actions-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="is-danger"
                  onClick={onDelete}
                  disabled={busy}
                  title="Delete this message"
                  aria-label="Delete this message"
                >
                  <Icon name="trash" size={0.85} />
                  <span>Delete</span>
                </button>
                <button
                  type="button"
                  className="is-danger"
                  onClick={onTruncateFrom}
                  disabled={busy}
                  title="Delete this message and everything after it"
                  aria-label="Delete this message and everything after it"
                >
                  <span>Delete from here</span>
                </button>
              </div>

              {showSwipeControls && (
                <div className="swipe-controls" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="swipe-arrow"
                    title="Previous reply"
                    aria-label="Previous reply"
                    disabled={busy || swipeIndex === 0}
                    onClick={() => onSwipe('prev')}
                  >
                    <Icon name="chevronLeft" size={0.9} />
                  </button>
                  {showCounter && (
                    <span className="swipe-counter">
                      {swipeIndex + 1}/{swipeCount}
                    </span>
                  )}
                  <button
                    type="button"
                    className="swipe-arrow"
                    title="Next reply (generates a new one at the newest variant)"
                    aria-label="Next reply"
                    disabled={busy}
                    onClick={() => onSwipe('next')}
                  >
                    <Icon name="chevronRight" size={0.9} />
                  </button>
                  <button
                    type="button"
                    className="swipe-regenerate"
                    title="Generate a new reply"
                    aria-label="Generate a new reply"
                    disabled={busy}
                    onClick={onRegenerate}
                  >
                    <Icon name="refresh" size={0.85} />
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
