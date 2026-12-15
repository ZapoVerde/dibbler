// Proves the Limits read model: each provider's response shape is parsed into the same vocabulary,
// a window's projection is computed from the clock it is given rather than a clock it reads, the
// verdict never reassures when it cannot know, and one provider's failure is one card.
//
// No network and no Postgres: the parsers are pure, and readProviderLimits takes an injected fetch
// and a fake PostgresClient shaped like io/postgres.ts. The upstream bodies here are copied from the
// providers' own documentation and from live responses.

import {
  monthBefore,
  projectWindow,
  assessLimits,
  levelRank,
} from '../dist/io/providerLimits/assess.js';
import {
  parseDeepSeekBalance,
  parseGoWindows,
  parseOpenRouterKey,
} from '../dist/io/providerLimits/parse.js';
import { parseLocalSpend } from '../dist/io/providerLimits/localSpend.js';
import { readProviderLimits, LIMITS_READING_CREDENTIALS } from '../dist/io/providerLimits/read.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- OpenCode Go windows ----------------------------------------------------------------------

const goBody = {
  usage: {
    rolling: { status: 'ok', percent: 0, resetsAt: '2026-11-26T04:57:45.596Z' },
    weekly: { status: 'ok', percent: 32, resetsAt: '2026-11-30T00:00:00.000Z' },
    monthly: { status: 'ok', percent: 33, resetsAt: '2026-12-05T10:48:27.000Z' },
  },
};

{
  const parsed = parseGoWindows(goBody);
  assert(parsed.ok, 'a real Go body parses');
  if (parsed.ok) {
    const ids = parsed.value.map((w) => w.id);
    assert(ids.join(',') === 'rolling,weekly,monthly', 'the three windows keep the provider order');
    const rolling = parsed.value[0];
    assert(rolling.usedPercent === 0 && rolling.label === '5-hour', 'the rolling window carries its own label and percent');
    assert(rolling.windowSeconds === 5 * 60 * 60, 'the 5-hour window states its own length');
    assert(parsed.value[2].windowSeconds === null, 'the monthly window does not claim a length the API never states');
    assert(parsed.value[1].resetsAt === '2026-11-30T00:00:00.000Z', 'reset instants are normalised to ISO');
  }
}

{
  const parsed = parseGoWindows({ usage: { weekly: { status: 'rate-limited', percent: 100, resetsAt: null } } });
  assert(parsed.ok && parsed.value.length === 1, 'a body with one meter yields one window');
  if (parsed.ok) {
    assert(parsed.value[0].limited === true, 'a rate-limited status becomes `limited`');
    assert(parsed.value[0].resetsAt === null, 'a missing reset instant stays null rather than becoming a date');
  }
}

{
  const parsed = parseGoWindows({ usage: { weekly: { status: 'ok' } } });
  assert(!parsed.ok, 'a meter with no percent is a stated failure, never a zero');
  assert(!parseGoWindows({}).ok, 'a body with no usage block fails with a reason');
  assert(!parseGoWindows(null).ok, 'a null body fails rather than throwing');
}

// --- DeepSeek balance -------------------------------------------------------------------------

