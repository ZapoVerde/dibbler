# `ui/` — the shared styling layer

The single owner of every visual recipe the app repeats. Before this layer existed, the same
handful of shapes were re-declared across 19 stylesheets: four view files each restated the amber
"create" button and the sticky add-form, five restated the borderless icon-button hover, two
restated `.saved-note`, two restated `.source-dot`, and `.empty-state` was defined three times
(twice under the same `.empty-state.small` name in different files, so one silently won).

## The split of responsibility

- **A primitive owns** colour, shape, borders, radius, states (hover / disabled / focus / active),
  and semantics (which variant means what).
- **A view owns** spacing and layout — padding, margins, width, flex placement, and where it sits
  in the page.

That line is why `Button` has a `variant` but no `size`: the *meaning* of a button is shared, the
*space it takes in a given row* is not. Views keep targeting the element (`.add-item-form button`)
for spacing; they no longer restate its colours.

## Cascade order

`App.tsx` imports this layer's CSS **before** `App.css` and before any view's stylesheet. That is
deliberate: the primitives' base rules now carry class specificity, where they used to sit on bare
element selectors that no class could ever lose to. Loading them first restores the old tie-break —
a view's own class always wins — without depending on module evaluation order. If you add a
primitive, add its stylesheet to that import block too.

## The scales (tokens.css)

A colour scheme alone does not make an app look deliberate — the spacing, elevation, type and motion
scales do. `theme/tokens.css` owns five of them, and primitives/views are expected to draw from them
rather than invent a value:

| Scale | Tokens | Why |
| --- | --- | --- |
| Surfaces | `canvas` / `surface` / `raised` / `panel` | a real stack: inset well → page → chrome → floating. `canvas` recedes, `surface` sits forward, `raised` floats on a shadow |
| Elevation | `--shadow-1..4` → `--elevation-{card,popover,modal,drawer}` | tinted with the neutral's own hue, so a lifted plane reads as palette, not a grey smudge |
| Spacing | `--space-1..8` (4px base) | vertical rhythm that no longer varies per view |
| Type | `--font-size-2xs..2xl`, `--leading-*` | and `App.css` maps bare `h1`–`h4` onto it, so a view that writes an `<h2>` lands in the same hierarchy as one using `GroupHeading` |
| Motion | `--duration-*`, `--ease-*`, `--transition-control` | one shared control transition; honour `prefers-reduced-motion` |

A scale is a vocabulary, so not every rung needs a caller today. What must not happen is a view
inventing `0.7rem` because no rung fit.

The z-index ladder is the same kind of scale, and it is the one that was actually violated: a menu
opened from the tab strip painted *under* a slide-over side panel because both resolved to
`--z-drawer` and DOM order broke the tie. The ladder is now `sticky < nav < drawer < popover <
modal < toast`, and anything that owns a dropdown — the tab strip, a disclosure popover — must sit
on `popover`, above every surface it can overlap. Never write a bare `z-index: 30` in a view.

## Rules

1. **Add a value to `theme/tokens.css`, a recipe here.** No new hardcoded hex/rem in a view.
2. **If two views would write the same declaration block, it belongs here.**
3. **Do not abstract a one-off.** If a shape appears once, it stays in that view's CSS.
4. **Preserve the rendered result.** Each migration so far was a pure refactor — declarations moved
   verbatim — checked against the visual harness (see "Verifying" below). Behavioural/style changes
   go in their own commit.

## What owns what

| Primitive | Replaces |
| --- | --- |
| `Button` | base `button {}` in App.css, plus the create / primary / outline-create / icon / icon-danger / quiet / chip variants restated per view |
| `Chip` | `.pill` (Recipes), `.tag-chip` (Documents), `.email-chip`, `.vision-chip`, and `Button variant="chip"` — one shape for every tag/filter toggle |
| `AppMenu` | the flat brand-menu list: one grouped surface, a phone sheet and a desktop over-panel from the same DOM, plus the `--color-scrim` dimming layer it shares with `Modal` |
| `Icon` | emoji used as navigation iconography (📋 🍳 🍽 📝 🌱 📅 📄 🧩 ✉️ 👁️ 🎓 📊 ⚙) plus the glyph furniture (`«` `»` `☰` `↻`) |
| `dialog` | `window.confirm` / `window.prompt` (19 call sites): `confirmDialog`, `promptDialog`, `DialogHost` |
| `Toast` | per-action "Saved." / "Added ✓" timers that lived in one view, plus clipboard failures that were swallowed; `showToast`, `dismissToast`, `ToastHost` |
| `Input`, `Select` | base `input, select {}` + `:focus` in App.css |
| `Page` | `.lists-view` / `.calendar-view` / `.mealplan-view` / `.recipes-view` shells |
| `StickyForm` | `.add-item-form` / `.add-event-form` / `.add-entry-form` / `.import-form` |
| `GroupHeading`, `GroupList` | `.day-group h2` / `.day-group ul` / `.list-group h2` |
| `SectionLabel` | `.list-section h3`, `.today-agenda h3` (not yet: `.sidebar-group-name`, `.sidebar-title`) |
| `EmptyState` | `.empty-state` in the four list/calendar/meal-plan/recipes views |
| `Page` (`wide`) | the per-view 1180px / 1280px reporting shells in Email, Vision and Usage |
| `StatusText` | `.saved-note` (ChatView + NotesView) |
| `SourceDot` | `.source-dot` (TodayAgenda + CalendarView) |
| `Badge` | `.priority-badge`, `.due-badge`, `.private-badge` |
| `Modal` | `.backup-warning-overlay` + `.backup-warning-modal` |
| `TextareaSheet` | the native `resize: vertical` grip on touch, plus the bespoke long-text editing shape each surface was inventing for a phone |

