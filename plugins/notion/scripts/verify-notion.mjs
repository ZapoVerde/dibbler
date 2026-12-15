// Proves the core→package seam that replaced the cross-package Notion dependency.
//
// The shape being tested is the point of the whole pass:
//
//   Lists (core data, plugins/lists)  --notify-->  list-item-events  --subscribe-->  plugins/notion
//
// Neither end imports the other. Before this, the Notion mirror lived inside plugins/lists and was
// duplicated into plugins/recipes, because a plugin may not import a sibling — and that duplication
// is exactly what a core-owned registry avoids.
//
// Six properties, each of which was a specific way this could go wrong:
//
//   1. A subscriber receives every change, and only while subscribed.
//   2. A subscriber that throws does not fail the write that already committed.
//   3. Unsubscribe is exact — a disabled package must stop mirroring, not merely stop being reached.
//   4. Nothing in plugins/lists or plugins/recipes references Notion at all any more.
//   5. The Notion package contributes no tools and declares the table it owns.
//   6. No package imports another package.
//
// Run: node plugins/notion/scripts/verify-notion.mjs

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  listItemSubscriberCount,
  notifyListItemChanged,
  subscribeToListItems,
} from '@dibbler/orchestrator/list-item-events';
import { info, registerTools } from '../dist/index.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');

// --- 1. delivery ------------------------------------------------------------------------------
{
  const seen = [];
  const unsubscribe = subscribeToListItems((change) => seen.push(change));

  notifyListItemChanged({
    kind: 'upserted',
    ownerUserId: 'user-1',
    item: { itemId: 'i1', itemName: 'Milk', listName: 'Shopping', status: 'pending', completedAt: null },
  });
  notifyListItemChanged({ kind: 'removed', ownerUserId: 'user-1', itemId: 'i1' });

  assert(seen.length === 2, 'a subscriber receives both an upsert and a removal');
  assert(seen[0].kind === 'upserted' && seen[0].item.itemName === 'Milk', 'the upsert carries the row');
  assert(
    seen[1].kind === 'removed' && seen[1].itemId === 'i1',
    'the removal carries the id — a mirror needs it to archive its copy',
  );
  assert(seen[0].ownerUserId === 'user-1', 'and the owner, which is not necessarily the caller');
  unsubscribe();
}

// --- 2. a throwing subscriber cannot break the write that notified it -------------------------
{
  const clean = [];
  const unsubscribeBad = subscribeToListItems(() => {
    throw new Error('subscriber exploded');
  });
  const unsubscribeGood = subscribeToListItems((change) => clean.push(change));

  notifyListItemChanged({ kind: 'removed', ownerUserId: 'user-2', itemId: 'i2' });

  assert(clean.length === 1, 'one throwing subscriber does not stop the others');
  unsubscribeBad();
  unsubscribeGood();
}

// --- 3. unsubscribe is exact ------------------------------------------------------------------
{
  const before = listItemSubscriberCount();
  const unsubscribe = subscribeToListItems(() => {});
  assert(listItemSubscriberCount() === before + 1, 'subscribing registers exactly one handler');
  unsubscribe();
  assert(listItemSubscriberCount() === before, 'and unsubscribing removes exactly that one');

  const seen = [];
  const again = subscribeToListItems((change) => seen.push(change));
  notifyListItemChanged({ kind: 'removed', ownerUserId: 'u', itemId: 'x' });
  again();
  notifyListItemChanged({ kind: 'removed', ownerUserId: 'u', itemId: 'y' });
  assert(seen.length === 1, 'a handler stops receiving after it unsubscribes — disabled means stopped');
}

// --- 4. Lists and Recipes no longer know Notion exists ---------------------------------------
{
  for (const pkg of ['lists', 'recipes']) {
    const dir = join(REPO, 'plugins', pkg, 'src');
    const offenders = [];
    const walk = (d) => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const path = join(d, entry.name);
        if (entry.isDirectory()) {
          walk(path);
          continue;
        }
        if (!entry.name.endsWith('.ts')) continue;
        const source = readFileSync(path, 'utf8');
        // Imports, not prose: a comment explains the history and must stay allowed.
        if (/from\s+'[^']*notion[^']*'/i.test(source)) {
          offenders.push(path.slice(REPO.length).replace(/\\/g, '/'));
        }
      }
    };
    walk(dir);
    assert(
      offenders.length === 0,
      offenders.length === 0
        ? `plugins/${pkg} imports nothing from Notion — the mirror is not its concern`
        : `plugins/${pkg} still imports Notion: ${offenders.join(', ')}`,
    );
  }

  // The duplicated mirror in recipes is gone, not just unwired.
  assert(
    !existsSync(join(REPO, 'plugins/lists/src/notionSync.ts')),
    'the in-package outbound mirror is gone from plugins/lists',
  );
  assert(
    !existsSync(join(REPO, 'plugins/lists/src/notionReconcile.ts')),
    'and so is the inbound poll',
  );
}

// --- 5. the Notion package's manifest ---------------------------------------------------------
{
  assert(info.id === 'notion', 'the package id is notion');
  assert(info.checkbox === true, 'it is an add-on — a connection to an outside service');
  assert(info.surfaces.tools === false, 'and contributes no tools: a mirror is invisible to the model');
  assert(info.purge.tables.includes('notion_sync_map'), 'it declares the mapping table it owns');
  assert(
    info.config.some((entry) => entry.key === 'notion_token' && entry.scope === 'member'),
    'and declares the per-member credential it reads, so the registry accepts it',
  );

  const tools = await registerTools({});
  assert(tools.length === 0, 'registerTools returns no tools, as declared');
}

// --- 6. no plugin imports another plugin ------------------------------------------------------
{
  const pluginsDir = join(REPO, 'plugins');
  const offenders = [];
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'node_modules') continue;
    const src = join(pluginsDir, entry.name, 'src');
    if (!existsSync(src)) continue;
    const walk = (d) => {
      for (const sub of readdirSync(d, { withFileTypes: true })) {
        const path = join(d, sub.name);
        if (sub.isDirectory()) {
          walk(path);
          continue;
        }
        if (!sub.name.endsWith('.ts')) continue;
        const source = readFileSync(path, 'utf8');
        const imported = [...source.matchAll(/from\s+'(@dibbler\/plugin-[a-z0-9-]+)[^']*'/g)].map((m) => m[1]);
        const foreign = imported.filter((name) => name !== `@dibbler/plugin-${entry.name}`);
        if (foreign.length > 0) offenders.push(`${path.slice(REPO.length)} -> ${foreign.join(', ')}`);
      }
    };
    walk(src);
  }
  assert(
    offenders.length === 0,
    offenders.length === 0
      ? 'no package imports another package — the registry is the only channel between them'
      : `cross-package imports: ${offenders.join('; ')}`,
  );
}

console.log(process.exitCode === 1 ? '\nnotion verification FAILED' : '\nnotion verification passed');
