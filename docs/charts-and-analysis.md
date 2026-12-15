# Chart display and the Python analysis sandbox

*Design note. Read alongside `docs/principles.md` (the LLM reasons, clients display) and
`docs/feature-gap-analysis.md` (analytical/display gaps ranked).*

## Why

Dibbler can already answer analytical questions: `run_sql` plus the tool surface reaches every
household table. What it could not do was **show** the answer. Every result was prose or a Markdown
table, and a table is a poor way to see a trend, a distribution, or a comparison.

Two additions close that gap without turning Dibbler into a general code interpreter:

1. **Charts as a reply format.** The model emits a fenced `chart` block containing a Vega-Lite spec
   with inline values. The frontend renders it natively. No image pipeline, no new storage, no
   arbitrary HTML.
2. **A bounded Python sandbox.** When the question needs real statistics, a forecast, a scenario
   model, or a custom plot, `analyze_data` runs one read-only SQL query, hands the CSV to an
   isolated Python container, and returns stdout plus artifact files. The sandbox has no database,
   no secrets, and no network.

Together they are the "analyst with a notebook" direction: deterministic computation, a display
layer, and a report artifact — not an agent with hands.

## Charts as a reply format

A chart is text:

````
```chart
{"data":{"values":[{"month":"Jul","spend":420},{"month":"Aug","spend":512}]},
 "mark":{"type":"bar","tooltip":true},
 "encoding":{"x":{"field":"month","type":"ordinal","title":"Month"},
             "y":{"field":"spend","type":"quantitative","title":"Spend ($)"}}}
```
````

`frontend/src/components/charts/ChartMarkdown.tsx` intercepts that fence at the `pre` level (not
`code`, so the `<figure>` never nests inside a `<pre>`) and renders `ChartBlock`, which embeds the
spec with `vega-embed`. Because the spec is part of `chat_messages.content`, it persists, reloads,
forks, swipes, and backs up with no schema change. The same renderer is wired into
`DocumentsView`, so a saved report is a Markdown document containing a chart block.

### The safety gate

`frontend/src/components/charts/sanitizeChartSpec.ts` is the one gate between model text and
vega-embed:

- inline `data.values` only; a `data` source may not name `url`, `sequence`, `graticule`, or
  `sphere` (nothing fetched or generated from outside the message). A *row* with a column called
  `url` is ordinary data and stays allowed,
- no `href` keys and no image marks (no links, no remote images),
- at most 1,000 inline rows and 120 KB of spec,
- a spec must contain one of `mark`, `layer`, `facet`, `hconcat`, `vconcat`, `concat`, `repeat`,
  or `spec`.

Raw HTML was already disabled in `react-markdown` (no `rehype-raw`), so this is the only new
surface. The renderer never installs a remote loader, and `ChartBlock` reads the app's CSS tokens
for axis/grid/category colours — charts follow light/dark and the existing palette.

The artifact route is hardened separately, because a Python run can produce an SVG: it is served
with `content-security-policy: sandbox` and `x-content-type-options: nosniff`, so opening an
artifact URL directly puts it in an opaque origin where its script cannot read the app. The
sandbox's MIME table deliberately omits `.html`, so an HTML file downloads instead of rendering.

The chart guidance (`orchestrator/src/util/chartGuidance.ts`) is added to the first system message
(`loop.ts`) only when tools are present. It is deliberately short: aggregate in SQL, use inline
values, omit width, label axes, and do not repeat the same numbers as a table.

## The Python sandbox

### Shape

```
chat turn
   │
   ▼
analyze_data (core tool)
   │  1. read-only SQL through the agent role, bounded to 5,000 rows
   │  2. CSV text in the request; never a connection string
   ▼
python-sandbox (separate container, internal-only, no network)
   │  Python: pandas, numpy, scipy, matplotlib, altair, openpyxl, pyarrow
   │  writes output/ files
   ▼
artifact store (Postgres bytea, RLS-scoped) ──► GET /v1/artifacts/:id
   │
   ▼
assistant message: a chart fence (from a .vl.json) or an artifact image link
```

The tool is registered only when all three pieces exist: an agent SQL identity, a reachable
sandbox (`/healthz` probed once at boot), and an artifact store. If any is missing, `analyze_data`
is simply not offered — the same fail-closed shape `run_sql` uses.

