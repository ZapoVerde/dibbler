// Proves all four tools end to end through info/registerTools (the real loader contract), using
// a small stateful fake Postgres pool that actually simulates lists/list_items across a sequence
// of calls — same style as document-ingestion/shopping-analytics's verify scripts, but these
// tools genuinely depend on prior state (find-or-create, tie-break on completion), so the fake
// pool needs to behave like a real (tiny) database, not just record calls.

import { createPostgresClient } from '@dibbler/orchestrator/postgres';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';
import { subscribeToListItems } from '@dibbler/orchestrator/list-item-events';
import { info, registerTools } from '../dist/index.js';
import { formatShoppingLine } from '../dist/shoppingFormat.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- a product name that is already plural keeps that wording instead of getting "ses" ---
assert(formatShoppingLine(12, 'each', 'eggs', false) === '12 Eggs', 'an already-plural name is not pluralized twice');
assert(formatShoppingLine(2, 'each', 'red onions', false) === '2 Red onions', 'already-plural multiword names keep their wording');
assert(formatShoppingLine(2, 'each', 'tomatoes', false) === '2 Tomatoes', 'plural -oes names do not become -oeses');
assert(formatShoppingLine(2, 'each', 'tomato', false) === '2 Tomatoes', 'a singular name still pluralizes');
assert(formatShoppingLine(2, 'each', 'glass', false) === '2 Glasses', 'a singular name ending in s still takes -es');