### Multi-line text is a sheet, not a taller box

Every `<textarea>` in the app gets the same touch affordance from `ui/TextareaSheet.tsx`, mounted
once by `App.tsx`: while the field has focus, a 44px corner control (`⤢`, where the native resize
grip used to be) opens a full-screen editor with a sticky Save footer. On a coarse pointer
`controls.css` removes the grip centrally — a ~15px target no thumb can hit — and desktop keeps
drag-resize and gains the same expander.

It is opt-out, not opt-in. A field that already owns its own full-screen surface marks itself with
`data-no-textarea-sheet`: the chat composer (the send surface, which grows on its own) and the
prompt-stack editors (which have their own Save/dirty contract). Everything else is covered by
default, including fields inside a dialog, because the expander is portaled into that dialog.

Inline fields still grow with their content rather than sitting at a fixed `rows`: that policy is
`hooks/useAutoGrowTextarea.ts`, shared by the chat composer and the message editor, and it reads its
ceiling from the field's own `max-height` so the design system keeps owning the number.

`frontend/scripts/verify-textarea-sheet.mjs` guards the whole contract (one host, write-back through
React's value tracker, the touch policy, the keyboard-aware anchor, and the two opt-outs).

### Toasts are for outcomes that outlive the control

Inline status stays where the action happened: Notes' "Saved." beside the button, a chat message's
"Copied" label. `ui/Toast.tsx` is for the rest — an added calendar event (with an "Open calendar"
action), a clipboard that refused to write, a background action whose only trace would otherwise be
a vanished row. Raise one with `showToast({ message, detail?, tone?, action?, duration? })` from any
handler; `ToastHost` is already mounted beside `DialogHost`.

The queue keeps at most three, replaces an identical message rather than stacking it, and pauses
its timer while hovered or focused so an action cannot disappear under the pointer. Tapping the
toast body dismisses it; its action and close controls stop propagation so one of them never
dismisses it twice. The stack sits on the `toast` rung of the z-index ladder, above modals and the
textarea sheet, and is always in the DOM with `aria-live="polite"` so the first notification is
announced.

`frontend/scripts/verify-toast.mjs` guards the queue's rules (defaults, cap, replacement,
dismissal, subscriptions) without needing a browser.

## Not yet migrated (deliberate)

- `.read-only-badge`, `.meal-label`, `.recipe-meta` — same family as `Badge`, but each carries one
  property (an inherited colour, a different font-size) that `Badge` doesn't model yet.
- Row primitives (`.sidebar-row`, `.document-row`, `.preset-row`) — active vs selected differ per
  view; needs a `ListRow` that models both before it's worth it.
- `.empty-state.small` at ~11 call sites still uses the bare classes. There is now exactly one
  definition (in `Text.css`, aliased to `.empty-state--small`); a future pass can switch the call
  sites over and delete the alias.
- The remaining icon-ish buttons that don't match a variant exactly: `.tab-close`, `.change-key`,
  `.tab`, `.canvas-panel-copy`, `.raw-toggle`, `.visibility-toggle`, `.sidebar-row-delete` and
  friends (destructive ✕ at a *fainter* resting colour than `icon-danger`).
- App.css's bare-element block for `button` / `input` / `select` / `textarea` is still present, so
  any un-migrated bare element keeps its styling. It becomes deletable once the last raw element is
  migrated.

## Verifying a change

`frontend/src/ui/README.md` is prose; the actual check is rendered. The harness lives outside the
repo (it needs a browser): boot the built `dist/` behind a static server, mock `/v1/**`, and for
each view record a screenshot plus the computed style of every element. Diff two runs and any
real change — including focus and box dimensions — shows up as a property delta. That is how the
unlock field's focused border (which had been relying on declaration order to stay neutral) was
caught.
