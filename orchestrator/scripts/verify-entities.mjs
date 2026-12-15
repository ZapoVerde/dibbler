// Verifies the events + entities spine without requiring a live database for the unit half.
//
// Part 1 is structural: the migration declares all three tables, forced RLS, the unique keys that
// make projection idempotent, and dibbler_app grants.
// Part 2 runs the real projector against an in-memory Postgres-shaped pool seeded with two users:
// idempotency, dedupe, cross-source alias resolution, RLS isolation, and person/organisation
// detail shapes (including empty states).
// Part 3, when Docker and the live dibbler containers are available, checks the applied migration,
// runs the projector against real user data, and confirms no duplicate event keys and no
// cross-user visibility through the real RLS policies.
//
// `npm run verify` stays green on a machine with no live stack: Part 3 prints a skip instead of
// failing. A live stack with the migration missing is a failure, because that is actionable.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createPostgresClient } from '../dist/io/postgres.js';
import { projectUserEvents } from '../dist/io/eventProjection.js';
import { composeProjectionSources } from '../dist/io/projectionSources.js';
import { listEntities, listEvents } from '../dist/io/entities.js';
import { getEntityDetail } from '../dist/io/entityDetail.js';
import { createEntityTools } from '../dist/tools/entityTools.js';
import { normalizeEmail, normalizeMerchantName, parseSender, isAutomatedSender } from '../dist/util/entityIdentity.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// The spine's sources now include two packages': SEQTA's staff-email aliases and Email's classified
// messages, both of which used to be core modules reading those packages' tables. Composed here the
// way the composition root does it, so the fixture exercises the same list a real boot would run.
//
// School is a drop-in checkout now (docs/external-plugins.md), so it is resolved through either the
// host root or the plugins-ext link. A host clone without that checkout linked skips it and says so;
// the rest of the spine still runs, which is the same tolerance the loader itself has at boot.
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** The dist path of a drop-in's projection source, or null when its checkout is not linked here. */
function packageSourceDist(id, file) {
  const path = ['plugins', 'plugins-ext']
    .map((root) => join(REPO_ROOT, root, id, 'dist', 'projection', file))
    .find((candidate) => existsSync(candidate));
  return path ?? null;
}

const seqtaDist = packageSourceDist('seqta', 'contacts.js');
let seqtaContactsSource;
if (seqtaDist) {
  seqtaContactsSource = (await import(pathToFileURL(seqtaDist).href)).seqtaContactsSource;
  console.log('ok: the School package is linked, so its staff-email source joins the composed list');
} else {
  console.log('skip: the School package is not linked here; checking the spine without its source');
}

// Email is a drop-in too, for the same reason and with the same tolerance.
const emailDist = packageSourceDist('email', 'emailEvents.js');
let emailClassifiedEventsSource;
if (emailDist) {
  emailClassifiedEventsSource = (await import(pathToFileURL(emailDist).href)).emailClassifiedEventsSource;
  console.log('ok: the Email package is linked, so its classification source joins the composed list');
} else {
  console.log('skip: the Email package is not linked here; checking the spine without its source');
}

const SOURCES = composeProjectionSources(
  [seqtaContactsSource, emailClassifiedEventsSource].filter(Boolean),
);

// The count expectations below follow whichever sources actually composed: core's three rows are
// always there, and the Email and School fixture rows only project when those packages are
// linked. A host clone without the drop-ins is the public-tree shape, so the assertions must
// hold there too rather than assume the fully-linked count of five.
const withSeqta = Boolean(seqtaContactsSource);
const withEmail = Boolean(emailClassifiedEventsSource);
const expectedUserAEvents = 3 + (withSeqta ? 1 : 0) + (withEmail ? 1 : 0);

const USER_A = '11111111-1111-1111-1111-111111111111';
const USER_B = '22222222-2222-2222-2222-222222222222';

// --- Part 1: migration structure ------------------------------------------------

{
  const migrationPath = fileURLToPath(new URL('../../db/migrations/0084_events_entities.sql', import.meta.url));
  const sql = readFileSync(migrationPath, 'utf8').toLowerCase();
  for (const table of ['entities', 'entity_aliases', 'events']) {
    assert(sql.includes(`create table if not exists ${table}`), `migration creates ${table} with IF NOT EXISTS`);
    assert(
      sql.includes(`alter table ${table} enable row level security`),
      `migration enables RLS on ${table}`,
    );
    assert(
      sql.includes(`alter table ${table} force row level security`),
      `migration forces RLS on ${table}`,
    );
    assert(
      sql.includes(`grant select, insert, update, delete on ${table} to dibbler_app`),
      `migration grants dibbler_app access to ${table}`,
    );
  }
  assert(
    sql.includes('unique (user_id, alias_kind, alias_value)'),
    'migration defines the alias uniqueness key',
  );
  assert(
    sql.includes('unique (user_id, source, source_id)'),
    'migration defines the event idempotency key',
  );
  assert(
    sql.includes('on events (user_id, occurred_at desc)') &&
      sql.includes('on events (user_id, subject_entity_id, occurred_at desc)') &&
      sql.includes('on events (user_id, kind, occurred_at desc)'),
    'migration defines the three requested event indexes',
  );
}

// --- Part 2: pure identity rules ------------------------------------------------