// Waiting one macrotask. The notification Lists fires is synchronous, but a subscriber may start
// async work (plugins/notion's mirror does), so a flush between steps keeps that work from landing
// during a later assertion. setImmediate defers past every pending microtask (BEGIN/query/COMMIT/
// release, all plain promises with no real timers in the fake pool).
function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createFakePool() {
  const lists = [];
  const items = [];
  const products = [];
  const productAliases = [];
  // Names only, matching the real `users` projection the tools join for attribution/owner labels.
  const users = [
    { user_id: '11111111-1111-1111-1111-111111111111', name: 'Alice' },
    { user_id: '22222222-2222-2222-2222-222222222222', name: 'Sam' },
    { user_id: '33333333-3333-3333-3333-333333333333', name: 'Riley' },
    { user_id: '44444444-4444-4444-4444-444444444444', name: 'Jordan' },
    { user_id: '55555555-5555-5555-5555-555555555555', name: 'Casey' },
    { user_id: '66666666-6666-6666-6666-666666666666', name: 'Morgan' },
    { user_id: '88888888-8888-8888-8888-888888888888', name: 'Taylor' },
    { user_id: '99999999-9999-9999-9999-999999999999', name: 'Alex' },
    { user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', name: 'Charlie' },
  ];
  let listCounter = 0;
  let itemCounter = 0;
  let productCounter = 0;
  let clock = 0;

  const nameOf = (userId) => users.find((u) => u.user_id === userId)?.name ?? null;
  const listOf = (listId) => lists.find((l) => l.list_id === listId);
  const visibleTo = (userId, list) => Boolean(list && (list.user_id === userId || list.shared_with.includes(userId)));
  const itemVisibleTo = (userId, item) => visibleTo(userId, listOf(item.list_id));
  const stamp = () => {
    clock += 1;
    return `2026-07-23T00:00:${String(clock).padStart(2, '0')}Z`;
  };

  return {
    lists,
    items,
    products,
    productAliases,
    users,
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            return { rows: [] };
          }

          if (sql.includes('select section_order from lists where list_id')) {
            const [listId] = params;
            const list = listOf(listId);
            return { rows: list ? [{ section_order: list.section_order }] : [] };
          }
          if (sql.includes('update lists set section_order')) {
            const [listId, sectionOrder, userId] = params;
            const list = listOf(listId);
            if (!list || list.user_id !== userId) return { rows: [] };
            list.section_order = sectionOrder;
            return { rows: [] };
          }
          if (sql.startsWith('update lists set') && (sql.includes('show_priority') || sql.includes('show_due_dates'))) {
            const [listId, userId, ...values] = params;
            const list = listOf(listId);
            if (!list || list.user_id !== userId) return { rows: [] };
            let idx = 0;
            if (sql.includes('show_priority = $')) list.show_priority = values[idx++];
            if (sql.includes('show_due_dates = $')) list.show_due_dates = values[idx++];
            return { rows: list ? [{ show_priority: list.show_priority, show_due_dates: list.show_due_dates }] : [] };
          }
          if (sql.includes('as shared_with_names')) {
            const [userId] = params;
            const rows = lists
              .filter((l) => visibleTo(userId, l))
              .slice()
              .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.user_id.localeCompare(b.user_id))
              .map((l) => ({
                list_id: l.list_id,
                name: l.name,
                tags: l.tags,
                show_priority: l.show_priority,
                show_due_dates: l.show_due_dates,
                owner_id: l.user_id,
                owner_name: nameOf(l.user_id),
                shared_with: [...l.shared_with],
                shared_with_names: l.shared_with
                  .map(nameOf)
                  .filter(Boolean)
                  .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())),
              }));
            return { rows };
          }
          if (sql.includes('select list_id, name, user_id, shared_with')) {
            let match;
            if (sql.includes('where user_id = $1 and list_id = $2')) {
              const [userId, listId] = params;
              match = lists.find((l) => l.user_id === userId && l.list_id === listId);
            } else if (sql.includes('where user_id = $1 and lower(name) = lower($2)')) {
              const [userId, name] = params;
              match = lists.find((l) => l.user_id === userId && l.name.toLowerCase() === name.toLowerCase());
            } else if (sql.includes('where list_id = $2')) {
              const [userId, listId] = params;
              match = lists.find((l) => l.list_id === listId && visibleTo(userId, l));
            } else if (sql.includes('where lower(name) = lower($2)')) {
              const [userId, name] = params;
              const matches = lists
                .filter((l) => l.name.toLowerCase() === name.toLowerCase() && visibleTo(userId, l))
                .sort((a, b) => Number(b.user_id === userId) - Number(a.user_id === userId) || a.created_at.localeCompare(b.created_at));
              match = matches[0];
              assert(scopedUserId === userId, 'the list lookup is scoped to the requesting user');
            }
            return {
              rows: match
                ? [{ list_id: match.list_id, name: match.name, user_id: match.user_id, shared_with: [...match.shared_with] }]
                : [],
            };
          }
          if (sql.includes('select list_id, name from lists where user_id = $1 and is_shopping')) {
            const [userId] = params;
            const match = lists.find((l) => l.user_id === userId && l.is_shopping);
            return { rows: match ? [{ list_id: match.list_id, name: match.name }] : [] };
          }
          if (sql.includes("lower(name) in ('shopping list', 'grocery list')")) {
            const [userId] = params;
            const match = lists
              .filter((l) => l.user_id === userId && ['shopping list', 'grocery list'].includes(l.name.toLowerCase()))
              .sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
            return { rows: match ? [{ list_id: match.list_id, name: match.name }] : [] };
          }
          if (sql.includes('insert into lists')) {
            const [userId, name] = params;
            // Real list ids are uuids; the sharing tool validates them, so the fake must too.
            const list_id = `00000000-0000-4000-8000-${String(++listCounter).padStart(12, '0')}`;
            const isShopping = sql.includes('is_shopping');
            const retention = isShopping ? params[2] ?? 3 : null;
            const created_at = stamp();
            lists.push({
              list_id,
              user_id: userId,
              name,
              tags: params[2] && !isShopping ? params[2] : [],
              section_order: [],
              show_priority: false,
              show_due_dates: false,
              is_shopping: isShopping,
              done_retention_days: retention,
              shared_with: [],
              created_at,
            });
            return { rows: [{ list_id, name }] };
          }
          if (sql.includes('update lists set is_shopping = true')) {
            const [retention, listId] = params;
            const list = listOf(listId);
            if (list) {
              list.is_shopping = true;
              list.done_retention_days = retention;
            }
            return { rows: [] };
          }
          if (sql.includes('select list_id, name from lists where list_id = $1 and user_id = $2')) {
            const [listId, userId] = params;
            const match = lists.find((l) => l.list_id === listId && l.user_id === userId);
            return { rows: match ? [{ list_id: match.list_id, name: match.name }] : [] };
          }
          if (sql.includes('select list_id, name from lists where user_id = $2 and lower(name) = lower($1)')) {
            const [name, userId] = params;
            const match = lists.find((l) => l.user_id === userId && l.name.toLowerCase() === name.toLowerCase());
            return { rows: match ? [{ list_id: match.list_id, name: match.name }] : [] };
          }
          if (sql.includes('update lists set shared_with = $2::uuid[]')) {
            const [listId, memberIds, userId] = params;
            const list = listOf(listId);
            if (!list || list.user_id !== userId) return { rows: [] };
            list.shared_with = [...memberIds];
            return { rows: [{ shared_with: [...list.shared_with] }] };
          }
          if (sql.includes('select user_id, name from users') && sql.includes('user_id = any')) {
            const [requested, ownerId] = params;
            const rows = users
              .filter((u) => requested.includes(u.user_id) && u.user_id !== ownerId && u.user_id !== '00000000-0000-0000-0000-000000000000')
              .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
              .map((u) => ({ user_id: u.user_id, name: u.name }));
            return { rows };
          }
          if (sql.includes('insert into list_items')) {
            const [listId, suppliedUserId, itemName, section, priority, dueAt, productId, amount, unit, amountBase, rawLine] = params;
            const list = listOf(listId);
            if (!list) return { rows: [] };
            // Mirrors db/migrations/0102_list_sharing.sql's BEFORE INSERT trigger: the list owns
            // the row, the caller is the attribution.
            const userId = list.user_id;
            const addedBy = scopedUserId ?? suppliedUserId ?? list.user_id;
            const item_id = `item-${++itemCounter}`;
            items.push({
              item_id,
              list_id: listId,
              user_id: userId,
              item_name: itemName,
              section: section ?? null,
              status: 'pending',
              priority: priority ?? null,
              due_at: dueAt ?? null,
              product_id: productId ?? null,
              amount: amount ?? null,
              unit: unit ?? null,
              amount_base: amountBase ?? null,
              estimated: false,
              raw_line: rawLine ?? null,
              archived_at: null,
              created_at: stamp(),
              completed_at: null,
              added_by: addedBy,
              completed_by: null,
            });
            return { rows: [{ item_id }] };
          }
          if (sql.includes('select item_id, amount_base, raw_line, estimated')) {
            const [listId, productId] = params;
            const match = items
              .filter((it) => it.list_id === listId && it.product_id === productId && it.status === 'pending' && !it.archived_at)
              .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
            return {
              rows: match
                ? [{ item_id: match.item_id, amount_base: match.amount_base, raw_line: match.raw_line, estimated: match.estimated, added_by: match.added_by }]
                : [],
            };
          }
          if (sql.includes('set amount_base = $2')) {
            const [itemId, mergedBase, buyingUnit, mergedName, mergedRaw] = params;
            const item = items.find((it) => it.item_id === itemId);
            if (!item) return { rows: [] };
            item.amount_base = mergedBase;
            item.amount = mergedBase;
            item.unit = buyingUnit;
            item.item_name = mergedName;
            item.raw_line = mergedRaw;
            return { rows: [{ item_id: itemId }] };
          }
          if (sql.includes('set archived_at = now()')) {
            const [userId] = params;
            for (const item of items) {
              const list = listOf(item.list_id);
              if (
                visibleTo(userId, list) &&
                item.status === 'done' &&
                !item.archived_at &&
                item.completed_at &&
                list?.done_retention_days != null
              ) {
                const ageDays = (Date.parse('2026-07-23T12:00:00Z') - Date.parse(item.completed_at)) / 86_400_000;
                if (ageDays > list.done_retention_days) item.archived_at = '2026-07-23T12:00:00Z';
              }
            }
            return { rows: [] };
          }
          if (sql.startsWith('update list_items set')) {
            const [itemId] = params;
            const item = items.find((it) => it.item_id === itemId);
            if (!item || !itemVisibleTo(scopedUserId, item)) return { rows: [] };
            let paramIdx = 1;
            if (sql.includes('item_name = $')) item.item_name = params[paramIdx++];
            if (sql.includes('priority = $')) item.priority = params[paramIdx++];
            if (sql.includes('due_at = $')) item.due_at = params[paramIdx++];
            return { rows: [{ item_id: item.item_id, item_name: item.item_name, priority: item.priority, due_at: item.due_at }] };
          }
          if (sql.includes('update list_items li')) {
            const [userId, itemId, itemName, listName] = params;
            const candidates = items
              .filter((it) => itemVisibleTo(userId, it) && it.status === 'pending' && !it.archived_at)
              .filter((it) => (itemId ? it.item_id === itemId : it.item_name.toLowerCase() === String(itemName).toLowerCase() || products.some((p) => p.product_id === it.product_id && p.name.toLowerCase() === String(itemName).toLowerCase())))
              .filter((it) => {
                if (!listName) return true;
                const list = listOf(it.list_id);
                return list && list.name.toLowerCase() === listName.toLowerCase();
              })
              .sort((a, b) => b.created_at.localeCompare(a.created_at));
            const target = candidates[0];
            if (!target) return { rows: [] };
            target.status = 'done';
            target.completed_at = stamp();
            target.completed_by = scopedUserId;
            const list = listOf(target.list_id);
            return {
              rows: [
                {
                  item_id: target.item_id,
                  list_id: target.list_id,
                  list_name: list.name,
                  item_name: target.item_name,
                  completed_at: target.completed_at,
                  added_by: target.added_by,
                },
              ],
            };
          }
          if (sql.includes('from products p')) {
            const [userId, key] = params;
            const found = products.find(
              (p) =>
                p.user_id === userId &&
                (p.name.toLowerCase() === key || productAliases.some((a) => a.product_id === p.product_id && a.alias === key)),
            );
            return {
              rows: found ? [{ product_id: found.product_id, name: found.name, buying_unit: found.buying_unit, unit_factors: found.unit_factors, pantry: found.pantry }] : [],
            };
          }
          if (sql.includes('insert into products')) {
            const [userId, name, buyingUnit, factors, pantry] = params;
            const existing = products.find((p) => p.user_id === userId && p.name.toLowerCase() === name.toLowerCase());
            if (existing) return { rows: [] };
            const product_id = `product-${++productCounter}`;
            products.push({
              product_id,
              user_id: userId,
              name,
              buying_unit: buyingUnit,
              unit_factors: factors ? JSON.parse(factors) : {},
              pantry: pantry ?? false,
            });
            return { rows: [{ product_id, name, buying_unit: buyingUnit, unit_factors: factors ? JSON.parse(factors) : {}, pantry: pantry ?? false }] };
          }
          if (sql.includes('from products where user_id = $1 and lower(name) = $2')) {
            const [userId, key] = params;
            const found = products.find((p) => p.user_id === userId && p.name.toLowerCase() === key);
            return { rows: found ? [{ product_id: found.product_id, name: found.name, buying_unit: found.buying_unit, unit_factors: found.unit_factors, pantry: found.pantry }] : [] };
          }
          if (sql.includes('insert into product_aliases')) {
            const [productId, userId, alias] = params;
            if (!productAliases.some((a) => a.user_id === userId && a.alias === alias)) {
              productAliases.push({ product_id: productId, user_id: userId, alias });
            }
            return { rows: [] };
          }
          if (sql.includes('update products set buying_unit')) {
            const [buyingUnit, productId] = params;
            const product = products.find((p) => p.product_id === productId);
            if (product) product.buying_unit = buyingUnit;
            return { rows: [] };
          }
          if (sql.includes('select li.item_id\n') && sql.includes('limit 1')) {
            const [userId, itemName, listName] = params;
            const candidates = items
              .filter((it) => itemVisibleTo(userId, it))
              .filter((it) => it.item_name.toLowerCase() === itemName.toLowerCase())
              .filter((it) => {
                if (!listName) return true;
                const list = listOf(it.list_id);
                return list && list.name.toLowerCase() === listName.toLowerCase();
              })
              .sort((a, b) => b.created_at.localeCompare(a.created_at));
            const target = candidates[0];
            return { rows: target ? [{ item_id: target.item_id }] : [] };
          }
          if (sql.includes('select li.item_id, li.list_id, l.name as list_name')) {
            const [userId, listId, listName, includeDone, onlyShopping] = params;
            const rows = items
              .filter((it) => itemVisibleTo(userId, it) && !it.archived_at)
              .filter((it) => includeDone || it.status === 'pending')
              .filter((it) => !listId || it.list_id === listId)
              .filter((it) => {
                if (!listName) return true;
                const list = listOf(it.list_id);
                return list && list.name.toLowerCase() === String(listName).toLowerCase();
              })
              .filter((it) => {
                if (!onlyShopping) return true;
                const list = listOf(it.list_id);
                return list?.is_shopping;
              })
              .map((it) => {
                const list = listOf(it.list_id);
                return {
                  item_id: it.item_id,
                  list_id: it.list_id,
                  list_name: list.name,
                  list_owner_id: list.user_id,
                  list_owner_name: nameOf(list.user_id),
                  section_order: list.section_order,
                  section: it.section,
                  item_name: it.item_name,
                  status: it.status,
                  priority: it.priority ?? null,
                  due_at: it.due_at ?? null,
                  created_at: it.created_at,
                  completed_at: it.completed_at,
                  added_by: it.added_by ?? null,
                  added_by_name: nameOf(it.added_by),
                  completed_by: it.completed_by ?? null,
                  completed_by_name: nameOf(it.completed_by),
                  product_id: it.product_id ?? null,
                  amount: it.amount ?? null,
                  unit: it.unit ?? null,
                  amount_base: it.amount_base ?? null,
                  estimated: it.estimated ?? false,
                  raw_line: it.raw_line ?? null,
                  needed_for: it.needed_for ?? [],
                };
              });
            return { rows };
          }
          if (sql.includes('delete from list_items where item_id = $1')) {
            const [itemId] = params;
            const idx = items.findIndex((it) => it.item_id === itemId);
            if (idx === -1) return { rows: [] };
            const item = items[idx];
            const list = listOf(item.list_id);
            // The DELETE policy: the adder may remove their own row, the list owner may remove any.
            if (item.added_by !== scopedUserId && list?.user_id !== scopedUserId) return { rows: [] };
            items.splice(idx, 1);
            return { rows: [{ item_id: item.item_id, added_by: item.added_by }] };
          }
          if (sql.includes('select item_id, added_by from list_items where list_id')) {
            const [listId] = params;
            return { rows: items.filter((it) => it.list_id === listId).map((it) => ({ item_id: it.item_id, added_by: it.added_by })) };
          }
          if (sql.startsWith('delete from list_items where list_id')) {
            const [listId] = params;
            for (let i = items.length - 1; i >= 0; i--) {
              if (items[i].list_id === listId) items.splice(i, 1);
            }
            return { rows: [] };
          }
          if (sql.startsWith('delete from lists where list_id')) {
            const [listId, userId] = params;
            const idx = lists.findIndex((l) => l.list_id === listId && l.user_id === userId);
            if (idx === -1) return { rows: [] };
            const [removed] = lists.splice(idx, 1);
            return { rows: [{ list_id: removed.list_id, name: removed.name }] };
          }

          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const OWNER_USER_ID = '11111111-1111-1111-1111-111111111111';

