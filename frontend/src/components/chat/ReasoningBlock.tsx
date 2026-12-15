/**
 * @file frontend/src/components/chat/ReasoningBlock.tsx
 * @stamp 2026-12-11
 * @architectural-role Pure Presentation — the collapsible "thinking" disclosure above an
 *   assistant reply, carrying both the model's reasoning and the harness's observed tool steps
 * @description
 * The collapsible disclosure shown above an assistant answer. It has two kinds of evidence, and
 * the difference matters: `text` is the model's own reasoning (a claim, and absent entirely on
 * providers that expose none), while `steps` are tool calls the harness observed (ground truth,
 * present on every model). They share one disclosure because to the reader they answer one
 * question — what happened before this answer — and two bars would be more chrome than a chat
 * wants. The summary names the running step while live, falls back to "Thinking…"/"Thought" for
 * reasoning-only turns, and counts failures so a collapsed block cannot hide one.
 *
 * It is a native `<details>`, so the toggle behaviour and keyboard handling come from the browser;
 * the *open* state is owned by the caller (ChatView), keyed by message id, so a block the reader
 * expanded survives the live→persisted handoff that replaces a streaming reply with its stored row.
 * Every block starts collapsed and only a reader click changes it — a settling turn never
 * auto-expands or collapses one, so the answer being read does not jump when thinking finishes.
 *
 * The summary is deliberately quiet: muted text, a rotating disclosure arrow, and a small copy
 * affordance on the right. The copy control lives inside `<summary>`, so its click is intercepted
 * and must not toggle the disclosure. The reasoning text runs through the same ReactMarkdown +
 * remark-gfm + remark-breaks pipeline as message content. Raw HTML is never enabled (no
 * rehype-raw), so model-authored markup is escaped exactly as it is in the answer itself. Steps are
 * plain text from describeToolCall.ts, never raw tool arguments or result bodies.
 *
 * @api-declaration
 *   reasoningBlockKey(owner?) — the stable expansion key for a block: the owning message id, or
 *     __live__ for the optimistic assistant bubble that has no persisted id yet.
 *   ReasoningBlock (default) — props: text, steps?, live?, open, onToggle.
 *
 * @contract
 *   assertions:
 *     purity:          pure (no data loading; open state is owned by the caller)
 *     state_ownership: []
 *     external_io:     [navigator.clipboard on explicit copy, the toast store on a blocked write]
 */

import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { showToast } from '../../ui';
import type { ChatStep } from '../../api/types';

/** The expansion key for a block whose owner has no persisted id yet. */
const LIVE_REASONING_KEY = '__live__';

/** The stable expansion key for a reasoning block. ChatView owns the open set keyed by these, so
 *  the live block and the persisted row it becomes agree on the key whenever the row's id was
 *  already known (a swipe/regenerate target); a fresh send's optimistic bubble uses __live__. */
export function reasoningBlockKey(owner?: string): string {
  return owner ?? LIVE_REASONING_KEY;
}

interface ReasoningBlockProps {
  /** The model's thinking text. Rendered as Markdown, never as raw HTML. Empty is valid: a
   *  non-reasoning model still produces observed steps with no reasoning at all. */
  text: string;
  /** Observed tool calls, oldest first. Empty when the turn called none. */
  steps?: ChatStep[];
  /** True while the turn is still writing this reasoning — the header reads "Thinking…". */
  live?: boolean;
  /** Whether the block is expanded. Owned by the caller; only a reader click changes it. */
  open: boolean;
  /** Reports a reader-driven open/close of the disclosure. */
  onToggle: (open: boolean) => void;
}

/** What the collapsed bar says. A running step is the most useful live hint, then the completed
 *  count, then the reasoning-only wording the block shipped with. */
function summaryTitle(live: boolean, steps: ChatStep[], running: ChatStep | undefined): string {
  if (live && running) return `${running.label}…`;
  if (steps.length > 0) return `Worked through ${steps.length} step${steps.length === 1 ? '' : 's'}`;
  return live ? 'Thinking…' : 'Thought';
}

/** Short enough for a quiet meta line; the exact millisecond count is not the point. */
function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export default function ReasoningBlock({
  text,
  steps = [],
  live = false,
  open,
  onToggle,
}: ReasoningBlockProps) {
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  const running = steps.find((step) => step.status === 'running');
  const failures = steps.filter((step) => step.status === 'error').length;

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  async function copyReasoning() {
    const clipboard = navigator.clipboard;
    if (!clipboard) {
      showToast({
        tone: 'danger',
        message: 'Could not copy the reasoning',
        detail: 'This browser exposes no clipboard.',
      });
      return;
    }
    try {
      await clipboard.writeText(text);
    } catch {
      showToast({
        tone: 'danger',
        message: 'Could not copy the reasoning',
        detail: 'The browser blocked clipboard access.',
      });
      return;
    }
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
  }

  return (
    <details
      className="reasoning-block"
      open={open}
      onToggle={(event) => {
        // The native element owns the click/drag behaviour; report the resulting state. A
        // programmatic open (the caller re-rendering `open`) also fires this in some browsers, so
        // the guard keeps that from looping back as a state change.
        const next = event.currentTarget.open;
        if (next !== open) onToggle(next);
      }}
    >
      <summary className="reasoning-summary">
        <span className="reasoning-title">{summaryTitle(live, steps, running)}</span>
        {failures > 0 ? (
          <span className="reasoning-failure">
            {failures} failed
          </span>
        ) : null}
        {text ? (
          <button
            type="button"
            className="reasoning-copy"
            title="Copy reasoning"
            aria-label="Copy reasoning"
            onClick={(event) => {
              // The copy control is inside <summary>: stop the summary's native toggle as well as
              // React's bubbling so clicking copy never opens/closes the block.
              event.preventDefault();
              event.stopPropagation();
              void copyReasoning();
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        ) : null}
        <span className="reasoning-arrow" aria-hidden="true" />
      </summary>
      <div className="reasoning-content markdown-content">
        {steps.length > 0 ? (
          <ol className="reasoning-steps">
            {steps.map((step) => (
              <li key={step.id} className={`reasoning-step is-${step.status}`}>
                <span className="reasoning-step-mark" aria-hidden="true" />
                <span className="reasoning-step-label">{step.label}</span>
                {step.durationMs !== undefined ? (
                  <span className="reasoning-step-duration">{formatDuration(step.durationMs)}</span>
                ) : null}
              </li>
            ))}
          </ol>
        ) : null}
        {text ? (
          <>
            {steps.length > 0 ? <div className="reasoning-subhead">Reasoning</div> : null}
            <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>{text}</ReactMarkdown>
          </>
        ) : null}
      </div>
    </details>
  );
}