{
  assert(normalizeEmail('  a.teacher@example.school ') === 'a.teacher@example.school', 'emails trim and lowercase');
  assert(normalizeEmail('not an email') === null, 'a non-address yields no email alias');
  assert(normalizeMerchantName('  Woolworths   South ') === 'woolworths south', 'merchant names trim/lowercase/collapse spaces');
  const parsed = parseSender('Ms A. Teacher <a.teacher@example.school>');
  assert(parsed?.email === 'a.teacher@example.school' && parsed.displayName === 'Ms A. Teacher', 'sender display name and address are parsed');
  assert(parseSender('noreply@example.com')?.displayName === null, 'a bare sender address has no invented display name');
  assert(isAutomatedSender('noreply@github.com'), 'a noreply local part is a robot');
  assert(isAutomatedSender('NoReply+promo@shop.example'), 'case and a +tag do not hide a robot');
  assert(isAutomatedSender('notifications-eu@cloudflare.com'), 'an unambiguous prefix is enough');
  assert(!isAutomatedSender('infosys.recruiter@example.com'), 'an ambiguous short word is matched exactly only, not as a prefix');
  assert(isAutomatedSender('order-update@amazon.com'), 'a role word inside a compound local part is still a robot');
  assert(isAutomatedSender('google-noreply@google.com'), 'a brand-prefixed robot account is still a robot');
  assert(isAutomatedSender('invoice+statements@stripe.com'), 'a +tag does not change which account it is');  assert(!isAutomatedSender('bob.taylor@taylormadetc.com'), 'a dotted personal name is not a robot');
  assert(!isAutomatedSender('person@example.com'), 'an ordinary personal address is not a robot');
  assert(!isAutomatedSender('a.teacher@example.school'), 'a school staff address is not a robot');
}

// --- Fake pool: just enough Postgres shape for the projector and read layer -----