### What the sandbox is allowed to do

- Read `data/data.csv` (the one dataset the orchestrator produced).
- Write under its per-run `output/` directory.
- Use the pinned scientific stack.
- Print to stdout/stderr.

### What it cannot do

- **No database.** It never receives a connection string, a Postgres credential, or a user id.
- **No network.** The compose service is attached to `sandbox-net`, an `internal: true` Docker
  network shared only with the orchestrator — no gateway, no NAT, so nothing leaves the host.
  `runner.py`'s audit hook additionally rejects socket creation, subprocesses, `ctypes.dlopen`, and
  writes outside the run directory.
- **No secrets.** Nothing from the orchestrator's environment is forwarded.
- **No unbounded resources.** The sandbox server caps request, dataset, file, and output sizes;
  `runner.py` sets CPU, address-space, file-size, fd, and process limits; the container has
  `mem_limit`, `pids_limit`, `read_only`, `cap_drop: ALL`, and a 256 MB tmpfs for `/tmp`.
- **No runtime package installs.** The image is pinned at build time; there is no network and no
  `pip` path.
- **Concurrency is bounded by the container, not serialized.** The HTTP server is threaded, so two
  runs can overlap; each is capped at 2 GB of address space inside a 2 GB `mem_limit`, so the
  realistic worst case is an OOM kill of the run that overcommitted rather than host pressure. If
  overlap ever matters, a one-slot queue in `server.py` is the fix.

A failure returns stdout/stderr to the model so it can fix the program and try again. Every run is
recorded in `python_runs` (code, SQL, status, duration, error), and every artifact is scoped to the
user and chat by the same RLS policy as the rest of the app.

### Limits and deliberate non-goals

- **Rows, not dataframes.** 5,000 rows and ~2 MB of CSV is the boundary. A question that needs the
  whole table should aggregate in SQL first; that is also the better analysis.
- **One dataset per run.** The tool's SQL argument is one read-only statement. Multi-source joins
  belong in the SQL, not in Python.
- **No scheduled analysis yet.** `analyze_data` works inside a routine's linked chat, but a
  routine cannot yet read a saved report or compare runs. That is the next step, not this one.
- **No report table.** v1 reuses Markdown documents for saved reports; a structured
  `analysis_reports` table can come later if pinning/filtering needs it.
- **No arbitrary interactive HTML.** Plotly-style output is intentionally out. Static SVG or a
  Vega-Lite spec cover the deployment cases and keep the surface small.

## Applying the migration

`db/migrations/0079_analysis.sql` creates `analysis_artifacts` and `python_runs`, both RLS-scoped:

```
docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0079_analysis.sql
```

The orchestrator must be rebuilt and the `python-sandbox` service started for `analyze_data` to
appear. Without `DIBBLER_PYTHON_SANDBOX_URL` (or if the probe fails), charts still work — they
need no sandbox at all.

## Verification

- `orchestrator/scripts/verify-charts.mjs` — the sanitizer's accept/reject contract, that the
  guidance is injected by `loop.ts` only on the tools-present path, and that a tool-produced
  chart/artifact is appended only when the answer omitted it.
- `orchestrator/scripts/verify-analyze.mjs` — the SQL envelope, CSV handoff, artifact scoping,
  the attempt/outcome audit pair, refusal path, and fail-closed registration.
- `orchestrator/scripts/verify-server.mjs` — the artifact route: auth-gated, 404 for an unknown id,
  the stored MIME type, and the sandbox CSP.
- `orchestrator/scripts/verify-python-sandbox-client.mjs` — the wire boundary: a normal `/run`
  response passes through, a partial or malformed one degrades to a usable shape instead of
  throwing, a non-2xx and an unreachable sandbox both surface as errors, and `probe()` is false
  for an absent URL, a transport failure, and a non-2xx health response.
- `python-sandbox/self_check.py` — the audit hook: plain computation and in-run writes pass;
  outside writes, sockets, subprocesses, and `ctypes` are refused.
- Browser behavior (vega-embed actually rendering a spec) is a deployed check: open a chat with a
  chart and toggle light/dark.
