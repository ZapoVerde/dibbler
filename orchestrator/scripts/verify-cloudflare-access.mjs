// Proves io/cloudflareAccess.ts's diff logic and the two properties that make this module safe to
// wire into a live Access application: read-modify-write must preserve every field it does not own,
// and a policy whose include list is not a plain email list must be refused rather than guessed at.
// Pure functions are called directly; the client is driven against a real local HTTP server so the
// request shape (method, path, body) is what would actually be sent.

import { createServer } from 'node:http';
import {
  createCloudflareAccessClient,
  describeAccessRule,
  planAccessSync,
  planWouldLockEveryoneOut,
  snapshotEmails,
} from '../dist/io/cloudflareAccess.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- classify one include entry ---
assert(describeAccessRule({ email: { email: 'A@B.com' } }).kind === 'email', 'an email include is recognised as an email rule');
assert(describeAccessRule({ email: { email: 'A@B.com' } }).value === 'a@b.com', 'the address is normalised to lowercase');
assert(describeAccessRule({ email_domain: { domain: 'example.com' } }).kind === 'email_domain', 'an email_domain include is recognised');
assert(describeAccessRule({ email_domain: { domain: 'example.com' } }).value === 'example.com', 'the domain is carried through');
assert(describeAccessRule({ everyone: {} }).kind === 'other', 'an "everyone" include is classified as other');
assert(describeAccessRule({ google: { id: 'x' } }).kind === 'other', 'a Google/group include is classified as other');
assert(describeAccessRule(null).kind === 'other', 'a malformed include is classified as other rather than throwing');

const emailPolicy = {
  policyId: 'p1',
  name: 'household',
  raw: { name: 'household', decision: 'allow', include: [], require: [], exclude: [] },
  rules: [
    { kind: 'email', value: 'dana@example.com' },
    { kind: 'email', value: 'old@example.com' },
  ],
};
assert(snapshotEmails(emailPolicy).join(',') === 'dana@example.com,old@example.com', 'snapshotEmails returns only explicit addresses');

// --- the diff ---
const plan = planAccessSync(['Dana@Example.com', 'alex@example.com', 'alex@example.com'], emailPolicy);
assert(plan.manageable, 'an all-email policy is manageable');
assert(plan.add.join(',') === 'alex@example.com', 'the diff adds an address that is missing (deduped)');
assert(plan.remove.join(',') === 'old@example.com', 'the diff removes an address nobody claims');
assert(plan.unchanged.join(',') === 'dana@example.com', 'an already-present address (differing only in case) is unchanged');
assert(plan.emails.join(',') === 'alex@example.com,dana@example.com', 'the desired set is normalised, deduped and sorted');

const noopPlan = planAccessSync(['dana@example.com'], { ...emailPolicy, rules: [{ kind: 'email', value: 'dana@example.com' }] });
assert(noopPlan.add.length === 0 && noopPlan.remove.length === 0, 'an already-in-step policy produces no changes');

const removingLast = planAccessSync([], emailPolicy);
assert(
  removingLast.remove.length === 2,
  'removing every address is a computed diff, not refused by the planner itself',
);
assert(
  planWouldLockEveryoneOut(removingLast, emailPolicy),
  'the plan is flagged as a lockout when it would leave the policy with no address',
);
assert(
  !planWouldLockEveryoneOut(noopPlan, emailPolicy),
  'an in-step plan is never a lockout, even though the policy has addresses',
);
assert(
  !planWouldLockEveryoneOut(planAccessSync([], { ...emailPolicy, rules: [] }), { ...emailPolicy, rules: [] }),
  'a policy that is already empty is not a lockout to guard against (nothing to remove)',
);

