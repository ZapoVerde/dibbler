# Dibbler — Module Conventions

*Companion to `principles.md`. Principles say why; this says how.*

---

## Module Preamble

Every source file opens with this block, per `principles.md` §9 (Every Module is Self-Describing):

```ts
/**
 * @file path/from/repo/root.ts
 * @stamp 2026-07-21
 * @architectural-role Orchestrator | Stateful Owner | IO Wrapper | Pure Function — one line on what it owns or does
 * @description
 * Prose: what this file is for, what it deliberately does not do, and why it's shaped the
 * way it is if that's not obvious from the code itself.
 *
 * @api-declaration
 * exportedThing(args) — what it does and any non-obvious contract on its caller
 *
 * @contract
 *   assertions:
 *     purity:          pure | impure (reason if impure)
 *     state_ownership: [] | [what this module is the sole owner of]
 *     external_io:     [] | [LLM, Postgres, Notion API, Gmail API, ...]
 */
```

`@stamp` updates only on an intentional architectural change — not on every edit.

### It is checked

`orchestrator/scripts/verify-preambles.mjs` runs first in `npm run verify` (and therefore in the orchestrator's own verify chain). It fails on any tracked `.ts`/`.tsx` file that does not open with this block, whose `@file` names a different file, whose `@architectural-role` is not one of the kinds below, or whose `@contract` omits `purity` / `state_ownership` / `external_io`.

One file is exempt, and the script carries the reason: `frontend/vite.config.ts` (build-time tooling that never runs in the app). Exemption is not a category — a file that runs and has a role among the five must state it. The hand-written `foliate-js` declarations are not listed because they are not in this tree: a package that ships UI carries its own `.d.ts` beside the code that imports it, which is what makes a drop-in checkout self-contained.

Files that violated the rule when the check was introduced are recorded in `orchestrator/scripts/verify-preambles.baseline.json`. **That list may only shrink.** A file not in it must be compliant; `--update-baseline` refuses to add entries, so a new violation cannot be recorded away. Fix a file, run `--update-baseline`, and its entry disappears.

The check reads source text only — no build required. `--strict` ignores the baseline (use it to see the whole backlog); `--verbose` lists compliant files too.

Adopting this check fixed 22 files whose role said `Pure Function module` / `Pure Functions` (the same category, spelled differently) and one whose `@file` still named its old home under `plugins/chat-memory/`. Everything else is the recorded backlog, not a licence.

## The Five Kinds of Code

Per `principles.md` §8. Every file is exactly one:

1. **Pure Functions** — input in, derived output out. No IO.
2. **Stateful Owners** — the one place a given piece of runtime memory lives.
3. **IO Wrappers** — call the LLM, read/write Postgres, call Notion/Gmail/GitHub. Zero reasoning.
4. **Orchestrators** — sequence calls to the other three. Own no state. Do no direct IO.
5. **Pure Presentation** — props in, elements out. No API, no domain data, no state that outlives
   what it draws.

If a file's `@architectural-role` can't be stated in one line, it's not designed clearly enough to write yet.

### Telling the UI kinds apart

The first four kinds describe a backend, and §8 says a Pure Function has "no UI" — which left a
React component that only renders its props with nowhere to go. Eight such files had already
invented `Pure Presentation` rather than mislabel themselves. That invention was right; it is now
the fifth kind rather than a private dialect.

The boundaries, since they are the ones that get argued about:

| If the module… | …then it is |
|---|---|
| returns **data** | Pure Function |
| returns **elements**, and loads nothing | Pure Presentation |
| returns elements, and remembers only whether a disclosure is open or "copied" is showing | Pure Presentation — that state is the rendering's own business |
| returns elements, and **calls `api/client`** | IO Wrapper |
| returns elements, and **fetches/polls/holds data the rest of the app cares about** | Stateful Owner |
| returns elements, and **owns a third-party view it must finalize on unmount** (a vega view, a map) | Stateful Owner — something with a lifecycle is owned, not drawn |

A label that blends two of these is two modules. `dumb module`, which five files used, was blending
Pure Presentation, Stateful Owner and IO Wrapper at once — which is why it never described any of
them, and why it is gone.

## File Size

300-line budget per `principles.md` §10. Split along the fault line the preamble already implies.
