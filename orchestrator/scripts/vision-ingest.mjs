// Batch ingest, for backfilling a folder of photos. The Vision tab does single/multi upload; this
// is the scriptable path for "here are 200 images from the last year".
//
// Usage:
//   DIBBLER_VISION_OWNER_USER_ID=<uuid> DIBBLER_DATABASE_URL=postgres://... \
//     node scripts/vision-ingest.mjs [--dry-run] image.jpg [...]
//
// Reads the same settings the page does? No — deliberately not. This runs outside the orchestrator
// (no settings store boot), so the prompt defaults to the built-in one and the model comes from
// DIBBLER_VISION_MODEL. Anything it writes is indistinguishable in the feed from a page-ingested
// row, apart from model_id saying which model actually read it.

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import pg from 'pg';
import { createLlmProviderForProfile } from '../dist/io/llm/index.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createImageStore } from '../dist/io/vision/imageStore.js';
import { ingestImage } from '../dist/io/vision/ingestImage.js';
import { createVisionReader } from '../dist/io/vision/visionProvider.js';
import { readImage } from '../dist/io/vision/readImage.js';
import { reconcile } from '../dist/io/vision/reconcile.js';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const paths = argv.filter((a) => !a.startsWith('--'));
if (paths.length === 0) {
  console.error('usage: node scripts/vision-ingest.mjs [--dry-run] <image> [image ...]');
  process.exit(1);
}

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

const profilesRaw = process.env.DIBBLER_LLM_PROFILES;
const profileName = process.env.DIBBLER_VISION_PROFILE ?? process.env.DIBBLER_LLM_ACTIVE_PROFILE;
if (!profilesRaw) {
  console.error('set DIBBLER_LLM_PROFILES');
  process.exit(1);
}
if (!profileName) {
  console.error('set DIBBLER_VISION_PROFILE (or DIBBLER_LLM_ACTIVE_PROFILE)');
  process.exit(1);
}
const profiles = JSON.parse(profilesRaw);
const profile = profiles[profileName];
if (!profile) {
  console.error(`profile "${profileName}" is not in DIBBLER_LLM_PROFILES (have: ${Object.keys(profiles).join(', ')})`);
  process.exit(1);
}
const model = process.env.DIBBLER_VISION_MODEL ?? profile.model;
const llm = createLlmProviderForProfile({ ...profile, model, supportsVision: true });

const ownerUserId = process.env.DIBBLER_VISION_OWNER_USER_ID;
const timeZone = process.env.DIBBLER_VISION_TIMEZONE;
const imageDir = process.env.DIBBLER_VISION_IMAGE_DIR ?? '/app/content/vision';
if (!dryRun) {
  if (!ownerUserId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ownerUserId)) {
    console.error('set DIBBLER_VISION_OWNER_USER_ID to a user UUID');
    process.exit(1);
  }
  if (!process.env.DIBBLER_DATABASE_URL) {
    console.error('set DIBBLER_DATABASE_URL (or pass --dry-run)');
    process.exit(1);
  }
  if (!timeZone) {
    console.error('set DIBBLER_VISION_TIMEZONE (the workspace_timezone setting, e.g. Australia/Perth)');
    process.exit(1);
  }
}

const store = createImageStore(imageDir);
const pool = dryRun ? null : new pg.Pool({ connectionString: process.env.DIBBLER_DATABASE_URL });
const client = pool ? createPostgresClient(pool) : null;

let failures = 0;
for (const path of paths) {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  const mimeType = MIME[ext];
  if (!mimeType) {
    console.error(`skip ${basename(path)}: unsupported type .${ext}`);
    failures += 1;
    continue;
  }
  const base64 = readFileSync(path).toString('base64');

  if (dryRun) {
    const { reading } = await readImage(llm, { mimeType, base64 });
    const lines = reading.receipt?.line_items ?? [];
    const balance = reconcile(lines, reading.receipt?.printed_total ?? null);
    console.log(
      `${basename(path)}  ${reading.image_type}  lines=${lines.length}  ` +
        `printed=${reading.receipt?.printed_total ?? '—'}  computed=${balance.computedSum.toFixed(2)}  ${balance.status}`,
    );
    continue;
  }

  try {
    const result = await client.withUserScope(ownerUserId, (session) =>
      ingestImage(
        {
          reader: createVisionReader({ primary: { id: profileName, llm } }),
          session,
          userId: ownerUserId,
          timeZone,
          storeImage: (sha, mime, payload) => store.save(sha, mime, payload),
        },
        { image: { mimeType, base64 }, sourceRef: basename(path) },
      ),
    );
    console.log(
      `${basename(path)}  ${result.reading?.image_type ?? '—'}  lines=${result.lineCount}  ` +
        `${result.status}${result.deduped ? ' (deduped)' : ''}` +
        `${result.difference === null ? '' : `  diff=${result.difference.toFixed(2)}`}`,
    );
    if (result.status === 'flagged') failures += 1;
  } catch (err) {
    // The transaction rolled back; nothing was written for this image.
    console.error(`${basename(path)}  FAILED: ${err instanceof Error ? err.message : String(err)}`);
    failures += 1;
  }
}

if (pool) await pool.end();
process.exit(failures > 0 ? 2 : 0);