assert(
  info.id === 'lists' && /^[a-z0-9_-]+$/.test(info.id),
  'info.id is present and matches the id format pluginLoader.ts requires',
);

// Lists' side of the mirror is the announcement, not the mirror itself. Subscribing here is what the
// Notion package does at load; recording the changes proves Lists notifies at the right moments with
// the right owner, without this suite needing a Notion client at all.
const changes = [];
const unsubscribe = subscribeToListItems((change) => changes.push(change));

const pool = createFakePool();
const db = createPostgresClient(pool);
const pluginTools = await registerTools({
  llm: null, embeddings: null, cipher: null, db,
  userCredentials: { listUsersWith: async () => [] },
  userIntegrations: {},
});
assert(pluginTools.length === 12, 'registerTools returns exactly twelve tools');

const registry = createToolRegistry(pluginTools);
for (const name of [
  'create_list',
  'add_list_item',
  'complete_list_item',
  'get_list_items',
  'update_list_item',
  'set_list_section_order',
  'delete_list_item',
  'delete_list',
  'get_lists',
  'get_shopping_list',
  'update_list_settings',
  'set_list_shares',
]) {
  assert(registry.definitions().some((d) => d.name === name), `${name} is registered`);
}

const userId = '11111111-1111-1111-1111-111111111111';
// Auto-flushes after every call. The notification itself is synchronous, but a subscriber may start
// async work (the Notion mirror does), so flushing keeps that work from landing during a later step.
const withUser = async (fn) => {
  const result = await db.withUserScope(userId, (session) => fn({ userId, db: session }));
  await flush();
  return result;
};