{
  const parsed = parseDeepSeekBalance({
    is_available: true,
    balance_infos: [{ currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' }],
  });
  assert(parsed.ok, 'a real DeepSeek body parses');
  if (parsed.ok) {
    assert(parsed.value.currency === 'CNY' && parsed.value.total === 110, 'the decimal-string fields become numbers');
    assert(parsed.value.granted === 10 && parsed.value.toppedUp === 100, 'granted and topped-up are kept beside the total');
  }
}

{
  const parsed = parseDeepSeekBalance({
    balance_infos: [
      { currency: 'CNY', total_balance: '8.00' },
      { currency: 'USD', total_balance: '4.50' },
      { currency: 'EUR', total_balance: '3.00' },
    ],
  });
  assert(parsed.ok && parsed.value.currency === 'USD' && parsed.value.total === 4.5, 'USD is preferred when the body offers more than one currency');
  assert(!parseDeepSeekBalance({ is_available: true }).ok, 'a body with no balance_infos fails with a reason');
}

// --- OpenRouter key ---------------------------------------------------------------------------

{
  const parsed = parseOpenRouterKey({
    data: { usage: 25.5, usage_daily: 1.25, usage_weekly: 8.91, usage_monthly: 25.5, limit: 100, limit_remaining: 74.5, limit_reset: 'monthly', label: 'sk-or-v1-au7...890' },
  });
  assert(parsed.ok, 'a real OpenRouter body parses');
  if (parsed.ok) {
    assert(parsed.value.spend.dailyUsd === 1.25 && parsed.value.spend.weeklyUsd === 8.91, 'daily and weekly spend are carried');
    assert(parsed.value.cap && parsed.value.cap.limitUsd === 100 && parsed.value.cap.remainingUsd === 74.5, 'the key cap and what is left under it are both kept');
    assert(parsed.value.cap.resetInterval === 'monthly', 'the cap keeps the provider\'s own reset period');
  }
}

{
  const parsed = parseOpenRouterKey({ data: { usage: 3, usage_daily: 1, usage_weekly: 2, usage_monthly: 3, limit: null, limit_remaining: null } });
  assert(parsed.ok && parsed.value.cap === null, 'a key with no spending ceiling reports no cap rather than a zero one');
  assert(!parseOpenRouterKey({ data: {} }).ok, 'a body with no usage figures fails with a reason');
}

// --- Projection -------------------------------------------------------------------------------

const now = new Date('2026-11-26T03:00:00.000Z');

{
  // 5-hour window with 2h left: 3h elapsed of 5h, 30% used -> 50% at the reset.
  const window = {
    id: 'rolling',
    label: '5-hour',
    usedPercent: 30,
    limited: false,
    resetsAt: '2026-11-26T05:00:00.000Z',
    windowSeconds: 5 * 60 * 60,
    projection: null,
  };
  const projection = projectWindow(window, now);
  assert(projection !== null, 'a window with a stated length and enough elapsed time projects');
  if (projection) {
    assert(projection.percentAtReset === 50, 'the projection extrapolates the pace to the reset (30% over 3/5 of the window = 50%)');
    assert(projection.percentPerDay === 240, 'the daily pace is derived from the same figures (30% over 0.6 of a 5-hour window = 240%/day at this rate)');
    assert(projection.assumedCycle === false, 'a stated length is not flagged as an assumed cycle');
  }
}

{
  // 20 minutes into a 5-hour window: one call must not look like a runaway.
  const window = {
    id: 'rolling',
    label: '5-hour',
    usedPercent: 20,
    limited: false,
    resetsAt: '2026-11-26T07:40:00.000Z',
    windowSeconds: 5 * 60 * 60,
    projection: null,
  };
  assert(projectWindow(window, now) === null, 'a window barely begun is not projected — the verdict falls back to the live percent');
}

{
  const window = {
    id: 'monthly',
    label: 'Monthly',
    usedPercent: 33,
    limited: false,
    resetsAt: '2026-12-05T10:48:27.000Z',
    windowSeconds: null,
    projection: null,
  };
  const projection = projectWindow(window, now);
  assert(projection !== null, 'the monthly window still projects, from an inferred cycle');
  if (projection) {
    assert(projection.assumedCycle === true, 'the inferred monthly cycle is flagged so the page can say it is an assumption');
    assert(projection.percentAtReset >= window.usedPercent, 'a projection never reads as less usage than already happened');
  }
  assert(projectWindow({ ...window, resetsAt: null }, now) === null, 'a window with no reset instant is not projected');
}

{
  assert(monthBefore(new Date('2026-03-31T00:00:00Z')).toISOString() === '2026-02-28T00:00:00.000Z', 'monthBefore clamps a short month instead of rolling into March');
  assert(monthBefore(new Date('2026-01-15T00:00:00Z')).toISOString() === '2025-12-15T00:00:00.000Z', 'monthBefore crosses the year boundary');
}

// --- Assessment -------------------------------------------------------------------------------

const windowAt = (usedPercent, resetsAt, id = 'rolling') => ({
  id,
  label: id,
  usedPercent,
  limited: false,
  resetsAt,
  windowSeconds: id === 'rolling' ? 5 * 60 * 60 : id === 'weekly' ? 7 * 24 * 60 * 60 : null,
  projection: null,
});

{
  // Half of a 5-hour window elapsed, 20% used -> projected 40% -> comfortable.
  const assessment = assessLimits({
    windows: [windowAt(20, '2026-11-26T05:30:00.000Z')],
    balance: null,
    cap: null,
    spend: null,
    local: { calls: 10, costUsd: 1, dailyUsd: 0.1, lookbackDays: 30 },
    now,
  });
  assert(assessment.level === 'comfortable', 'a pace that lands under 60% is comfortable');
  assert(assessment.windowId === 'rolling' && assessment.projectedPercent === 40, 'the assessment names the window and the projected percent it read');
}

{
  // 2h in of 5h, 70% used -> projected 175% -> over.
  const assessment = assessLimits({
    windows: [windowAt(70, '2026-11-26T06:00:00.000Z')],
    balance: null,
    cap: null,
    spend: null,
    local: null,
    now,
  });
  assert(assessment.level === 'over', 'a pace that runs past the allowance is `over`, not merely `tight`');
}

{
  const assessment = assessLimits({
    windows: [windowAt(100, '2026-11-26T05:00:00.000Z')],
    balance: null,
    cap: null,
    spend: null,
    local: null,
    now,
  });
  assert(assessment.level === 'over', 'a window at 100% with no rate-limited flag still reads as over');
}

{
  const assessment = assessLimits({
    windows: [windowAt(10, '2026-11-26T05:00:00.000Z')],
    balance: { currency: 'USD', total: 0, granted: 0, toppedUp: 0 },
    cap: null,
    spend: null,
    local: { calls: 5, costUsd: 2, dailyUsd: 0.5, lookbackDays: 30 },
    now,
  });
  assert(assessment.level === 'exhausted', 'a zero balance outranks a healthy window — that is what refuses the next request');
}

{
  const assessment = assessLimits({
    windows: [],
    balance: { currency: 'CNY', total: 110, granted: 10, toppedUp: 100 },
    cap: null,
    spend: null,
    local: { calls: 5, costUsd: 2, dailyUsd: 0.5, lookbackDays: 30 },
    now,
  });
  assert(assessment.level === 'unknown', 'a non-USD balance is reported but never converted, so no runway is claimed');
  assert(assessment.runwayDays === null, 'a CNY balance produces no dollar runway');
}

{
  const assessment = assessLimits({
    windows: [],
    balance: { currency: 'USD', total: 10, granted: 0, toppedUp: 10 },
    cap: null,
    spend: null,
    local: { calls: 5, costUsd: 0, dailyUsd: 0, lookbackDays: 30 },
    now,
  });
  assert(assessment.level === 'unknown', 'a positive balance with no recorded burn rate is `unknown`, never `comfortable`');
  assert(assessment.runwayDays === null, 'no burn rate means no runway');
}

{
  const assessment = assessLimits({
    windows: [],
    balance: { currency: 'USD', total: 10, granted: 0, toppedUp: 10 },
    cap: null,
    spend: null,
    local: { calls: 30, costUsd: 3, dailyUsd: 0.1, lookbackDays: 30 },
    now,
  });
  assert(assessment.level === 'comfortable', 'a balance with 100 days of runway at the recorded rate is comfortable');
  assert(assessment.runwayDays === 100, 'the runway is the balance over the daily local spend');
}

{
  // 20 days of runway at the recorded rate: a top-up is not urgent, but it is worth knowing.
  const assessment = assessLimits({
    windows: [],
    balance: { currency: 'USD', total: 2, granted: 0, toppedUp: 2 },
    cap: null,
    spend: null,
    local: { calls: 30, costUsd: 3, dailyUsd: 0.1, lookbackDays: 30 },
    now,
  });
  assert(assessment.level === 'watch' && assessment.runwayDays === 20, 'twenty days of headroom reads as worth watching');
}

{
  // A monthly key cap, a third of the way through the month: $12 spent of $20 already — on pace for
  // $36, which is past the cap. The 30-day local average must not be what decides this.
  const assessment = assessLimits({
    windows: [],
    balance: null,
    cap: { limitUsd: 20, remainingUsd: 8, resetInterval: 'monthly' },
    spend: { dailyUsd: 0.2, weeklyUsd: 2, monthlyUsd: 12 },
    local: { calls: 30, costUsd: 3, dailyUsd: 0.01, lookbackDays: 30 },
    now: new Date('2026-11-10T00:00:00.000Z'),
  });
  assert(assessment.level === 'over', 'a periodic cap on pace to be exceeded reads as over');
  assert(
    assessment.projectedPercent !== null && assessment.projectedPercent > 100,
    'the cap projection is a percent of the cap, like a plan window',
  );
  assert(
    assessment.runwayDays === null,
    'a periodic cap reports no day-count runway — the period boundary is what governs it',
  );
}

{
  // A lifetime cap (no reset period): the only rate available is this deployment's own daily spend.
  const assessment = assessLimits({
    windows: [],
    balance: null,
    cap: { limitUsd: 100, remainingUsd: 2, resetInterval: null },
    spend: null,
    local: { calls: 30, costUsd: 3, dailyUsd: 0.5, lookbackDays: 30 },
    now,
  });
  assert(assessment.level === 'tight', 'four days under a lifetime key cap is tight');
  assert(assessment.runwayDays === 4, 'the lifetime cap runway is the remaining amount over the daily local spend');
}

{
  // A periodic cap whose provider reported no spend for that period: nothing can be projected.
  const assessment = assessLimits({
    windows: [],
    balance: null,
    cap: { limitUsd: 20, remainingUsd: 8, resetInterval: 'daily' },
    spend: null,
    local: { calls: 30, costUsd: 3, dailyUsd: 0.3, lookbackDays: 30 },
    now,
  });
  assert(assessment.level === 'unknown', 'a periodic cap with no period spend is unknown, never comfortable');
  assert(assessment.runwayDays === null, 'and it claims no runway, because the local daily rate is a different period');
}

{
  const assessment = assessLimits({
    windows: [],
    balance: null,
    cap: null,
    spend: { dailyUsd: 1, weeklyUsd: 5, monthlyUsd: 20 },
    local: null,
    now,
  });
  assert(assessment.level === 'unknown', 'a spend history with no limit at all has no verdict to give');
}

assert(levelRank('exhausted') > levelRank('over') && levelRank('over') > levelRank('tight'), 'the level ordering is worst-first');
assert(levelRank('comfortable') > levelRank('unknown'), '`unknown` ranks below every known level, so it never wins a comparison');

// --- Local spend mapping ----------------------------------------------------------------------

{
  const spend = parseLocalSpend([
    { provider_key: 'opencode-go', base_url: null, calls: '1194', cost_usd: '0.924700' },
    { provider_key: 'opencode-go', base_url: null, calls: '114', cost_usd: '0.621234' },
    { provider_key: 'deepseek', base_url: 'https://api.deepseek.com', calls: '240', cost_usd: '0' },
    // Saved as plain openai-compatible, but its base URL names the provider: it must still be
    // attributed, or OpenRouter's card would show no calls beside a spend history it produced.
    { provider_key: 'openai-compatible', base_url: 'https://openrouter.ai/api/v1', calls: '99', cost_usd: '9.99' },
    { provider_key: 'unknown', base_url: null, calls: '376', cost_usd: '0' },
    { provider_key: 'openai-compatible', base_url: 'http://localhost:11434/v1', calls: '7', cost_usd: '0' },
  ]);
  assert(spend.size === 3, 'two connections for one provider collapse into one figure; an unattributable row is skipped');
  assert(spend.get('opencode-go').calls === 1308, 'two OpenCode Go connections accumulate rather than the last winning');
  assert(spend.get('opencode-go').costUsd === 1.545934, 'accumulated cost is rounded to micro-dollars, not left as float noise');
  assert(spend.get('deepseek').costUsd === 0, 'a provider that reports no cost keeps a real call count beside a zero cost');
  assert(spend.get('deepseek').dailyUsd === 0, 'a zero cost yields a zero daily rate, not a divide error');
  assert(spend.get('openrouter').calls === 99 && spend.get('openrouter').costUsd === 9.99, 'an openai-compatible row is attributed by its base URL host');
  assert(!spend.has('gemini'), 'a local endpoint with no known host stays unattributed rather than being guessed');
}

// --- The reader, with an injected fetch and a fake Postgres -----------------------------------

const fakeDb = {
  async withSystemScope(fn) {
    return fn({
      async query(sql) {
        if (sql.includes('from llm_calls')) {
          return [{ provider_key: 'opencode-go', base_url: null, calls: '100', cost_usd: '0.5' }];
        }
        return [];
      },
      async execute() {
        return { rows: [], rowCount: 0 };
      },
    });
  },
  async withUserScope(_u, fn) {
    return fn({ async query() { return []; }, async execute() { return { rows: [], rowCount: 0 }; } });
  },
};

function fakeCredentials(keys) {
  return {
    async resolve(name) {
      return keys[name];
    },
    async list() {
      return [];
    },
    async set() {},
    async delete() { return false; },
    async isWritable() { return true; },
  };
}

function fakeFetch(routes) {
  return async (url) => {
    const key = Object.keys(routes).find((route) => url.startsWith(route));
    if (!key) return new Response('not found', { status: 404 });
    const route = routes[key];
    if (route.status !== undefined) return new Response(route.body ?? '', { status: route.status });
    return new Response(JSON.stringify(route.body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

{
  const report = await readProviderLimits({
    db: fakeDb,
    credentials: fakeCredentials({
      opencode_go_api_key: 'go-key',
      deepseek_api_key: 'ds-key',
      openrouter_api_key: 'or-key',
    }),
    now,
    fetchImpl: fakeFetch({
      'https://opencode.ai/zen/go/v1/usage': { body: goBody },
      'https://api.deepseek.com/user/balance': { body: { is_available: true, balance_infos: [{ currency: 'USD', total_balance: '12.34' }] } },
      'https://openrouter.ai/api/v1/key': { status: 401, body: '{"error":{"message":"User not found."}}' },
    }),
  });

  assert(report.providers.length === 7, 'every provider the page knows about gets a card — none is silently omitted');
  assert(report.cacheSeconds === 60, 'the report states its own cache window so the page can say how fresh it is');
  assert(report.generatedAt === now.toISOString(), 'the report timestamps the read, not the response');

  const go = report.providers.find((p) => p.id === 'opencode-go');
  assert(go.state === 'ok' && go.windows.length === 3, 'OpenCode Go reads its three windows');
  assert(go.windows[0].projection !== null, 'the reader attaches each window its projection');
  assert(go.local && go.local.calls === 100, 'the local spend is attached to the provider it belongs to');

  const deepseek = report.providers.find((p) => p.id === 'deepseek');
  assert(deepseek.state === 'ok' && deepseek.balance.total === 12.34, 'DeepSeek reads its balance');
  assert(deepseek.local === null, 'a provider with no recorded calls reports no local spend rather than a zero row');

  const openrouter = report.providers.find((p) => p.id === 'openrouter');
  assert(openrouter.state === 'error', 'a rejected key is one card in error');
  assert(openrouter.reason === 'the saved key was rejected by the provider', 'the reason names the provider failure and never echoes the key');
  assert(!JSON.stringify(report).includes('go-key') && !JSON.stringify(report).includes('ds-key'), 'no credential value appears anywhere in the report');

  for (const id of ['gemini', 'voyage', 'openai', 'opendesign']) {
    const provider = report.providers.find((p) => p.id === id);
    assert(provider.state === 'unsupported', `${id} is reported as having no key-readable usage API, not omitted`);
    assert(typeof provider.reason === 'string' && provider.reason.length > 0, `${id} says why, so the empty card is not read as "fine"`);
  }
}

{
  const report = await readProviderLimits({
    db: fakeDb,
    credentials: fakeCredentials({}),
    now,
    fetchImpl: fakeFetch({}),
  });
  const go = report.providers.find((p) => p.id === 'opencode-go');
  assert(go.state === 'missing', 'a provider with no saved key is `missing`, which is different from unreadable');
  assert(go.reason.includes('Settings → Credentials'), 'the missing reason says where to fix it');
  assert(go.assessment.level === 'unknown', 'a provider that was never asked has no verdict');
}

{
  const report = await readProviderLimits({
    db: fakeDb,
    credentials: fakeCredentials({ opencode_go_api_key: 'go-key' }),
    now,
    fetchImpl: fakeFetch({ 'https://opencode.ai/zen/go/v1/usage': { body: { unexpected: true } } }),
  });
  const go = report.providers.find((p) => p.id === 'opencode-go');
  assert(go.state === 'error' && go.reason.includes('usage block'), 'a renamed response body degrades to a named failure, not a blank card');
}

{
  // A fetch that throws must be caught, not propagated — one unreachable provider cannot blank the page.
  const report = await readProviderLimits({
    db: fakeDb,
    credentials: fakeCredentials({ opencode_go_api_key: 'go-key' }),
    now,
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  const go = report.providers.find((p) => p.id === 'opencode-go');
  assert(go.state === 'error' && go.reason === 'the provider could not be reached', 'an unreachable provider is a stated error on its own card');
}

{
  const deportment = [...LIMITS_READING_CREDENTIALS].sort();
  assert(
    deportment.join(',') === 'deepseek_api_key,opencode_go_api_key,openrouter_api_key',
    'the invalidation set names exactly the keys the report reads, so a rotation on any of them drops the cache',
  );
}