// --- a policy that is not a plain email list is refused, with a reason ---
const domainPolicy = {
  ...emailPolicy,
  rules: [{ kind: 'email_domain', value: 'example.com' }, { kind: 'email', value: 'dana@example.com' }],
};
const domainPlan = planAccessSync(['alex@example.com'], domainPolicy);
assert(!domainPlan.manageable, 'a policy with a domain include is reported as unmanageable');
assert(domainPlan.add.length === 0 && domainPlan.remove.length === 0, 'an unmanageable policy produces no changes at all');
assert(domainPlan.reason.includes('example.com'), 'the reason names the domain rule that blocks the sync');
assert(
  domainPlan.reason.includes('dashboard'),
  'the reason points at where the change actually has to be made',
);

// --- the client: real HTTP, fake Cloudflare ---
const accountId = 'acct-1';
const appId = 'app-1';
const policyId = 'policy-1';
const token = 'test-token';
const appPolicyPath = `/client/v4/accounts/${accountId}/access/apps/${appId}/policies/${policyId}`;
const reusablePolicyPath = `/client/v4/accounts/${accountId}/access/policies/${policyId}`;

let requests = [];
let policyBody;
// Controls what the account-level GET answers: a reusable policy exists there, a legacy one does not.
let reusablePolicyExists;

function reset(policy, reusable) {
  requests = [];
  policyBody = policy;
  reusablePolicyExists = reusable;
}

function householdPolicy({ reusable, include = [{ email: { email: 'dana@example.com' } }] } = {}) {
  const policy = {
    name: 'household',
    decision: 'allow',
    // Fields Dibbler does not own — they must survive the PUT untouched.
    session_duration: '24h',
    require: [{ email_domain: { domain: 'example.com' } }],
    exclude: [],
    include,
  };
  if (reusable !== undefined) policy.reusable = reusable;
  return policy;
}