// --- add_list_item creates the list on first use, and announces the new item ---
const addMilk = await withUser((ctx) => registry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'milk' }, ctx));
assert(addMilk.listWasCreated === true, 'adding an item to a new list creates it');
assert(
  changes.length === 1 && changes[0].kind === 'upserted' && changes[0].item.itemName === 'milk',
  'add_list_item announces the new item to any subscriber',
);
assert(changes[0].ownerUserId === userId, 'and names the adder as the owner of any mirror');

// Clean the slate for the assertions below, which count announcements rather than absolute totals.
changes.length = 0;

// --- a second add to the same list (different case) reuses it, does not duplicate ---
const addEggs = await withUser((ctx) =>
  registry.get('add_list_item').handler({ list_name: 'grocery list', item_name: 'eggs' }, ctx),
);
assert(addEggs.listWasCreated === false, 'adding to an existing list (case-insensitive) does not recreate it');
assert(addEggs.listId === addMilk.listId, 'both items landed on the same list');
assert(pool.lists.length === 1, 'only one list row exists after two add_list_item calls');

// --- create_list is idempotent by name ---
const createDup = await withUser((ctx) => registry.get('create_list').handler({ name: 'Grocery List' }, ctx));
assert(createDup.created === false && createDup.listId === addMilk.listId, 'create_list on an existing name returns it instead of duplicating');

const createNew = await withUser((ctx) => registry.get('create_list').handler({ name: 'Books to Read', tags: ['reading'] }, ctx));
assert(createNew.created === true, 'create_list makes a genuinely new list when the name is new');
assert(pool.lists.length === 2, 'exactly two distinct lists exist now');

// --- a second "milk" merges into the pending product rather than creating a duplicate ---
const addMilk2 = await withUser((ctx) => registry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'milk' }, ctx));
assert(addMilk2.merged === true && addMilk2.itemId === addMilk.itemId, 'a second add of the same product merges into the pending row');
assert(pool.items.filter((i) => i.product_id === addMilk.productId && i.status === 'pending').length === 1, 'only one pending row exists for that product');

// --- amounts merge in the product's buying unit; metric prefixes convert deterministically ---
const coffee = await withUser((ctx) =>
  registry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'coffee', amount: 2, unit: 'gram' }, ctx),
);
assert(coffee.merged === false && coffee.itemName === '2 g Coffee', 'a quantified add renders its amount and buying unit');
const moreCoffee = await withUser((ctx) =>
  registry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'coffee', amount: 1, unit: 'kilogram' }, ctx),
);
assert(moreCoffee.merged === true, 'a second quantified add merges into the same product');
assert(
  pool.items.find((i) => i.item_id === coffee.itemId).amount_base === 1002,
  '1 kg was converted to 1000 g and added to the existing 2 g',
);
assert(moreCoffee.itemName === '1002 g Coffee', 'the merged row is re-rendered from the summed amount');

// --- complete_list_item completes by item_id (what the Shopping view sends), and announces ---
// Reset here too: the adds between the first assertion and this point each announced.
changes.length = 0;
const complete = await withUser((ctx) => registry.get('complete_list_item').handler({ item_id: addMilk.itemId }, ctx));
assert(complete.completed === true && complete.itemId === addMilk.itemId, 'completing by item_id resolves the exact row');
assert(
  changes.length === 1 && changes[0].kind === 'upserted' && changes[0].item.status === 'done',
  'completing announces one upsert carrying the done status',
);
assert(changes[0].item.completedAt !== null, 'and the completion timestamp a mirror needs');
changes.length = 0;

// --- completing something that doesn't exist fails softly, not with a thrown error ---
const missing = await withUser((ctx) => registry.get('complete_list_item').handler({ item_name: 'nonexistent thing' }, ctx));
assert(missing.completed === false, 'completing a nonexistent item returns completed: false rather than throwing');

// --- get_list_items defaults to pending-only, across all lists ---
const pending = await withUser((ctx) => registry.get('get_list_items').handler({}, ctx));
assert(pending.length === 2, 'default get_list_items returns only pending items (eggs, coffee)');
assert(pending.every((i) => i.status === 'pending'), 'no completed items appear by default');

// --- include_done surfaces the completed one too ---
const all = await withUser((ctx) => registry.get('get_list_items').handler({ include_done: true }, ctx));
assert(all.length === 3, 'include_done: true returns all non-archived items including the completed one');