function createFakePool(fake) {
  const clone = () => JSON.stringify({ entities: fake.entities, aliases: fake.aliases, events: fake.events });
  const restore = (state) => {
    const parsed = JSON.parse(state);
    fake.entities = parsed.entities;
    fake.aliases = parsed.aliases;
    fake.events = parsed.events;
  };
  const now = () => new Date(1_700_000_000_000 + fake.clock++ * 1000).toISOString();
  const normal = (sql) => sql.replace(/\s+/g, ' ').trim().toLowerCase();

  return {
    async connect() {
      let scopedUser;
      let snapshot = null;
      const client = {
        async query(sql, params = []) {
          const q = normal(sql);
          if (q === 'begin') {
            snapshot = clone();
            return { rows: [] };
          }
          if (q === 'commit') {
            snapshot = null;
            return { rows: [] };
          }
          if (q === 'rollback') {
            if (snapshot) restore(snapshot);
            snapshot = null;
            return { rows: [] };
          }
          if (q.includes('set_config')) {
            scopedUser = params[0];
            return { rows: [] };
          }
          if (q.includes('pg_advisory_xact_lock')) return { rows: [] };
          if (q.startsWith('delete from events')) {
            // The projector's stale-event prune. Reimplement the NOT EXISTS semantics against the
            // fake source arrays; keeping it generic means each source's SQL is exercised through
            // the same branch rather than special-cased per query text.
            const [userId] = params;
            const sourceExists = (event) => {
              if (event.user_id !== userId) return true;
              if (event.source === 'email_classifications') {
                return fake.emails.some(
                  (email) => email.user_id === event.user_id && email.message_id === event.source_id,
                );
              }
              if (event.source === 'calendar') {
                return fake.calendar.some(
                  (row) => row.user_id === event.user_id && `${row.source}:${row.external_id}` === event.source_id,
                );
              }
              if (event.source === 'purchases') {
                const rows = fake.available.vision_images
                  ? fake.visionImages
                  : fake.available.purchases
                    ? fake.purchases
                    : [];
                return rows.some(
                  (row) => row.user_id === event.user_id && (row.image_id ?? row.purchase_id) === event.source_id,
                );
              }
              return true;
            };
            fake.events = fake.events.filter(sourceExists);
            return { rows: [] };
          }
          if (q.includes('select to_regclass')) {
            const name = String(params[0]).replace(/^public\./, '');
            return { rows: [{ name: fake.available[name] ? name : null }] };
          }
          if (q.includes('from users order by created_at')) {
            return { rows: fake.users.map((user_id) => ({ user_id })) };
          }

          if (q.includes('select distinct staff, staff_email from seqta_lessons')) {
            const rows = fake.seqta
              .filter((row) => row.user_id === scopedUser)
              .filter((row) => row.staff_email)
              .map((row) => ({ staff: row.staff, staff_email: row.staff_email }))
              .sort((a, b) => String(a.staff).localeCompare(String(b.staff)) || a.staff_email.localeCompare(b.staff_email));
            const seen = new Set();
            return {
              rows: rows.filter((row) => {
                const key = `${row.staff}|${row.staff_email}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
              }),
            };
          }

          if (q.includes('from email_classifications')) {
            return {
              rows: fake.emails
                .filter((row) => row.user_id === scopedUser)
                .slice()
                .sort((a, b) =>
                  (a.received_at ?? a.classified_at).localeCompare(b.received_at ?? b.classified_at) ||
                  a.message_id.localeCompare(b.message_id),
                ),
            };
          }

          if (q.includes('from vision_images')) {
            return {
              rows: fake.visionImages
                .filter((row) => row.user_id === scopedUser)
                .filter((row) => ['receipt', 'invoice', 'subscription'].includes(row.doc_type))
                .slice()
                .sort((a, b) =>
                  (a.purchased_at ?? a.created_at).localeCompare(b.purchased_at ?? b.created_at) ||
                  a.image_id.localeCompare(b.image_id),
                )
                .map((row) => ({ ...row, purchase_id: row.image_id })),
            };
          }

          if (q.includes('from purchases')) {
            return {
              rows: fake.purchases
                .filter((row) => row.user_id === scopedUser)
                .filter((row) => ['receipt', 'invoice', 'subscription'].includes(row.doc_type))
                .slice()
                .sort((a, b) =>
                  (a.purchased_at ?? a.created_at).localeCompare(b.purchased_at ?? b.created_at) ||
                  a.purchase_id.localeCompare(b.purchase_id),
                ),
            };
          }

          if (q.includes('from calendar_events')) {
            return {
              rows: fake.calendar
                .filter((row) => row.user_id === scopedUser)
                .slice()
                .sort((a, b) =>
                  a.start_time.localeCompare(b.start_time) ||
                  a.source.localeCompare(b.source) ||
                  a.external_id.localeCompare(b.external_id),
                ),
            };
          }

          if (q.startsWith('delete from entities e')) {
            const [userId] = params;
            const before = fake.entities.length;
            fake.entities = fake.entities.filter((entity) => {
              if (entity.user_id !== userId) return true;
              const linked = fake.events.some(
                (event) => event.user_id === userId && event.subject_entity_id === entity.entity_id,
              );
              const foreignAlias = fake.aliases.some(
                (alias) =>
                  alias.entity_id === entity.entity_id && alias.source !== 'email_classifications',
              );
              const touched = entity.updated_at !== entity.created_at;
              return linked || foreignAlias || touched;
            });
            const removed = new Set(
              fake.aliases
                .filter((alias) => !fake.entities.some((entity) => entity.entity_id === alias.entity_id))
                .map((alias) => alias.alias_id),
            );
            fake.aliases = fake.aliases.filter((alias) => !removed.has(alias.alias_id));
            return { rows: [], removed: before - fake.entities.length };
          }

          if (q.startsWith('select a.entity_id')) {
            const [, aliasKind, aliasValue] = params;
            const row = fake.aliases.find(
              (alias) =>
                alias.user_id === scopedUser && alias.alias_kind === aliasKind && alias.alias_value === aliasValue,
            );
            if (!row) return { rows: [] };
            const entity = fake.entities.find((item) => item.entity_id === row.entity_id);
            return { rows: [{ entity_id: row.entity_id, kind: entity?.kind ?? 'person' }] };
          }

          if (q.startsWith('select entity_id from entity_aliases')) {
            const [, aliasKind, aliasValue] = params;
            const row = fake.aliases.find(
              (alias) =>
                alias.user_id === scopedUser && alias.alias_kind === aliasKind && alias.alias_value === aliasValue,
            );
            return { rows: row ? [{ entity_id: row.entity_id }] : [] };
          }

          if (q.startsWith('update entities e set kind')) {
            const [, entityId, kind] = params;
            const entity = fake.entities.find(
              (item) => item.user_id === scopedUser && item.entity_id === entityId,
            );
            const claimed = fake.aliases.some(
              (alias) => alias.entity_id === entityId && alias.source === 'manual',
            );
            if (entity && !claimed) entity.kind = kind;
            return { rows: [] };
          }

          if (q.startsWith('insert into entities')) {
            const [userId, kind, canonicalName] = params;
            // One timestamp for both columns, like the real default: the prune treats
            // `updated_at > created_at` as "a member touched this", so a fixture that skews them
            // would silently protect every entity it creates.
            const insertedAt = now();
            const row = {
              entity_id: randomUUID(),
              user_id: userId,
              kind,
              canonical_name: canonicalName,
              sort_name: canonicalName,
              created_at: insertedAt,
              updated_at: insertedAt,
            };
            fake.entities.push(row);
            return { rows: [{ entity_id: row.entity_id }] };
          }

          if (q.startsWith('insert into entity_aliases')) {
            const [userId, entityId, aliasKind, aliasValue, source, sourceId] = params;
            const existing = fake.aliases.find(
              (alias) =>
                alias.user_id === userId && alias.alias_kind === aliasKind && alias.alias_value === aliasValue,
            );
            if (existing) return { rows: [] };
            const row = {
              alias_id: randomUUID(),
              user_id: userId,
              entity_id: entityId,
              alias_kind: aliasKind,
              alias_value: aliasValue,
              source,
              source_id: sourceId,
              created_at: now(),
            };
            fake.aliases.push(row);
            return { rows: [{ alias_id: row.alias_id }] };
          }

          if (q.startsWith('insert into events')) {
            const [userId, kind, occurredAt, subjectEntityId, source, sourceId, title, summary, payloadJson] = params;
            const existing = fake.events.find(
              (event) => event.user_id === userId && event.source === source && event.source_id === sourceId,
            );
            if (existing) {
              Object.assign(existing, {
                kind,
                occurred_at: occurredAt,
                subject_entity_id: subjectEntityId,
                title,
                summary,
                payload: JSON.parse(payloadJson),
              });
              return { rows: [{ event_id: existing.event_id }] };
            }
            const row = {
              event_id: randomUUID(),
              user_id: userId,
              kind,
              occurred_at: occurredAt,
              subject_entity_id: subjectEntityId,
              source,
              source_id: sourceId,
              title,
              summary,
              payload: JSON.parse(payloadJson),
              created_at: now(),
            };
            fake.events.push(row);
            return { rows: [{ event_id: row.event_id }] };
          }

          if (q.includes('from entities e left join events ev')) {
            const summary = (entity) => {
              const events = fake.events.filter((event) => event.subject_entity_id === entity.entity_id);
              const last = events.map((event) => event.occurred_at).sort().at(-1) ?? null;
              return {
                entity_id: entity.entity_id,
                kind: entity.kind,
                canonical_name: entity.canonical_name,
                sort_name: entity.sort_name,
                event_count: events.length,
                last_event_at: last,
                created_at: entity.created_at,
                updated_at: entity.updated_at,
              };
            };
            if (q.includes('e.entity_id = $2')) {
              const [, entityId] = params;
              const entity = fake.entities.find((row) => row.user_id === scopedUser && row.entity_id === entityId);
              return { rows: entity ? [summary(entity)] : [] };
            }
            const [, kind, search, limit] = params;
            return {
              rows: fake.entities
                .filter((entity) => entity.user_id === scopedUser)
                .filter((entity) => !kind || entity.kind === kind)
                .filter((entity) => {
                  if (!search) return true;
                  const needle = String(search).toLowerCase();
                  return (
                    entity.canonical_name.toLowerCase().includes(needle) ||
                    fake.aliases.some(
                      (alias) =>
                        alias.entity_id === entity.entity_id && alias.alias_value.toLowerCase().includes(needle),
                    )
                  );
                })
                .map(summary)
                .sort(
                  (a, b) =>
                    (b.last_event_at ?? b.created_at).localeCompare(a.last_event_at ?? a.created_at) ||
                    a.canonical_name.localeCompare(b.canonical_name),
                )
                .slice(0, limit),
            };
          }

          if (q.includes('select alias_id, alias_kind, alias_value')) {
            const [, entityId] = params;
            return {
              rows: fake.aliases
                .filter((alias) => alias.user_id === scopedUser && alias.entity_id === entityId)
                .slice()
                .sort((a, b) => a.alias_kind.localeCompare(b.alias_kind) || a.alias_value.localeCompare(b.alias_value)),
            };
          }

          if (q.includes('select kind, count(*) as count from events')) {
            const [, entityId] = params;
            const grouped = new Map();
            for (const event of fake.events.filter(
              (row) => row.user_id === scopedUser && row.subject_entity_id === entityId,
            )) {
              grouped.set(event.kind, (grouped.get(event.kind) ?? 0) + 1);
            }
            return {
              rows: [...grouped.entries()]
                .sort((a, b) => a[0].localeCompare(b[0]))
                .map(([kind, count]) => ({ kind, count })),
            };
          }

          if (q.includes('date_trunc') && q.includes("kind = 'purchase'")) {
            const [, entityId] = params;
            const grouped = new Map();
            for (const event of fake.events.filter(
              (row) => row.user_id === scopedUser && row.subject_entity_id === entityId && row.kind === 'purchase',
            )) {
              const month = event.occurred_at.slice(0, 7);
              const amount = Number(event.payload.printed_total ?? event.payload.computed_sum ?? 0);
              const current = grouped.get(month) ?? {
                month,
                currency: event.payload.currency ?? 'AUD',
                total: 0,
                count: 0,
              };
              current.total += Number.isFinite(amount) ? amount : 0;
              current.count += 1;
              grouped.set(month, current);
            }
            return { rows: [...grouped.values()].sort((a, b) => b.month.localeCompare(a.month)).slice(0, 24) };
          }

          if (q.includes('from events where user_id = $1')) {
            const [, entityId, kind, from, to, limit] = params;
            return {
              rows: fake.events
                .filter((event) => event.user_id === scopedUser)
                .filter((event) => !entityId || event.subject_entity_id === entityId)
                .filter((event) => !kind || event.kind === kind)
                .filter((event) => !from || event.occurred_at >= from)
                .filter((event) => !to || event.occurred_at <= to)
                .slice()
                .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.event_id.localeCompare(a.event_id))
                .slice(0, limit),
            };
          }

          throw new Error(`fake pool does not understand: ${q.slice(0, 140)}`);
        },
        release() {},
      };
      return client;
    },
  };
}

function seedFake() {
  const fake = {
    users: [USER_A, USER_B],
    calendar: [],
    visionImages: [],
    purchases: [],
    emails: [],
    seqta: [],
    entities: [],
    aliases: [],
    events: [],
    available: { vision_images: true, purchases: false, seqta_lessons: true },
    clock: 0,
  };

  fake.calendar.push(
    {
      user_id: USER_A,
      source: 'cozi',
      external_id: 'cal-1',
      title: 'Dentist',
      start_time: '2026-10-01T09:00:00.000Z',
      end_time: '2026-10-01T09:30:00.000Z',
      location: 'Clinic',
      all_day: false,
      assigned_members: ['Alex'],
    },
    {
      user_id: USER_B,
      source: 'native',
      external_id: 'cal-b',
      title: 'Other user event',
      start_time: '2026-10-02T09:00:00.000Z',
      end_time: '2026-10-02T09:30:00.000Z',
      location: null,
      all_day: false,
      assigned_members: [],
    },
  );

  fake.visionImages.push(
    {
      user_id: USER_A,
      image_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      merchant: 'Woolworths',
      merchant_category: 'grocery',
      purchased_at: '2026-10-03T10:00:00.000Z',
      created_at: '2026-10-03T10:01:00.000Z',
      currency: 'AUD',
      printed_total: '42.50',
      computed_sum: '42.50',
      doc_type: 'receipt',
    },
    {
      user_id: USER_A,
      image_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      merchant: '  woolworths   ',
      merchant_category: 'grocery',
      purchased_at: '2026-10-04T10:00:00.000Z',
      created_at: '2026-10-04T10:01:00.000Z',
      currency: 'AUD',
      printed_total: '18.00',
      computed_sum: '18.00',
      doc_type: 'receipt',
    },
    {
      user_id: USER_A,
      image_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      merchant: null,
      merchant_category: null,
      purchased_at: null,
      created_at: '2026-10-04T11:00:00.000Z',
      currency: 'AUD',
      printed_total: null,
      computed_sum: null,
      doc_type: 'other',
    },
    {
      user_id: USER_B,
      image_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      merchant: 'Bunnings',
      merchant_category: 'retail',
      purchased_at: '2026-10-05T10:00:00.000Z',
      created_at: '2026-10-05T10:01:00.000Z',
      currency: 'AUD',
      printed_total: '99.00',
      computed_sum: '99.00',
      doc_type: 'receipt',
    },
  );

  fake.seqta.push({
    user_id: USER_A,
    staff: 'Ms A. Teacher',
    staff_email: 'a.teacher@example.school',
  });

  fake.emails.push(
    {
      user_id: USER_A,
      message_id: 'msg-1',
      thread_id: 'thread-1',
      sender: 'A. Teacher <a.teacher@example.school>',
      subject: 'TEEL Homework',
      category: 'important_direct',
      needs_action: true,
      received_at: '2026-10-06T08:00:00.000Z',
      classified_at: '2026-10-06T08:01:00.000Z',
    },
    {
      user_id: USER_A,
      message_id: 'msg-2',
      thread_id: 'thread-2',
      sender: 'Ms A. Teacher <a.teacher@example.school>',
      subject: 'Follow up',
      category: 'important_direct',
      needs_action: false,
      received_at: '2026-10-07T08:00:00.000Z',
      classified_at: '2026-10-07T08:01:00.000Z',
    },
    {
      user_id: USER_B,
      message_id: 'msg-b',
      thread_id: 'thread-b',
      sender: 'Other <other@example.com>',
      subject: 'Other user email',
      category: 'notifications',
      needs_action: false,
      received_at: '2026-10-08T08:00:00.000Z',
      classified_at: '2026-10-08T08:01:00.000Z',
    },
  );

  return fake;
}

// --- Part 2b: seeded projector + read layer ------------------------------------

{
  const fake = seedFake();
  const db = createPostgresClient(createFakePool(fake));

  const first = await projectUserEvents(db, USER_A, SOURCES);
  const firstCounts = {
    entities: fake.entities.filter((row) => row.user_id === USER_A).length,
    aliases: fake.aliases.filter((row) => row.user_id === USER_A).length,
    events: fake.events.filter((row) => row.user_id === USER_A).length,
  };
  const second = await projectUserEvents(db, USER_A, SOURCES);
  const secondCounts = {
    entities: fake.entities.filter((row) => row.user_id === USER_A).length,
    aliases: fake.aliases.filter((row) => row.user_id === USER_A).length,
    events: fake.events.filter((row) => row.user_id === USER_A).length,
  };

  assert(
    JSON.stringify(firstCounts) === JSON.stringify(secondCounts),
    `projecting the same fixture twice leaves identical counts (${JSON.stringify(secondCounts)})`,
  );
  assert(
    first.events === second.events && first.entities === second.entities && first.aliases === second.aliases,
    'the projector reports identical processed counts on a re-run',
  );
  assert(
    firstCounts.events === expectedUserAEvents,
    `fixture yields one event per composed source row (${expectedUserAEvents})`,
  );
  assert(
    new Set(fake.events.map((event) => `${event.user_id}|${event.source}|${event.source_id}`)).size ===
      fake.events.length,
    'no duplicated event key after a re-run',
  );

  const ayaAlias = fake.aliases.find(
    (alias) => alias.user_id === USER_A && alias.alias_value === 'a.teacher@example.school',
  );
  const ayaEntities = new Set(
    fake.events
      .filter(
        (event) =>
          event.user_id === USER_A &&
          event.source === 'email_classifications' &&
          event.subject_entity_id &&
          event.payload.sender?.toLowerCase().includes('a.teacher@example.school'),
      )
      .map((event) => event.subject_entity_id),
  );
  if (withEmail && withSeqta) {
    assert(Boolean(ayaAlias), 'the same email produces one alias row');
    assert(
      ayaEntities.size === 1 && ayaEntities.has(ayaAlias.entity_id),
      'the same email from SEQTA contacts and two messages resolves to one person entity',
    );
  } else {
    console.log('skip: the person-merge assertions need both the Email and School sources linked');
  }

  const woolworths = fake.entities.filter(
    (entity) =>
      entity.user_id === USER_A &&
      entity.kind === 'organisation' &&
      entity.canonical_name.toLowerCase() === 'woolworths',
  );
  assert(woolworths.length === 1, 'merchant spelling/case variants resolve to one organisation');

  await projectUserEvents(db, USER_B, SOURCES);

  const visibleA = await db.withUserScope(USER_A, (session) =>
    listEntities(session, { userId: USER_A, limit: 200 }),
  );
  const visibleB = await db.withUserScope(USER_B, (session) =>
    listEntities(session, { userId: USER_B, limit: 200 }),
  );
  // Isolation holds whatever composed; each member's own entity only exists once a person or
  // email source projected it, so presence is asserted only when one did.
  assert(
    visibleA.every((entity) => !entity.canonicalName.includes('Other user')),
    'user A sees no user-B entities',
  );
  if (withEmail || withSeqta) {
    assert(
      visibleA.some((entity) => entity.canonicalName.includes('Teacher')),
      'user A sees their own person entity',
    );
  } else {
    console.log('skip: user A own-entity presence needs the Email or School source linked');
  }
  assert(
    visibleB.every((entity) => !entity.canonicalName.includes('Teacher')),
    'user B sees no user-A entities',
  );
  if (withEmail || withSeqta) {
    assert(
      visibleB.some((entity) => entity.canonicalName.includes('Other')),
      'user B sees their own entity',
    );
  } else {
    console.log('skip: user B own-entity presence needs the Email or School source linked');
  }

  const eventsA = await db.withUserScope(USER_A, (session) =>
    listEvents(session, { userId: USER_A, limit: 200 }),
  );
  assert(eventsA.length === expectedUserAEvents, `user A reads exactly their events (${expectedUserAEvents})`);
  assert(
    eventsA.every((event) => event.source !== 'email_classifications' || event.subjectEntityId !== null),
    'person events carry their subject entity',
  );

  if (withEmail && withSeqta) {
    const personDetail = await db.withUserScope(USER_A, (session) =>
      getEntityDetail(session, { userId: USER_A, entityId: ayaAlias.entity_id, timezone: 'Australia/Perth' }),
    );
    assert(
      personDetail?.entity.kind === 'person' &&
        personDetail.events.length === 2 &&
        personDetail.aliases.length === 1,
      'person page detail has the entity, its alias, and real events',
    );
  } else {
    console.log('skip: the person detail page needs both the Email and School sources linked');
  }

  const org = woolworths[0];
  const orgDetail = await db.withUserScope(USER_A, (session) =>
    getEntityDetail(session, { userId: USER_A, entityId: org.entity_id, timezone: 'Australia/Perth' }),
  );
  assert(
    orgDetail?.entity.kind === 'organisation' &&
      orgDetail.events.length === 2 &&
      orgDetail.spendByMonth.length === 1 &&
      orgDetail.spendByMonth[0].total === 60.5,
    'organisation page detail has real events and spend-by-month totals',
  );

  const empty = {
    entity_id: randomUUID(),
    user_id: USER_A,
    kind: 'person',
    canonical_name: 'Empty Person',
    sort_name: 'Empty Person',
    created_at: '2026-10-09T00:00:00.000Z',
    updated_at: '2026-10-09T00:00:00.000Z',
  };
  fake.entities.push(empty);
  const emptyDetail = await db.withUserScope(USER_A, (session) =>
    getEntityDetail(session, { userId: USER_A, entityId: empty.entity_id, timezone: 'UTC' }),
  );
  assert(
    emptyDetail?.aliases.length === 0 && emptyDetail.events.length === 0 && emptyDetail.spendByMonth.length === 0,
    'an empty entity returns empty arrays rather than a missing detail',
  );

  const tools = createEntityTools().map((tool) => tool.definition.name).sort();
  assert(
    JSON.stringify(tools) === JSON.stringify(['get_entity', 'list_entities', 'list_events']),
    'the three optional read-only tools are registered from one factory',
  );

  // --- the category gate and the robot rule (2026-11-16) ----------------------
  // A promotions or social message keeps its event and loses its subject; a role account becomes an
  // organisation; and an entity the old rules left behind is pruned once nothing links to it.
  fake.emails.push(
    {
      user_id: USER_A,
      message_id: 'msg-promo',
      thread_id: 'thread-promo',
      sender: 'Temu <deals@temu.com>',
      subject: '50% off everything',
      category: 'promotions',
      needs_action: false,
      received_at: '2026-10-09T08:00:00.000Z',
      classified_at: '2026-10-09T08:01:00.000Z',
    },
    {
      user_id: USER_A,
      message_id: 'msg-robot',
      thread_id: 'thread-robot',
      sender: 'Cloudflare <noreply@notify.cloudflare.com>',
      subject: 'Your invoice',
      category: 'receipts_shipping',
      needs_action: false,
      received_at: '2026-10-10T08:00:00.000Z',
      classified_at: '2026-10-10T08:01:00.000Z',
    },
  );
  // An entity the pre-gate rules created for a promotions-only sender: no events will point at it
  // after the next pass, it has no alias from another source, and nobody has touched it.
  const orphan = {
    entity_id: randomUUID(),
    user_id: USER_A,
    kind: 'person',
    canonical_name: 'Temu',
    sort_name: 'Temu',
    created_at: '2026-10-01T00:00:00.000Z',
    updated_at: '2026-10-01T00:00:00.000Z',
  };
  fake.entities.push(orphan);
  fake.aliases.push({
    alias_id: randomUUID(),
    user_id: USER_A,
    entity_id: orphan.entity_id,
    alias_kind: 'email',
    alias_value: 'deals@temu.com',
    source: 'email_classifications',
    source_id: 'msg-old-promo',
    created_at: '2026-10-01T00:00:00.000Z',
  });
  // A member's hand-made entity whose only alias is manual, with no events: the prune must not
  // touch it, because that row is the one irreversible thing on the spine.
  const handmade = {
    entity_id: randomUUID(),
    user_id: USER_A,
    kind: 'person',
    canonical_name: 'Nan',
    sort_name: 'Nan',
    created_at: '2026-10-02T00:00:00.000Z',
    updated_at: '2026-10-05T00:00:00.000Z',
  };
  fake.entities.push(handmade);
  fake.aliases.push({
    alias_id: randomUUID(),
    user_id: USER_A,
    entity_id: handmade.entity_id,
    alias_kind: 'name',
    alias_value: 'nan',
    source: 'manual',
    source_id: null,
    created_at: '2026-10-02T00:00:00.000Z',
  });

  await projectUserEvents(db, USER_A, SOURCES);

  const promoEvent = fake.events.find(
    (event) => event.user_id === USER_A && event.source_id === 'msg-promo',
  );
  if (withEmail) {
    assert(Boolean(promoEvent), 'a promotions message still projects an event');
    assert(
      promoEvent?.subject_entity_id === null,
      'a promotions message projects no subject, so a broadcast mints no entity',
    );
  } else {
    console.log('skip: the promotions-message assertions need the Email source linked');
  }
  assert(
    !fake.aliases.some((alias) => alias.alias_value === 'deals@temu.com' && alias.source !== 'email_classifications'),
    'the promotions sender produces no alias of its own',
  );

  const robot = fake.entities.find((entity) => entity.canonical_name === 'Cloudflare');
  if (withEmail) {
    assert(robot?.kind === 'organisation', 'a role account becomes an organisation, not a person');
    assert(
      !fake.entities.some((entity) => entity.entity_id === orphan.entity_id),
      'an entity nothing links to, with no other source and no hand edit, is pruned',
    );
  } else {
    console.log('skip: the role-account and orphan-prune assertions need the Email source linked');
  }
  assert(
    fake.entities.some((entity) => entity.entity_id === handmade.entity_id),
    'a hand-made entity is never pruned, even with no events and no projected alias',
  );

  fake.available.vision_images = false;
  fake.available.purchases = false;
  const withoutPurchases = await projectUserEvents(db, USER_B, SOURCES);
  assert(
    withoutPurchases.events === (withEmail ? 2 : 1),
    'a deployment without a purchase/vision table still projects its other sources',
  );

  // A source row that disappears must take its projected event with it. The live failure this
  // guards: the Cozi feed pruned stale future occurrences from calendar_events, but the projector
  // only upserted, leaving 46 events with no source row behind.
  fake.calendar = fake.calendar.filter(
    (row) => !(row.user_id === USER_A && row.external_id === 'cal-1'),
  );
  fake.emails = fake.emails.filter(
    (row) => !(row.user_id === USER_A && row.message_id === 'msg-2'),
  );
  fake.visionImages = fake.visionImages.filter(
    (row) => !(row.user_id === USER_A && row.image_id === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  );
  fake.available.vision_images = true;
  fake.available.purchases = false;
  await projectUserEvents(db, USER_A, SOURCES);
  const stale = fake.events.filter(
    (event) =>
      event.user_id === USER_A &&
      ((event.source === 'calendar' && event.source_id === 'cozi:cal-1') ||
        (event.source === 'email_classifications' && event.source_id === 'msg-2') ||
        (event.source === 'purchases' && event.source_id === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
  );
  assert(
    stale.length === 0,
    'a source row that disappears prunes its projected event (calendar, email, purchase)',
  );
  if (withEmail) {
    assert(
      fake.events.filter((event) => event.user_id === USER_A).length === 4,
      'pruning leaves only the events whose source rows still exist',
    );
  } else {
    console.log('skip: the prune-count assertion needs the Email source linked to be meaningful');
  }
}

// --- Part 2c: UI structure ------------------------------------------------------

{
  const read = (path) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
  const timeline = read('frontend/src/views/TimelineView.tsx');
  const entity = read('frontend/src/views/EntityView.tsx');
  const eventList = read('frontend/src/components/events/EventList.tsx');
  const app = read('frontend/src/App.tsx');
  // The view registry became a dependency-free table and moved out of components/ in 25af91e;
  // this script kept reading the old path and threw before any of the assertions below ran.
  const options = read('frontend/src/lib/viewRegistry.ts');
  const tabs = read('frontend/src/hooks/useTabs.ts');
  assert(timeline.includes('listEvents') && timeline.includes('Refresh') && timeline.includes('projectEvents'), 'Timeline view loads events, refreshes, and can run the projector');
  assert(timeline.includes('setSelectedEntityId'), 'Timeline can hand off to an entity page');
  assert(entity.includes('sanitizeChartSpec') && entity.includes('ChartBlock') && entity.includes('spendByMonth'), 'organisation page reuses the sanitized chart components');
  assert(
    entity.includes('No aliases') && entity.includes('No events yet') && entity.includes('No emails yet'),
    'entity page has explicit empty states',
  );
  assert(
    entity.includes("entity.kind === 'organisation' && spendByMonth.length > 0") &&
      entity.includes("entity.kind === 'person' ? ("),
    'an organisation without spend renders no empty chart, and still shows its mail',
  );
  assert(eventList.includes('timezone') && eventList.includes('occurredAt'), 'event timeline groups by the household timezone');
  assert(options.includes("type: 'timeline'") && tabs.includes("'timeline'") && app.includes("tab.type === 'timeline'"), 'Timeline is wired into the view registry, tab union, and App');
}

// --- Part 3: live migration + real projection ----------------------------------

function dockerReady() {
  for (const name of ['dibbler-postgres', 'dibbler-orchestrator']) {
    try {
      execFileSync('docker', ['inspect', name], { stdio: 'ignore' });
    } catch {
      return false;
    }
  }
  return true;
}

function psql(sql) {
  return execFileSync(
    'docker',
    ['exec', '-i', 'dibbler-postgres', 'psql', '-U', 'dibbler_admin', '-d', 'dibbler', '-tAc', sql],
    { encoding: 'utf8' },
  ).trim();
}

if (!dockerReady()) {
  console.log('skip: live Postgres/orchestrator containers not available; skipping migration and real-data checks');
} else {
  try {
    const tables = psql(
      "select relname || ':' || relrowsecurity || ':' || relforcerowsecurity from pg_class where relname in ('entities','entity_aliases','events') order by relname",
    )
      .split('\n')
      .filter(Boolean);
    assert(tables.length === 3, 'live database has entities, entity_aliases and events');
    assert(tables.every((row) => row.endsWith(':true:true')), 'live tables have RLS enabled and forced');

    const grants = psql(
      "select table_name from information_schema.role_table_grants where grantee = 'dibbler_app' and table_name in ('entities','entity_aliases','events') group by table_name having count(*) >= 4 order by table_name",
    )
      .split('\n')
      .filter(Boolean);
    assert(grants.length === 3, 'dibbler_app has select/insert/update/delete on all three live tables');

    const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
    execFileSync('docker', ['cp', `${repoRoot}/orchestrator/dist`, 'dibbler-orchestrator:/app/verify-entities-dist'], {
      stdio: 'ignore',
    });

    const liveScript = `
import { Pool } from 'pg';
import { createPostgresClient } from '/app/verify-entities-dist/io/postgres.js';
import { projectUserEvents } from '/app/verify-entities-dist/io/eventProjection.js';
import { composeProjectionSources } from '/app/verify-entities-dist/io/projectionSources.js';
import { getEntityDetail } from '/app/verify-entities-dist/io/entityDetail.js';
// The School package's source, from the image's own build — the same list a real boot composes.
// It is optional here on purpose: this half runs against whatever image is currently deployed, and
// a deployed image that predates the package contributing a source must not fail the spine check.
// Whatever ran is reported in the result, so a silently-skipped source is visible rather than
// indistinguishable from a green run.
let pluginSources = [];
for (const [label, specifier] of [
  ['seqta', '/app/plugins-ext/seqta/dist/projection/contacts.js'],
  ['email', '/app/plugins-ext/email/dist/projection/emailEvents.js'],
]) {
  try {
    const mod = await import(specifier);
    pluginSources.push(mod.seqtaContactsSource ?? mod.emailClassifiedEventsSource);
  } catch {
    console.log('note: this deployed image has no ' + label + ' projection source yet (older build)');
  }
}
const sources = composeProjectionSources(pluginSources);
const pool = new Pool({
  host: process.env.DIBBLER_PG_HOST ?? 'postgres',
  port: Number(process.env.DIBBLER_PG_PORT ?? 5432),
  user: 'dibbler_app',
  password: process.env.DIBBLER_APP_PASSWORD,
  database: process.env.DIBBLER_PG_DATABASE ?? 'dibbler',
});
const db = createPostgresClient(pool);
const users = (await pool.query('select user_id from users order by created_at, user_id')).rows.map((r) => r.user_id);
const results = {};
for (const userId of users) {
  const projected = await projectUserEvents(db, userId, sources);
  const counts = await db.withUserScope(userId, async (session) => {
    const one = async (sql) => Number((await session.query(sql))[0].c);
    const hasVisionImages = (await session.query("select to_regclass('public.vision_images') as name"))[0].name !== null;
    const hasLegacyPurchases =
      !hasVisionImages && (await session.query("select to_regclass('public.purchases') as name"))[0].name !== null;
    let sourceEventsSql =
      'select (select count(*) from email_classifications) + (select count(*) from calendar_events)';
    if (hasVisionImages) {
      sourceEventsSql +=
        " + (select count(*) from vision_images where doc_type in ('receipt','invoice','subscription'))";
    } else if (hasLegacyPurchases) {
      sourceEventsSql +=
        " + (select count(*) from purchases where doc_type in ('receipt','invoice','subscription'))";
    }
    sourceEventsSql += ' as c';
    const sourceEvents = await session.query(sourceEventsSql);
    const dupes = await session.query(
      'select source, source_id, count(*) as c from events group by source, source_id having count(*) > 1',
    );
    const crossEntities = await session.query('select entity_id from entities where user_id <> $1 limit 1', [userId]);
    const crossEvents = await session.query('select event_id from events where user_id <> $1 limit 1', [userId]);
    return {
      entities: await one('select count(*) as c from entities'),
      aliases: await one('select count(*) as c from entity_aliases'),
      events: await one('select count(*) as c from events'),
      sourceEvents: Number(sourceEvents[0].c),
      duplicates: dupes.length,
      crossEntities: crossEntities.length,
      crossEvents: crossEvents.length,
    };
  });
  const personRows = await db.withUserScope(userId, (session) =>
    session.query("select entity_id from entities where kind = 'person' order by canonical_name limit 1"),
  );
  const personDetail = personRows[0]
    ? await db.withUserScope(userId, (session) =>
        getEntityDetail(session, {
          userId,
          entityId: personRows[0].entity_id,
          timezone: 'Australia/Perth',
        }),
      )
    : null;
  // An organisation with spend, not merely the first alphabetically: since 2026-11-16 most
  // organisations come from email role accounts (Cloudflare, the ATO), which have no purchases at
  // all. Ordering by name picked one of those and asserted it had a spend chart, which is a test
  // that would only ever pass on a deployment whose first organisation happened to be a shop.
  const orgRows = await db.withUserScope(userId, (session) =>
    session.query(
      'select e.entity_id from entities e ' +
        'join events ev on ev.subject_entity_id = e.entity_id and ev.kind = ' + "'purchase' " +
        'where e.kind = ' + "'organisation'" + ' and ev.user_id = $1 ' +
        'order by e.canonical_name limit 1',
      [userId],
    ),
  );
  const orgDetail = orgRows[0]
    ? await db.withUserScope(userId, (session) =>
        getEntityDetail(session, {
          userId,
          entityId: orgRows[0].entity_id,
          timezone: 'Australia/Perth',
        }),
      )
    : null;
  results[userId] = { projected, counts, personDetail, orgDetail };
}
const hidden = {
  entities: Number((await pool.query('select count(*) as c from entities')).rows[0].c),
  aliases: Number((await pool.query('select count(*) as c from entity_aliases')).rows[0].c),
  events: Number((await pool.query('select count(*) as c from events')).rows[0].c),
};
await pool.end();
console.log(JSON.stringify({ results, hidden, sources: sources.map((source) => source.id) }));
`;

    const raw = execFileSync(
      'docker',
      ['exec', '-i', 'dibbler-orchestrator', 'node', '--input-type=module', '-'],
      { input: liveScript, encoding: 'utf8', timeout: 10 * 60_000 },
    );
    const live = JSON.parse(raw.trim().split('\n').at(-1));
    const users = Object.values(live.results);
    console.log(`live projection sources: ${live.sources.join(', ')}`);
    assert(users.reduce((sum, user) => sum + user.counts.events, 0) > 0, 'the projector produced events from real data');
    assert(
      users.every((user) => user.counts.events === user.counts.sourceEvents),
      'every real source row maps to exactly one projected event',
    );
    assert(
      users.every((user) => user.counts.duplicates === 0),
      'no duplicate (source, source_id) event after projecting real data',
    );
    assert(
      users.every((user) => user.counts.crossEntities === 0 && user.counts.crossEvents === 0),
      'RLS hides another user’s entities and events from the live app role',
    );
    assert(
      live.hidden.entities === 0 && live.hidden.aliases === 0 && live.hidden.events === 0,
      'with no user scope set, the live app role sees nothing in all three tables',
    );
    const livePerson = users.map((user) => user.personDetail).find((detail) => detail && detail.events.length > 0);
    assert(
      Boolean(livePerson) &&
        livePerson.entity.kind === 'person' &&
        livePerson.aliases.length > 0 &&
        livePerson.events.some((event) => event.kind === 'email.received'),
      'a real person page has aliases and real email events',
    );
    const liveOrg = users.map((user) => user.orgDetail).find((detail) => detail && detail.events.length > 0);
    assert(
      Boolean(liveOrg) &&
        liveOrg.entity.kind === 'organisation' &&
        liveOrg.aliases.length > 0 &&
        liveOrg.events.some((event) => event.kind === 'purchase') &&
        liveOrg.spendByMonth.length > 0,
      'a real organisation page has aliases, purchase events and spend by month',
    );
    const total = users.reduce(
      (acc, user) => ({
        entities: acc.entities + user.counts.entities,
        aliases: acc.aliases + user.counts.aliases,
        events: acc.events + user.counts.events,
      }),
      { entities: 0, aliases: 0, events: 0 },
    );
    console.log(`live projection: ${JSON.stringify(total)}`);
  } catch (err) {
    assert(false, `live database verification failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    try {
      execFileSync('docker', ['exec', 'dibbler-orchestrator', 'rm', '-rf', '/app/verify-entities-dist'], {
        stdio: 'ignore',
      });
    } catch {
      // best effort cleanup
    }
  }
}

if (process.exitCode) {
  console.error('\nentities verification FAILED');
  process.exit(1);
}
console.log('\nentities verification passed');
