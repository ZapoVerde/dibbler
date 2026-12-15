// Proves the meal plan's consequence notes are scoped to the week they describe.
//
// The bug this exists to stop, and it is an ordering bug rather than a logic one: moving a meal into
// another week set its sentence and then navigated, and navigation cleared every note — so the
// confirmation for the most interesting move was the one guaranteed to disappear. Tying the sentence
// to the week fixes the ordering, and the properties below are what "tied to the week" has to mean:
//
//   1. A note written for week B is read back when B is on screen, and is not visible while A is.
//   2. Going to another week and back does not touch what was written.
//   3. Each kind replaces only itself, so a removal and a generation can coexist.
//   4. A week with nothing to say has no entry at all, so the map cannot grow one per week forever.
//   5. Writing the same text twice returns the same map, so React can skip a render.
//
// The module is pure, and Node 22 strips types natively, so this loads the real source — the same
// approach as verify-meal-plan-week.mjs.
//
// Run: node scripts/verify-meal-plan-notes.mjs   (from plugins/recipes/)

import { NO_NOTES, notesFor, withNote } from '../ui/mealPlanNotes.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const WEEK_A = '2026-11-15';
const WEEK_B = '2026-11-22';

// --- a note belongs to the week it was written for ---
{
  const afterMove = withNote({}, WEEK_B, 'move', `moved “Fish Pie” to Fri 27 Nov`);
  assert(
    notesFor(afterMove, WEEK_B).move === 'moved “Fish Pie” to Fri 27 Nov',
    'the week the meal landed in is the week that reads the sentence',
  );
  assert(notesFor(afterMove, WEEK_A) === NO_NOTES, 'and the week it came from shows nothing about it');
  assert(notesFor({}, WEEK_A) === NO_NOTES, 'a week that has never been touched reads the shared empty set');
}

// --- navigation is not a mutation: stepping away and back keeps the note ---
{
  const written = withNote({}, WEEK_A, 'removal', 'removed 3 shopping item(s) only that meal needed');
  // Stepping to another week reads that week's (empty) notes, then back reads A's again. Nothing in
  // goToWeek touches the map, which is the whole fix.
  assert(notesFor(written, WEEK_B) === NO_NOTES, 'the other week is unaffected by A having a note');
  assert(
    notesFor(written, WEEK_A).removal === 'removed 3 shopping item(s) only that meal needed',
    'coming back to the week still shows what was last done to it',
  );
}

// --- each kind is its own line ---
{
  let map = withNote({}, WEEK_A, 'removal', 'cleared 2 meal(s)');
  map = withNote(map, WEEK_A, 'generate', 'added 9 item(s) for 15 – 21 Nov 2026');
  const notes = notesFor(map, WEEK_A);
  assert(notes.removal === 'cleared 2 meal(s)', 'a later generation does not overwrite the removal line');
  assert(notes.generate === 'added 9 item(s) for 15 – 21 Nov 2026', 'both lines are readable at once');
  assert(notes.move === '', 'and the untouched kind stays empty');

  const replaced = withNote(map, WEEK_A, 'removal', 'cleared 1 meal(s)');
  assert(notesFor(replaced, WEEK_A).removal === 'cleared 1 meal(s)', 'a second removal replaces the first');
}

// --- a week with nothing to say leaves no entry, so the map cannot grow forever ---
{
  let map = withNote({}, WEEK_A, 'move', 'moved “Soup” to Sun 22 Nov');
  assert(Object.keys(map).length === 1, 'the touched week has an entry');
  map = withNote(map, WEEK_A, 'move', '');
  assert(Object.keys(map).length === 0, 'clearing the only line removes the week rather than keeping an empty set');
  assert(notesFor(map, WEEK_A) === NO_NOTES, 'and it reads as untouched again');
}

// --- writing the same sentence twice is a no-op ---
{
  const once = withNote({}, WEEK_A, 'removal', 'removed “Soup”');
  const twice = withNote(once, WEEK_A, 'removal', 'removed “Soup”');
  assert(twice === once, 'the same text in the same slot returns the same map (no needless render)');
  const spaced = withNote(once, WEEK_A, 'removal', '  removed “Soup”  ');
  assert(spaced === once, 'surrounding whitespace does not count as a change');
}

// --- two weeks hold two independent notes ---
{
  let map = withNote({}, WEEK_A, 'move', 'moved “Soup” to Thu 19 Nov');
  map = withNote(map, WEEK_B, 'move', 'moved “Pie” to Tue 24 Nov');
  assert(notesFor(map, WEEK_A).move === 'moved “Soup” to Thu 19 Nov', 'week A keeps its own sentence');
  assert(notesFor(map, WEEK_B).move === 'moved “Pie” to Tue 24 Nov', 'week B keeps a different one');
}

if (process.exitCode) {
  console.error('\nmeal plan notes verification FAILED');
  process.exit(1);
}
console.log('\nmeal plan notes verification passed');
