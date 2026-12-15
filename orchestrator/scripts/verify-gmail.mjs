// Proves the one thing the email attachment tool cannot work without: the attachment id surviving
// the MIME-tree walk. The Gmail REST call itself is a thin fetch through transport.ts; what this
// pins is that `extractBody` still reports a downloadable part as downloadable, and an inline part
// (bytes in `body.data`, no `attachmentId`) as inline — the distinction the tool branches on.
//
// Run: node orchestrator/scripts/verify-gmail.mjs   (after `npm run build`)

import { extractBody } from '../dist/io/gmail/model.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const payload = {
  mimeType: 'multipart/mixed',
  headers: [{ name: 'Subject', value: 'Your policy' }],
  parts: [
    {
      mimeType: 'text/plain',
      body: { data: Buffer.from('Your policy is attached.').toString('base64url') },
    },
    {
      mimeType: 'application/pdf',
      filename: 'policy.pdf',
      body: { attachmentId: 'att-123', size: 4096 },
    },
    {
      // A signature logo: it has a filename, but the bytes are inline in the message payload.
      mimeType: 'image/png',
      filename: 'logo.png',
      body: { data: Buffer.from('not really a png').toString('base64url'), size: 16 },
    },
  ],
};

const { body, attachments } = extractBody(payload);

assert(body === 'Your policy is attached.', 'the text body is still extracted');
assert(attachments.length === 2, `both filename-bearing parts are listed (got ${attachments.length})`);

const policy = attachments.find((a) => a.filename === 'policy.pdf');
assert(policy?.attachmentId === 'att-123', 'a downloadable attachment carries its attachment id');
assert(policy?.mimeType === 'application/pdf', 'and its MIME type');
assert(policy?.size === 4096, 'and its declared size');

const logo = attachments.find((a) => a.filename === 'logo.png');
assert(logo !== undefined, 'the inline part is still listed');
assert(logo.attachmentId === undefined, 'an inline part has no attachment id, which is how the tool refuses it');

console.log('\ngmail model verification passed');