// --- list_name scopes to just that list ---
const booksOnly = await withUser((ctx) => registry.get('get_list_items').handler({ list_name: 'Books to Read' }, ctx));
assert(booksOnly.length === 0, 'a list with no items returns an empty array, not an error');

// --- priority/due_at pass through add_list_item -> get_list_items, and update_list_item edits them later ---
{
  const addUrgent = await withUser((ctx) =>
    registry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'urgent thing', priority: 'P1', due_at: '2026-08-01T00:00:00Z' }, ctx),
  );
  assert(addUrgent.priority === 'P1' && addUrgent.dueAt === '2026-08-01T00:00:00Z', 'add_list_item echoes back the priority/due_at it was given');

  const items = await withUser((ctx) => registry.get('get_list_items').handler({ list_name: 'Grocery List' }, ctx));
  const urgentItem = items.find((i) => i.itemName === 'urgent thing');
  assert(urgentItem.priority === 'P1' && urgentItem.dueAt === '2026-08-01T00:00:00Z', 'get_list_items carries priority/due_at through');
  const plainItem = items.find((i) => i.itemName === 'eggs');
  assert(plainItem.priority === null && plainItem.dueAt === null, 'an item added without priority/due_at has both null');

  const updated = await withUser((ctx) => registry.get('update_list_item').handler({ item_id: urgentItem.itemId, priority: 'P3' }, ctx));
  assert(updated.found === true && updated.priority === 'P3', 'update_list_item changes priority when given');
  assert(updated.dueAt === '2026-08-01T00:00:00Z', 'update_list_item leaves due_at untouched when only priority was supplied');

  const missingUpdate = await withUser((ctx) => registry.get('update_list_item').handler({ item_id: 'no-such-item', priority: 'P1' }, ctx));
  assert(missingUpdate.found === false, 'update_list_item on a nonexistent item returns found: false rather than throwing');

  // --- update_list_item can also be addressed by current_item_name, without a prior lookup ---
  const secondUrgent = await withUser((ctx) =>
    registry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'urgent thing' }, ctx),
  );
  const updatedByName = await withUser((ctx) =>
    registry.get('update_list_item').handler({ current_item_name: 'urgent thing', list_name: 'Grocery List', priority: 'P2' }, ctx),
  );
  assert(
    updatedByName.found === true && updatedByName.itemId === secondUrgent.itemId,
    'update_list_item by current_item_name resolves to the most recently created matching item, not the older one',
  );
  assert(updatedByName.priority === 'P2', 'update_list_item by name still applies the given fields');

  const missingUpdateByName = await withUser((ctx) =>
    registry.get('update_list_item').handler({ current_item_name: 'no such item anywhere' }, ctx),
  );
  assert(missingUpdateByName.found === false, 'update_list_item with an unmatched current_item_name returns found: false rather than throwing');
}

// --- empty-string args are rejected, not silently accepted ---
try {
  await withUser((ctx) => registry.get('add_list_item').handler({ list_name: '', item_name: 'x' }, ctx));
  assert(false, 'an empty list_name is rejected');
} catch {
  assert(true, 'an empty list_name is rejected');
}

// --- delete_list_item and delete_list, and their user-scoping ---
{
  // A second subscriber, so these assertions count what THIS block caused rather than everything
  // since the file's first subscriber.
  const delAnnounced = [];
  const unsubDel = subscribeToListItems((change) => delAnnounced.push(change));
  const delPool = createFakePool();
  const delDb = createPostgresClient(delPool);
  const delTools = await registerTools({ llm: null, embeddings: null, cipher: null, userIntegrations: {}, userCredentials: { listUsersWith: async () => [] }, db: delDb });
  const delRegistry = createToolRegistry(delTools);
  const delUserId = OWNER_USER_ID;
  const withDelUser = async (fn) => {
    const result = await delDb.withUserScope(delUserId, (session) => fn({ userId: delUserId, db: session }));
    await flush();
    return result;
  };

  const milk = await withDelUser((ctx) => delRegistry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'milk' }, ctx));
  const eggs = await withDelUser((ctx) => delRegistry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'eggs' }, ctx));
  await flush();
  assert(
    delAnnounced.filter((c) => c.kind === 'upserted').length === 2,
    'both new items were announced to subscribers',
  );

  const deletedMilk = await withDelUser((ctx) => delRegistry.get('delete_list_item').handler({ item_id: milk.itemId }, ctx));
  assert(deletedMilk.deleted === true, 'delete_list_item deletes an existing item');
  assert(delPool.items.find((i) => i.item_id === milk.itemId) === undefined, 'the deleted item is gone from list_items');
  await flush();
  assert(
    delAnnounced.some((c) => c.kind === 'removed' && c.itemId === milk.itemId),
    'the deleted item is announced as removed, so a mirror knows to archive its copy',
  );

  const deletedMissing = await withDelUser((ctx) => delRegistry.get('delete_list_item').handler({ item_id: 'no-such-item' }, ctx));
  assert(deletedMissing.deleted === false, 'delete_list_item on a nonexistent id returns deleted: false rather than throwing');

  // --- delete_list_item can also be addressed by item_name, without a prior lookup ---
  const bacon = await withDelUser((ctx) => delRegistry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'bacon' }, ctx));
  const deletedByName = await withDelUser((ctx) =>
    delRegistry.get('delete_list_item').handler({ item_name: 'bacon', list_name: 'Grocery List' }, ctx),
  );
  assert(deletedByName.deleted === true, 'delete_list_item resolves item_name (+ list_name) to the matching item and deletes it');
  assert(delPool.items.find((i) => i.item_id === bacon.itemId) === undefined, 'the item deleted by name is gone from list_items');

  const deletedMissingByName = await withDelUser((ctx) =>
    delRegistry.get('delete_list_item').handler({ item_name: 'no such item anywhere' }, ctx),
  );
  assert(deletedMissingByName.deleted === false, 'delete_list_item with an unmatched item_name returns deleted: false rather than throwing');

  const otherUserId = '55555555-5555-5555-5555-555555555555';
  const deletedWrongUser = await delDb.withUserScope(otherUserId, (session) =>
    delRegistry.get('delete_list_item').handler({ item_id: eggs.itemId }, { userId: otherUserId, db: session }),
  );
  assert(deletedWrongUser.deleted === false, 'delete_list_item is user-scoped: another user cannot delete this item');
  assert(delPool.items.find((i) => i.item_id === eggs.itemId) !== undefined, 'the item survives a wrong-user delete attempt');

  const deletedUnknownList = await withDelUser((ctx) => delRegistry.get('delete_list').handler({ list_name: 'Nonexistent List' }, ctx));
  assert(
    deletedUnknownList.deleted === false && typeof deletedUnknownList.reason === 'string',
    'delete_list on an unknown name returns {deleted:false, reason} rather than throwing',
  );

  const deletedList = await withDelUser((ctx) => delRegistry.get('delete_list').handler({ list_name: 'grocery list' }, ctx));
  assert(deletedList.deleted === true && deletedList.itemsDeleted === 1, 'delete_list (case-insensitive) removes the list and reports its one remaining item');
  assert(delPool.lists.length === 0, 'the list row itself is gone');
  assert(delPool.items.length === 0, 'no items remain after delete_list');
  unsubDel();
  await flush();
  assert(
    delAnnounced.some((c) => c.kind === 'removed' && c.itemId === eggs.itemId),
    'delete_list announces a removal for each item it takes with it',
  );
}

