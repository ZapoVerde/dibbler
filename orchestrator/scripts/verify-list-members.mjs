// Proves the household member picker's read boundary: it selects only user_id and name (never
// email, is_admin or private_sections), excludes the synthetic system user, and returns the
// caller-visible shape the frontend and the model both consume.
//
// Run: npm run verify --workspace=@dibbler/orchestrator

import assert from 'node:assert/strict';
import { listMembersTool } from '../dist/tools/listMembersTool.js';

const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000';

const calls = [];
const ctx = {
  userId: '11111111-1111-1111-1111-111111111111',
  db: {
    async query(sql, params = []) {
      calls.push({ sql, params });
      // DbSession.query resolves the row array directly, not a pg Result.
      return [
        { user_id: '22222222-2222-2222-2222-222222222222', name: 'Bob' },
        { user_id: '11111111-1111-1111-1111-111111111111', name: 'Alice' },
      ];
    },
  },
};

const result = await listMembersTool.handler({}, ctx);

assert.deepEqual(result, [
  { userId: '22222222-2222-2222-2222-222222222222', name: 'Bob' },
  { userId: '11111111-1111-1111-1111-111111111111', name: 'Alice' },
]);
assert.equal(calls.length, 1, 'the picker issues exactly one query');
assert.match(calls[0].sql, /select\s+user_id,\s+name\s+from\s+users/i);
assert.doesNotMatch(calls[0].sql, /email|is_admin|private_sections/i, 'the picker never projects a secret or a permission flag');
assert.match(calls[0].sql, /user_id\s+<>\s+\$1/i, 'the synthetic system user is excluded in SQL, not post-filtered');
assert.deepEqual(calls[0].params, [SYSTEM_USER_ID]);
assert.equal(listMembersTool.definition.parameters.additionalProperties, false);

console.log('list_members verification passed');
