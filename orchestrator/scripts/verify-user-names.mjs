// Proves the display-name cap is one rule, not two.
//
// `users.name` is written from two places: a member's own Settings form (server/meRoutes.ts, behind
// POST /v1/me) and the admin Users panel (server/admin/usersParsing.ts, behind POST
// /v1/admin/users and POST /v1/admin/users/:id). The cap used to live only in the member path, so
// an admin could create or rename someone to a 200-character name that member could then never
// re-save from their own form — the panel and the form disagreeing about the same column.
//
// Both now read io/users.ts's MAX_MEMBER_NAME_LENGTH. What is asserted here is the boundary itself
// on both admin parsers (exactly-at-the-cap accepted, one over rejected) plus the empties, because
// an off-by-one is the only way this can silently come back.
//
// Run: node orchestrator/scripts/verify-user-names.mjs   (after `npm run build`)

import { MAX_MEMBER_NAME_LENGTH } from '../dist/io/users.js';
import { parseCreateBody, parseUpdateBody } from '../dist/server/admin/usersParsing.js';

let failures = 0;
let checks = 0;

function assert(condition, message) {
  checks += 1;
  if (condition) {
    console.log(`ok: ${message}`);
  } else {
    failures += 1;
    console.error(`not ok: ${message}`);
  }
}

const atCap = 'n'.repeat(MAX_MEMBER_NAME_LENGTH);
const overCap = 'n'.repeat(MAX_MEMBER_NAME_LENGTH + 1);

assert(MAX_MEMBER_NAME_LENGTH === 120, `the shared cap is still 120 (got ${MAX_MEMBER_NAME_LENGTH})`);

console.log('\n# create');
assert(parseCreateBody({ name: atCap, email: 'member@example.com' })?.name === atCap, `a ${MAX_MEMBER_NAME_LENGTH}-character name is accepted by create`);
assert(parseCreateBody({ name: overCap, email: 'member@example.com' }) === undefined, `a ${MAX_MEMBER_NAME_LENGTH + 1}-character name is rejected by create`);
assert(parseCreateBody({ name: `  ${atCap}  `, email: 'member@example.com' })?.name === atCap, 'the cap is measured after trimming, as the stored value is');
assert(parseCreateBody({ name: '   ', email: 'member@example.com' }) === undefined, 'a whitespace-only name is still rejected by create');
assert(parseCreateBody({ name: '', email: 'member@example.com' }) === undefined, 'an empty name is still rejected by create');
assert(parseCreateBody({ email: 'member@example.com' }) === undefined, 'a missing name is still rejected by create');
assert(parseCreateBody({ name: 42, email: 'member@example.com' }) === undefined, 'a non-string name is still rejected by create');

console.log('\n# update');
assert(parseUpdateBody({ name: atCap })?.name === atCap, `a ${MAX_MEMBER_NAME_LENGTH}-character name is accepted by update`);
assert(parseUpdateBody({ name: overCap }) === undefined, `a ${MAX_MEMBER_NAME_LENGTH + 1}-character name is rejected by update`);
assert(parseUpdateBody({ name: '   ' }) === undefined, 'a whitespace-only name is still rejected by update');
assert(parseUpdateBody({ name: '' }) === undefined, 'an empty name is still rejected by update');
assert(parseUpdateBody({ name: 42 }) === undefined, 'a non-string name is still rejected by update');
assert(parseUpdateBody({ isAdmin: true }) !== undefined, 'a patch that does not touch the name is unaffected');

if (failures > 0) {
  console.error(`\nuser name verification FAILED (${failures} of ${checks})`);
  process.exit(1);
}
console.log(`\nuser name verification passed (${checks} assertions)`);