function createFakeLlm(sectionFor) {
  const calls = [];
  return {
    calls,
    async complete(messages, _tools, options) {
      calls.push(messages[1].content);
      const itemName = messages[1].content;
      const section = sectionFor(itemName);
      if (section === undefined) throw new Error(`no fake section configured for "${itemName}"`);
      return { message: { role: 'assistant', content: '' }, toolCalls: [{ id: 'c1', name: options.forceTool, arguments: { section } }] };
    },
  };
}

// --- set_list_section_order + section-aware sorting in get_list_items ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const userId = '66666666-6666-6666-6666-666666666666';
  const llm = createFakeLlm((item) => (item.toLowerCase().includes('milk') ? 'dairy' : item.toLowerCase().includes('lettuce') ? 'veggies' : undefined));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, userCredentials: { listUsersWith: async () => [] }, db });
  const registry = createToolRegistry(tools);
  const withUser = (fn) => db.withUserScope(userId, (session) => fn({ userId, db: session }));

  const setOrder = await withUser((ctx) =>
    registry.get('set_list_section_order').handler({ list_name: 'Grocery List', sections: ['veggies', 'meats', 'dairy'] }, ctx),
  );
  assert(setOrder.sectionCount === 3, 'set_list_section_order reports the number of sections it set');
  assert(pool.lists[0].section_order.join(',') === 'veggies,meats,dairy', 'the list row carries the given section_order verbatim, in order');

  // added out of section order (dairy before veggies) — get_list_items must still return them
  // sorted by section position, not creation order
  await withUser((ctx) => registry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'milk' }, ctx));
  await withUser((ctx) => registry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'lettuce' }, ctx));

  assert(llm.calls.length === 2, 'each item added to a list with a section_order triggers exactly one classification call');
  assert(pool.items.find((i) => i.item_name === 'milk').section === 'dairy', 'milk was classified into the dairy section');
  assert(pool.items.find((i) => i.item_name === 'lettuce').section === 'veggies', 'lettuce was classified into the veggies section');

  const items = await withUser((ctx) => registry.get('get_list_items').handler({ list_name: 'Grocery List' }, ctx));
  assert(
    items.map((i) => i.itemName).join(',') === 'lettuce,milk',
    'get_list_items returns items in section_order order (veggies before dairy), not creation order',
  );

  // a list with no section_order never calls the LLM at all
  const throwingLlm = createFakeLlm(() => {
    throw new Error('llm should not be called for a list with no section_order');
  });
  const noOrderTools = await registerTools({ llm: throwingLlm, embeddings: null, cipher: null, userCredentials: { listUsersWith: async () => [] }, db });
  const noOrderRegistry = createToolRegistry(noOrderTools);
  const noOrderResult = await withUser((ctx) =>
    noOrderRegistry.get('add_list_item').handler({ list_name: 'Books to Read', item_name: 'a novel' }, ctx),
  );
  assert(noOrderResult.itemId !== undefined, 'adding to a list with no section_order still succeeds');
  assert(pool.items.find((i) => i.item_name === 'a novel').section === null, 'the item is left unsectioned when its list has no section_order');

  // a classification failure never blocks the item from being added
  const failingLlm = createFakeLlm(() => undefined); // always throws inside createFakeLlm
  const failTools = await registerTools({ llm: failingLlm, embeddings: null, cipher: null, userCredentials: { listUsersWith: async () => [] }, db });
  const failRegistry = createToolRegistry(failTools);
  const failResult = await withUser((ctx) =>
    failRegistry.get('add_list_item').handler({ list_name: 'Grocery List', item_name: 'mystery item' }, ctx),
  );
  assert(failResult.itemId !== undefined, 'add_list_item still succeeds even when section classification throws');
  assert(
    pool.items.find((i) => i.item_name === 'mystery item').section === null,
    'an item is left unsectioned (not crashed) when classification fails',
  );
}

// --- get_lists / update_list_settings: per-list display flags, off by default ---
{
  const settingsPool = createFakePool();
  const settingsDb = createPostgresClient(settingsPool);
  const settingsUserId = '88888888-8888-8888-8888-888888888888';
  const settingsTools = await registerTools({ llm: null, embeddings: null, cipher: null, userCredentials: { listUsersWith: async () => [] }, db: settingsDb });
  const settingsRegistry = createToolRegistry(settingsTools);
  const withSettingsUser = (fn) => settingsDb.withUserScope(settingsUserId, (session) => fn({ userId: settingsUserId, db: session }));

  await withSettingsUser((ctx) => settingsRegistry.get('create_list').handler({ name: 'Errand List' }, ctx));
  const listsAfterCreate = await withSettingsUser((ctx) => settingsRegistry.get('get_lists').handler({}, ctx));
  assert(listsAfterCreate.length === 1, 'get_lists returns the one list that exists');
  assert(
    listsAfterCreate[0].showPriority === false && listsAfterCreate[0].showDueDates === false,
    'a new list defaults to both display flags off',
  );

  const toggledPriority = await withSettingsUser((ctx) =>
    settingsRegistry.get('update_list_settings').handler({ list_name: 'Errand List', show_priority: true }, ctx),
  );
  assert(toggledPriority.showPriority === true, 'update_list_settings turns show_priority on');
  assert(
    toggledPriority.showDueDates === false,
    'update_list_settings left show_due_dates untouched when only show_priority was given',
  );

  const afterToggle = await withSettingsUser((ctx) => settingsRegistry.get('get_lists').handler({}, ctx));
  assert(
    afterToggle[0].showPriority === true && afterToggle[0].showDueDates === false,
    'get_lists reflects the toggled state',
  );

  const toggledBoth = await withSettingsUser((ctx) =>
    settingsRegistry
      .get('update_list_settings')
      .handler({ list_name: 'Errand List', show_priority: false, show_due_dates: true }, ctx),
  );
  assert(
    toggledBoth.showPriority === false && toggledBoth.showDueDates === true,
    'update_list_settings can flip both flags in one call',
  );

  const onNewList = await withSettingsUser((ctx) =>
    settingsRegistry.get('update_list_settings').handler({ list_name: 'Brand New List', show_due_dates: true }, ctx),
  );
  assert(onNewList.showDueDates === true, 'update_list_settings creates the list first if it does not already exist');
  assert(settingsPool.lists.some((l) => l.name === 'Brand New List'), 'the new list was actually created');

  try {
    await withSettingsUser((ctx) => settingsRegistry.get('update_list_settings').handler({ list_name: 'Errand List' }, ctx));
    assert(false, 'update_list_settings with neither flag given is rejected');
  } catch {
    assert(true, 'update_list_settings with neither flag given is rejected');
  }
}