const fake = createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body });
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, errors: [{ message: 'bad token' }] }));
      return;
    }
    const atReusableEndpoint = req.url === reusablePolicyPath;
    if (req.method === 'GET') {
      if (atReusableEndpoint && !reusablePolicyExists) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, errors: [{ message: 'policy not found' }] }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, result: policyBody }));
      return;
    }
    if (req.method === 'PUT') {
      policyBody = body;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, result: policyBody }));
      return;
    }
    res.writeHead(405).end();
  });
});
await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${fake.address().port}/client/v4`;

// The real module hardcodes api.cloudflare.com; point it at the fake by rewriting global fetch's
// URL, which keeps the module's own URL building under test.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => realFetch(String(url).replace('https://api.cloudflare.com/client/v4', base), init);

// 1. A policy Cloudflare marks reusable is READ from the app-scoped URL (that resolves both kinds)
//    but WRITTEN at the account-level endpoint.
reset(householdPolicy({ reusable: true }), true);
const reusableClient = createCloudflareAccessClient({ accountId, appId, policyId, token });
const reusableSnapshot = await reusableClient.readPolicy();
assert(requests[0].url === appPolicyPath, 'readPolicy still uses the app-scoped path, which resolves reusable policies too');
assert(reusableSnapshot.raw.session_duration === '24h', 'readPolicy keeps the untouched policy body for write-back');

const reusablePlan = planAccessSync(['dana@example.com', 'alex@example.com'], reusableSnapshot);
const reused = await reusableClient.writeEmails(reusablePlan.emails, reusableSnapshot);
const reusablePut = requests[1];
assert(
  reusablePut.method === 'PUT' && reusablePut.url === reusablePolicyPath,
  'a reusable policy is written at the account-level /access/policies endpoint',
);
assert(
  JSON.stringify(reusablePut.body.include) === JSON.stringify([
    { email: { email: 'alex@example.com' } },
    { email: { email: 'dana@example.com' } },
  ]),
  'the PUT replaces include with exactly the desired address set, never a delta',
);
assert(reusablePut.body.session_duration === '24h', 'the PUT preserves a writable field Dibbler does not own');
assert(
  JSON.stringify(reusablePut.body.require) === JSON.stringify([{ email_domain: { domain: 'example.com' } }]),
  'require rules are carried through untouched',
);
assert(
  !('id' in reusablePut.body) && !('reusable' in reusablePut.body) && !('app_count' in reusablePut.body),
  'read-only fields returned by Cloudflare are not echoed back in the PUT body',
);
assert(!JSON.stringify(reusablePut.body).includes(token), 'the token never appears in the request body');
assert(
  reused.rules.filter((rule) => rule.kind === 'email').length === 2,
  'writeEmails returns the policy as Cloudflare now holds it',
);
const afterWrite = planAccessSync(['dana@example.com', 'alex@example.com'], reused);
assert(afterWrite.add.length === 0 && afterWrite.remove.length === 0, 'a push leaves nothing to do on the next diff');

// 2. A legacy policy stays on the app-scoped URL.
reset(householdPolicy({ reusable: false }), false);
const legacyClient = createCloudflareAccessClient({ accountId, appId, policyId, token });
const legacySnapshot = await legacyClient.readPolicy();
const legacyPlan = planAccessSync(['dana@example.com', 'alex@example.com'], legacySnapshot);
await legacyClient.writeEmails(legacyPlan.emails, legacySnapshot);
assert(
  requests[1].method === 'PUT' && requests[1].url === appPolicyPath,
  'a legacy policy is still written at the app-scoped endpoint',
);

// 3. When Cloudflare does not return a `reusable` flag, one GET decides it: 200 means reusable.
reset(householdPolicy(), true);
const unflaggedReusable = createCloudflareAccessClient({ accountId, appId, policyId, token });
const unflaggedSnapshot = await unflaggedReusable.readPolicy();
const unflaggedPlan = planAccessSync(['dana@example.com', 'alex@example.com'], unflaggedSnapshot);
await unflaggedReusable.writeEmails(unflaggedPlan.emails, unflaggedSnapshot);
assert(
  requests[1].method === 'GET' && requests[1].url === reusablePolicyPath,
  'an unmarked policy is probed at the reusable endpoint before choosing a write target',
);
assert(
  requests[2].method === 'PUT' && requests[2].url === reusablePolicyPath,
  'the probe\'s 200 sends the write to the reusable endpoint',
);
// The answer is cached on the client: a second write must not probe again.
await unflaggedReusable.writeEmails(unflaggedPlan.emails, unflaggedSnapshot);
assert(
  requests[3].method === 'PUT' && requests[3].url === reusablePolicyPath,
  'the reusable decision is cached for the client, not re-probed on every write',
);

// 4. The same probe answering 404 means legacy, so the write stays app-scoped.
reset(householdPolicy(), false);
const unflaggedLegacy = createCloudflareAccessClient({ accountId, appId, policyId, token });
const unflaggedLegacySnapshot = await unflaggedLegacy.readPolicy();
const unflaggedLegacyPlan = planAccessSync(['dana@example.com', 'alex@example.com'], unflaggedLegacySnapshot);
await unflaggedLegacy.writeEmails(unflaggedLegacyPlan.emails, unflaggedLegacySnapshot);
assert(
  requests[1].method === 'GET' && requests[1].url === reusablePolicyPath,
  'the probe runs for an unmarked policy',
);
assert(
  requests[2].method === 'PUT' && requests[2].url === appPolicyPath,
  'the probe\'s 404 falls back to the app-scoped endpoint',
);

// A failed update throws rather than reporting a sync that did not happen.
const badClient = createCloudflareAccessClient({ accountId, appId, policyId, token: 'wrong-token' });
let threw = false;
try {
  await badClient.writeEmails(['x@example.com'], reusableSnapshot);
} catch {
  threw = true;
}
assert(threw, 'a rejected policy update throws instead of returning a stale snapshot');

// A Cloudflare error body is surfaced by message, never by echoing the request.
let authError = '';
try {
  await badClient.readPolicy();
} catch (err) {
  authError = err instanceof Error ? err.message : String(err);
}
assert(authError.includes('bad token'), 'a Cloudflare error is surfaced by its own message');
assert(!authError.includes('wrong-token'), 'the failure message never contains the API token');

globalThis.fetch = realFetch;
fake.close();

console.log('\ncloudflare access verification passed');