// --- get_shopping_list: dedicated list creation/reuse, reconciled fields, retention window ---
{
  const shopPool = createFakePool();
  const shopDb = createPostgresClient(shopPool);
  const shopUserId = '99999999-9999-9999-9999-999999999999';
  const shopTools = await registerTools({ llm: null, embeddings: null, cipher: null, userCredentials: { listUsersWith: async () => [] }, db: shopDb });
  const shopRegistry = createToolRegistry(shopTools);
  const withShop = (fn) => shopDb.withUserScope(shopUserId, (session) => fn({ userId: shopUserId, db: session }));

  const created = await withShop((ctx) => shopRegistry.get('get_shopping_list').handler({}, ctx));
  assert(created.listName === 'Shopping List', 'get_shopping_list creates the dedicated Shopping list on first use');
  assert(
    shopPool.lists[0].is_shopping === true && shopPool.lists[0].done_retention_days === 3,
    'the created list is flagged shopping with a three-day retention',
  );

  await withShop((ctx) => shopRegistry.get('get_shopping_list').handler({}, ctx));
  assert(shopPool.lists.length === 1, 'a second get_shopping_list reuses the same list');

  const added = await withShop((ctx) =>
    shopRegistry.get('add_list_item').handler({ list_name: created.listName, item_name: 'kale', amount: 1, unit: 'bunch' }, ctx),
  );
  assert(added.itemName === '1 bunch Kale', 'a manual add on the shopping list is reconciled into its buying unit');

  const listed = await withShop((ctx) => shopRegistry.get('get_shopping_list').handler({}, ctx));
  assert(listed.items.length === 1 && listed.items[0].productId === added.productId, 'get_shopping_list returns the reconciled product row');
  assert(listed.items[0].rawLine === '1 bunch kale', 'the original wording is retained as provenance');

  await withShop((ctx) => shopRegistry.get('complete_list_item').handler({ item_id: added.itemId }, ctx));
  const justTicked = await withShop((ctx) => shopRegistry.get('get_shopping_list').handler({ include_done: true }, ctx));
  assert(justTicked.items.length === 1 && justTicked.items[0].status === 'done', 'a just-ticked item stays visible with include_done');

  shopPool.items[0].completed_at = '2026-07-19T00:00:00Z'; // older than the three-day window
  const expired = await withShop((ctx) => shopRegistry.get('get_shopping_list').handler({ include_done: true }, ctx));
  assert(expired.items.length === 0, 'a ticked item past the retention window disappears from the read');
  assert(shopPool.items[0].archived_at !== null, 'the expiry is a lazy archive, not a delete');
  assert(shopPool.items.length === 1, 'the row still exists after archiving');
}

// --- get_shopping_list adopts an existing Grocery List instead of creating a second list ---
{
  const adoptPool = createFakePool();
  const adoptDb = createPostgresClient(adoptPool);
  const adoptUserId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const adoptTools = await registerTools({ llm: null, embeddings: null, cipher: null, userCredentials: { listUsersWith: async () => [] }, db: adoptDb });
  const adoptRegistry = createToolRegistry(adoptTools);
  const withAdopt = (fn) => adoptDb.withUserScope(adoptUserId, (session) => fn({ userId: adoptUserId, db: session }));

  await withAdopt((ctx) => adoptRegistry.get('create_list').handler({ name: 'Grocery List' }, ctx));
  const adopted = await withAdopt((ctx) => adoptRegistry.get('get_shopping_list').handler({}, ctx));
  assert(adopted.listName === 'Grocery List', 'the existing Grocery List is adopted, keeping its history');
  assert(adoptPool.lists.length === 1 && adoptPool.lists[0].is_shopping === true, 'it is marked as the shopping list rather than duplicated');
  assert(adoptPool.lists[0].done_retention_days === 3, 'adoption applies the three-day retention');
}

// --- per-member sharing (db/migrations/0102_list_sharing.sql) ---
// Alice owns the list and shares it with Sam. Proves the whole visible/attribution/delete matrix
// at the tool layer: Sam sees it, adds/tickes items attributed to him, cannot re-share it, change
// its settings, or delete Alice's row; the owner can delete his; unsharing removes it again.
{
  const ALICE = '11111111-1111-1111-1111-111111111111';
  const SAM = '22222222-2222-2222-2222-222222222222';

  const sharePool = createFakePool();
  const shareDb = createPostgresClient(sharePool);
  const shareTools = await registerTools({
    llm: null,
    embeddings: null,
    cipher: null,
    userIntegrations: { notion: async () => undefined },
    userCredentials: { listUsersWith: async () => [] },
    db: shareDb,
  });
  const shareRegistry = createToolRegistry(shareTools);
  const asAlice = async (fn) => {
    const result = await shareDb.withUserScope(ALICE, (session) => fn({ userId: ALICE, db: session }));
    await flush();
    return result;
  };
  const asSam = async (fn) => {
    const result = await shareDb.withUserScope(SAM, (session) => fn({ userId: SAM, db: session }));
    await flush();
    return result;
  };

  const bike = await asAlice((ctx) => shareRegistry.get('add_list_item').handler({ list_name: 'Bike Parts Order', item_name: 'brake bleeding tool' }, ctx));
  const chain = await asAlice((ctx) => shareRegistry.get('add_list_item').handler({ list_name: 'Bike Parts Order', item_name: 'chain' }, ctx));
  const privateList = await asAlice((ctx) => shareRegistry.get('create_list').handler({ name: 'Private Stuff' }, ctx));

  const aliceLists = await asAlice((ctx) => shareRegistry.get('get_lists').handler({}, ctx));
  const bikeSummary = aliceLists.find((l) => l.listId === bike.listId);
  assert(bikeSummary.isOwner === true && bikeSummary.sharedWith.length === 0, 'a new list is private and owned by its creator');

  const shared = await asAlice((ctx) =>
    shareRegistry.get('set_list_shares').handler({ list_id: bike.listId, member_ids: [SAM] }, ctx),
  );
  assert(shared.updated === true && shared.sharedWith.length === 1 && shared.sharedWith[0] === SAM, 'the owner can share a list with one member');
  assert(shared.sharedWithNames.join(',') === 'Sam', 'the share result carries the member display name, not an email');

  const selfAndSam = await asAlice((ctx) =>
    shareRegistry.get('set_list_shares').handler({ list_id: bike.listId, member_ids: [ALICE, SAM] }, ctx),
  );
  assert(selfAndSam.sharedWith.length === 1 && selfAndSam.sharedWith[0] === SAM, 'sharing with yourself is filtered out');

  const unknownShare = await asAlice((ctx) =>
    shareRegistry.get('set_list_shares').handler({ list_id: bike.listId, member_ids: ['ffffffff-ffff-ffff-ffff-ffffffffffff'] }, ctx),
  );
  assert(unknownShare.updated === false && /unknown household member/i.test(unknownShare.reason), 'an unknown member id is rejected, not stored');

  const samLists = await asSam((ctx) => shareRegistry.get('get_lists').handler({}, ctx));
  const samBike = samLists.find((l) => l.listId === bike.listId);
  assert(samBike && samBike.isOwner === false && samBike.ownerName === 'Alice', "the shared list appears for Sam with Alice's name as owner");
  assert(samBike.sharedWithNames.join(',') === 'Sam', 'the shared list reports who it is shared with');
  assert(!samLists.some((l) => l.listId === privateList.listId), "Sam cannot see Alice's private list");

  const samItems = await asSam((ctx) => shareRegistry.get('get_list_items').handler({ list_id: bike.listId }, ctx));
  assert(samItems.length === 2, 'Sam sees both of the shared list items');
  assert(samItems.every((i) => i.listId === bike.listId && i.listOwnerName === 'Alice'), 'shared items carry the list id and owner name');
  assert(samItems.every((i) => i.addedByName === 'Alice'), 'shared items name the member who added them');

  const samAdd = await asSam((ctx) =>
    shareRegistry.get('add_list_item').handler({ list_id: bike.listId, item_name: 'inner tube' }, ctx),
  );
  assert(samAdd.listName === 'Bike Parts Order', 'Sam can add an item to a shared list by id, and the real list name comes back');
  const samAddedRow = sharePool.items.find((i) => i.item_id === samAdd.itemId);
  assert(samAddedRow.user_id === ALICE, 'the item still belongs to the list owner (RLS key), not the contributor');
  assert(samAddedRow.added_by === SAM, 'the item records Sam as the member who added it');

  const completeAliceItem = await asSam((ctx) =>
    shareRegistry.get('complete_list_item').handler({ item_id: chain.itemId }, ctx),
  );
  assert(completeAliceItem.completed === true, 'a shared member can tick an item the owner added');

  const aliceView = await asAlice((ctx) =>
    shareRegistry.get('get_list_items').handler({ list_id: bike.listId, include_done: true }, ctx),
  );
  const completedChain = aliceView.find((i) => i.itemId === chain.itemId);
  assert(completedChain.status === 'done' && completedChain.completedByName === 'Sam', 'the owner sees who ticked the item');
  const samRow = aliceView.find((i) => i.itemId === samAdd.itemId);
  assert(samRow.addedByName === 'Sam', "the owner sees who added Sam's row");

  const samReShare = await asSam((ctx) =>
    shareRegistry.get('set_list_shares').handler({ list_id: bike.listId, member_ids: [] }, ctx),
  );
  assert(samReShare.updated === false, 'a member the list is shared with cannot change who it is shared with');

  let samSettingsRejected = false;
  try {
    await asSam((ctx) =>
      shareRegistry.get('update_list_settings').handler({ list_id: bike.listId, show_priority: true }, ctx),
    );
  } catch {
    samSettingsRejected = true;
  }
  assert(samSettingsRejected, 'a shared member cannot change the owner\'s display settings');

  const samDeletesAliceItem = await asSam((ctx) =>
    shareRegistry.get('delete_list_item').handler({ item_id: chain.itemId }, ctx),
  );
  assert(samDeletesAliceItem.deleted === false, "a shared member cannot delete an item the owner added");

  const samDeletesOwn = await asSam((ctx) =>
    shareRegistry.get('delete_list_item').handler({ item_id: samAdd.itemId }, ctx),
  );
  assert(samDeletesOwn.deleted === true, 'a shared member can delete an item they added');

  const samAdd2 = await asSam((ctx) =>
    shareRegistry.get('add_list_item').handler({ list_id: bike.listId, item_name: 'gear cable' }, ctx),
  );
  const aliceDeletesSams = await asAlice((ctx) =>
    shareRegistry.get('delete_list_item').handler({ item_id: samAdd2.itemId }, ctx),
  );
  assert(aliceDeletesSams.deleted === true, 'the list owner can delete an item a contributor added');

  const unshared = await asAlice((ctx) =>
    shareRegistry.get('set_list_shares').handler({ list_id: bike.listId, member_ids: [] }, ctx),
  );
  assert(unshared.updated === true && unshared.sharedWith.length === 0, 'the owner can make a shared list private again');

  const samAfterUnshare = await asSam((ctx) => shareRegistry.get('get_lists').handler({}, ctx));
  assert(!samAfterUnshare.some((l) => l.listId === bike.listId), 'an unshared list disappears from the other member\'s view');
  const samItemsAfter = await asSam((ctx) => shareRegistry.get('get_list_items').handler({ list_id: bike.listId }, ctx));
  assert(samItemsAfter.length === 0, 'an unshared list returns no items to the member it was shared with');
}

if (process.exitCode) {
  console.error('\nlists verification FAILED');
  process.exit(1);
}
console.log('\nlists verification passed');
