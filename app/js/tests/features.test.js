// Tests for urgency curves, head tasks / subtasks, the diary and the wallpaper builder.
// In memory only: nothing is saved anywhere.
import { store, blankState, migrate } from '../store.js';
import * as M from '../model.js';
import { merge3way } from '../merge.js';
import { combine, today, addDaysStr, dstr } from '../util.js';
import { urgencyAt, curveAt, urgencyCurve, URGENCY_CURVES, PRIORITY_FLOOR, urgencyRGB } from '../urgency.js';
import { nest } from '../views/tasks.js';
import { parseDiaryText } from '../diaryeditor.js';
import { urgencyAttrs } from '../taskrow.js';
import { crc32, zipBytes } from '../zip.js';
import { bundleLibs } from '../wallpaper.js';
import { trimState, wallpaperHTML, projectJSON } from '../wallpaper-template.js';

export const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const assert = (c, msg) => { if (!c) throw new Error(msg || 'assertion failed'); };
const eq = (a, b, msg) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${msg || 'not equal'}\n  got:      ${x}\n  expected: ${y}`); };
const near = (a, b, tol, msg) => { if (Math.abs(a - b) > tol) throw new Error(`${msg || 'not near'}: got ${a}, expected ${b} ± ${tol}`); };
const fresh = () => store.memoryOnly(blankState());
const at = (ds, t) => combine(ds, t).getTime();

/* ============================================================= urgency */
test('urgency: every curve starts at its floor, ends at 1 and never goes down', () => {
  for (const floor of [0, 0.15, 0.5]) {
    for (const c of [...Object.values(URGENCY_CURVES), { cx: 0.02, cy: 0.98 }, { cx: 0.5, cy: 0 }, { cx: 0.98, cy: 1 }]) {
      const curve = { cx: c.cx, cy: c.cy, floor };
      near(curveAt(0, curve), floor, 1e-9, 'start');
      near(curveAt(1, curve), 1, 1e-9, 'end');
      let prev = -1;
      for (let x = 0; x <= 1.0001; x += 0.02) { const y = curveAt(x, curve); assert(y >= prev - 1e-9, `dips at x=${x}`); prev = y; }
    }
  }
});

test('urgency: "builds late" stays calm early; "early push" is high early; steady is in between', () => {
  const half = name => curveAt(0.5, { ...URGENCY_CURVES[name], floor: 0 });
  assert(half('late') < 0.3, 'late is calm halfway');
  assert(half('early') > 0.6, 'early is pressing halfway');
  near(half('steady'), 0.5, 0.01, 'steady is linear');
  assert(half('last') < half('late'), 'last minute is calmest');
});

test('urgency: from listed to due, works in days, hours and minutes', () => {
  const d = today();
  // days: listed 4 days before it's due (all day → end of day)
  const t1 = { due: addDaysStr(d, 2), createdAt: at(addDaysStr(d, -2), '00:00'), priority: 0, urgency: { curve: 'steady' } };
  const u1 = urgencyAt(t1, at(d, '12:00'));
  near(u1.x, 0.5, 0.02, 'halfway through the window');
  near(u1.value, 0.5, 0.02, 'steady → 50%');
  // hours: listed 9:00, due 17:00, checked at 13:00
  const t2 = { due: d, dueTime: '17:00', createdAt: at(d, '09:00'), priority: 0, urgency: { curve: 'steady' } };
  near(urgencyAt(t2, at(d, '13:00')).value, 0.5, 0.01, 'hours');
  // minutes: listed 10:00, due 10:30, checked at 10:27
  const t3 = { due: d, dueTime: '10:30', createdAt: at(d, '10:00'), priority: 0 };
  const u3 = urgencyAt(t3, at(d, '10:27'));
  assert(u3.value > 0.6 && u3.value < 1, `minutes: ${u3.value}`);
  eq(urgencyAt(t3, at(d, '10:31')).overdue, true, 'overdue after due time');
  eq(urgencyAt(t3, at(d, '10:31')).value, 1);
});

test('urgency: start date, priority floor, done and no due date', () => {
  const d = today();
  const t = { due: addDaysStr(d, 10), start: addDaysStr(d, 8), createdAt: at(addDaysStr(d, -30), '09:00'), priority: 0, urgency: { curve: 'steady' } };
  eq(urgencyAt(t, at(d, '12:00')).value, 0, 'before the start date it is calm');
  const hi = { ...t, priority: 4 };
  near(urgencyAt(hi, at(d, '12:00')).value, PRIORITY_FLOOR[4], 1e-9, 'urgent priority starts higher');
  eq(urgencyAt({ ...t, status: 'done' }).value, 0, 'done is calm');
  eq(urgencyAt({ priority: 3 }).value, PRIORITY_FLOOR[3], 'no due date → priority floor');
  const late = { due: d, dueTime: '10:00', createdAt: at(d, '11:00'), priority: 0 }; // listed after it was due
  eq(urgencyAt(late, at(d, '09:30')).to - urgencyAt(late, at(d, '09:30')).from, 36e5, 'falls back to a one-hour window');
  eq(urgencyCurve({ urgency: { curve: 'custom', cx: 0.3, cy: 0.9 } }).cx, 0.3, 'custom curve kept');
  eq(urgencyCurve({ urgency: { curve: 'nonsense' } }).curve, 'late', 'unknown curve → default');
});

test('urgency: glow colour runs teal → amber → red, and the glow can be switched off', () => {
  const [r0, , b0] = urgencyRGB(0).split(',').map(Number), [r1, g1] = urgencyRGB(1).split(',').map(Number);
  assert(b0 > r0, 'calm is cool'); assert(r1 > g1, 'due is red');
  fresh();
  const id = M.newTask({ title: 'Soon', due: today(), dueTime: '23:58', createdAt: Date.now() - 5 * 36e5 });
  const t = M.task(id);
  assert(urgencyAttrs(t).attr.includes('data-urg'), 'glows when on');
  store.update(s => { s.settings.urgencyGlow = false; });
  eq(urgencyAttrs(t).attr, '', 'no glow when off');
});

/* ======================================================= head tasks */
function visaTree() {
  fresh();
  const visa = M.newTask({ title: '485 Visa Application', listId: 'inbox' });
  const health = M.newTask({ title: 'Health checkup', parentId: visa });
  const book = M.newTask({ title: 'Book appointment', parentId: health });
  const lodge = M.newTask({ title: 'Lodge visa', parentId: visa });
  return { visa, health, book, lodge };
}

test('head tasks: subtasks nest any depth; ancestors and descendants', () => {
  const { visa, health, book, lodge } = visaTree();
  eq(M.children(visa).map(t => t.id).sort(), [health, lodge].sort());
  eq(M.descendants(visa).map(t => t.id).sort(), [health, book, lodge].sort());
  eq(M.ancestors(M.task(book)).map(t => t.title), ['485 Visa Application', 'Health checkup']);
  eq(M.subtaskCount(M.task(visa)), { done: 0, total: 3 });
});

test('head tasks: no loops, list moves carry subtasks along, subtasks inherit the list', () => {
  const { visa, health, book } = visaTree();
  assert(!M.canParent(visa, book), 'a task cannot go under its own subtask');
  M.updateTask(visa, { parentId: book });
  eq(M.task(visa).parentId, null, 'loop refused');
  store.update(s => { s.lists.push({ id: 'uni', name: 'Uni', icon: '🎓', color: '#4cc3ff', order: 1 }); });
  M.updateTask(visa, { listId: 'uni' });
  eq([M.task(health).listId, M.task(book).listId], ['uni', 'uni']);
  const extra = M.newTask({ title: 'Passport photos', parentId: visa });
  eq(M.task(extra).listId, 'uni', 'new subtask joins the head task’s list');
});

test('head tasks: progress rolls up; completing the tree; deleting removes the whole tree', () => {
  const { visa, health, book, lodge } = visaTree();
  M.toggleDone(book);
  eq(M.progress(M.task(visa)), 33, 'one of three done');
  M.completeTree(health);
  eq(M.task(health).status, 'done');
  eq(M.subtaskCount(M.task(visa)), { done: 2, total: 3 });
  M.completeTree(visa);
  eq([visa, lodge].map(id => M.task(id).status), ['done', 'done']);
  M.deleteTask(visa);
  eq(store.state.tasks.length, 0, 'whole tree deleted');
});

test('head tasks: removing just a parent (e.g. by sync) leaves its subtasks top-level', () => {
  const { visa, health, lodge } = visaTree();
  store.update(s => M.removeTaskIn(s, visa));
  eq([M.task(health).parentId, M.task(lodge).parentId], [null, null]);
});

test('head tasks: lists show subtasks under their head task; folding hides them', () => {
  const { visa, health, book, lodge } = visaTree();
  const other = M.newTask({ title: 'Other' });
  const order = [lodge, other, book, visa, health].map(M.task); // as sorted by the view
  eq(nest(order).map(x => [x.t.title, x.depth]), [['Other', 0], ['485 Visa Application', 0], ['Lodge visa', 1], ['Health checkup', 1], ['Book appointment', 2]]);
  M.updateTask(health, { collapsed: true });
  eq(nest([visa, health, book, lodge].map(M.task)).map(x => x.t.title), ['485 Visa Application', 'Health checkup', 'Lodge visa']);
  // a subtask whose head task isn't in this view shows on its own
  eq(nest([M.task(book)]).map(x => [x.t.title, x.depth]), [['Book appointment', 0]]);
});

/* ================================================================ diary */
test('diary: entries are all day without a time, timed otherwise, in order', () => {
  fresh();
  const d = today();
  M.saveDiary({ title: 'Gym', date: d, time: '18:00', end: '19:00' });
  M.saveDiary({ title: 'Helped a friend move', date: d });
  M.saveDiary({ title: 'Coffee', date: d, time: '09:30' });
  eq(M.diaryOn(d).map(e => e.title), ['Helped a friend move', 'Coffee', 'Gym']);
  const [allDay, coffee, gym] = M.diaryOn(d);
  eq(M.diarySpan(allDay).allDay, true);
  eq((M.diarySpan(coffee).end - M.diarySpan(coffee).start) / 6e4, 30, 'no end → 30 minutes');
  eq((M.diarySpan(gym).end - M.diarySpan(gym).start) / 6e4, 60);
  M.saveDiary({ id: gym.id, title: 'Gym (legs)' });
  eq(M.diaryOn(d).find(e => e.id === gym.id).title, 'Gym (legs)', 'edits keep the id');
  M.deleteDiary(gym.id);
  eq(M.diaryOn(d).length, 2);
});

test('diary: one-line entries understand times, ranges, past days and tags', () => {
  const now = new Date(2026, 11, 12, 20, 0); // Saturday 12 Dec 2026, evening
  const p = t => parseDiaryText(t, now);
  const span = t => { const r = p(t); return `${r.time}–${r.end}`; };
  eq(p('Gym 6-7pm'), { title: 'Gym', date: '2026-12-12', time: '18:00', end: '19:00', tags: [] });
  eq(span('Standup 9-10:30'), '09:00–10:30');
  eq(span('Lunch 11:30am-1pm'), '11:30–13:00');
  eq(span('Lecture 10-12pm'), '10:00–12:00', '10 to noon');
  eq(span('Shopping 11-1pm'), '11:00–13:00');
  eq(span('Study from 2 to 4'), '02:00–04:00', '"from" makes a plain range count');
  eq(p('Read 3-4 chapters').time, null, 'bare numbers are not times');
  const y = p('Coffee with Sam 3:30pm yesterday #social');
  eq([y.title, y.date, y.time, y.tags], ['Coffee with Sam', '2026-12-11', '15:30', ['social']]);
  eq(p('Called mum monday').date, '2026-12-07', 'weekdays look back');
  eq(p('Tidied up saturday').date, '2026-12-12', 'today’s weekday is today');
  eq(p('Swim last saturday').date, '2026-12-05');
  eq(p('Cinema 3 days ago').date, '2026-12-09');
  eq(p('Exam 20 dec').date, '2025-12-20', 'a date still to come this year means last year');
  eq(p('Sat with friends at the park').title, 'Sat with friends at the park', 'short weekday words stay in the title');
  eq(p('Read a book'), { title: 'Read a book', date: '2026-12-12', time: null, end: null, tags: [] }, 'no time → all day');
});

/* ======================================================== data & sync */
test('migrate: old data gains a diary, head-task links and the new settings', () => {
  const old = { version: 1, tasks: [{ id: 'a', title: 'Old task' }], settings: { theme: 'light' } };
  const s = migrate(old);
  eq([s.version, s.diary, s.tasks[0].parentId, s.settings.urgencyGlow, s.settings.showDiaryInCalendar, s.settings.theme], [2, [], null, true, true, 'light']);
});

test('merge: diary entries added on two devices both survive', () => {
  const base = { diary: [{ id: 'd1', date: '2026-12-10', title: 'A' }] };
  const local = { diary: [...base.diary, { id: 'd2', date: '2026-12-11', title: 'PC' }] };
  const remote = { diary: [{ ...base.diary[0], title: 'A (edited on phone)' }, { id: 'd3', date: '2026-12-11', title: 'Phone' }] };
  const m = merge3way(base, local, remote);
  eq(m.diary.map(e => e.id).sort(), ['d1', 'd2', 'd3']);
  eq(m.diary.find(e => e.id === 'd1').title, 'A (edited on phone)');
});

/* ============================================================ wallpaper */
test('zip: checksums and layout are standard', () => {
  eq(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const z = zipBytes([{ name: 'flowdeck/a.txt', data: 'hello' }, { name: 'flowdeck/b.txt', data: new Uint8Array([1, 2, 3]) }]);
  eq([...z.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04], 'starts with a local header');
  const end = new DataView(z.buffer, z.length - 22);
  eq([end.getUint32(0, true), end.getUint16(10, true)], [0x06054b50, 2], 'end record lists 2 files');
});

test('wallpaper: the bundled code runs on its own', async () => {
  const libs = await bundleLibs();
  assert(!/<\/script/i.test(libs), 'no closing script tags inside');
  const m = new Function(libs + '\nreturn __m;')();
  assert(typeof m.ics.expand === 'function' && typeof m.urgency.urgencyAt === 'function' && typeof m.util.dstr === 'function');
  const ev = { id: 'e', start: combine(today(), '09:00').toISOString(), end: combine(today(), '10:00').toISOString(), rrule: { freq: 'DAILY', interval: 1 } };
  const from = combine(today(), '00:00');
  eq(m.ics.expand(ev, from, new Date(from.getTime() + 3 * 864e5)).length, 3, 'repeating events expand');
});

test('wallpaper: trims old data and shows today, what’s pressing and the week', async () => {
  fresh();
  const d = today();
  M.newTask({ title: 'Submit thesis', due: d, dueTime: '23:59', priority: 4, createdAt: Date.now() - 864e5 });
  const old = M.newTask({ title: 'Long done' });
  store.update(s => { const t = s.tasks.find(x => x.id === old); t.status = 'done'; t.completedAt = Date.now() - 30 * 864e5; });
  M.saveEvent({ title: 'Lecture', calendarId: 'personal', start: combine(addDaysStr(d, 1), '10:00').toISOString(), end: combine(addDaysStr(d, 1), '11:00').toISOString(), important: true });
  M.saveEvent({ title: 'Ancient', calendarId: 'personal', start: combine(addDaysStr(d, -400), '10:00').toISOString(), end: combine(addDaysStr(d, -400), '11:00').toISOString() });
  M.saveDiary({ title: 'Went for a run', date: d });
  const snap = trimState(store.state);
  eq(snap.tasks.map(t => t.title), ['Submit thesis'], 'old completed tasks left out');
  eq(snap.events.map(e => e.title), ['Lecture'], 'far-past events left out');
  assert(!('ms' in snap) && !('g' in snap), 'no sync internals in the wallpaper');

  const html = wallpaperHTML({ libs: await bundleLibs(), config: { url: null, key: null, snapshotAt: Date.now() }, snapshot: snap });
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:-3000px;width:1600px;height:900px';
  const errors = [];
  document.body.append(frame);
  try {
    frame.srcdoc = html;
    await new Promise(r => frame.addEventListener('load', r, { once: true }));
    frame.contentWindow.addEventListener('error', e => errors.push(e.message));
    await new Promise(r => setTimeout(r, 120));
    const text = frame.contentDocument.querySelector('.wp')?.textContent || '';
    for (const s of ['Pressing', 'Submit thesis', 'Today', 'Went for a run', 'Up next']) assert(text.includes(s), `shows “${s}”: ${text.slice(0, 300)}`);
    assert(frame.contentDocument.querySelector('.pr[style*="--u"]'), 'pressing task has a glow');
    const week = [...frame.contentDocument.querySelectorAll('.wd')];
    eq(week.length, 7, 'seven days ahead');
    assert(week[1].classList.contains('imp'), 'tomorrow’s starred lecture marks the day as important');
    frame.contentWindow.wallpaperPropertyListener.applyUserProperties({ position: { value: 'left' }, schemecolor: { value: '1 0 0' }, scale: { value: 120 } });
    eq(frame.contentDocument.body.dataset.pos, 'left', 'Wallpaper Engine settings apply');
    eq(frame.contentDocument.documentElement.style.getPropertyValue('--accent-rgb'), '255,0,0');
    eq(errors, [], 'no errors in the wallpaper');
  } finally { frame.remove(); }
  const pj = projectJSON({ accent: '#ff0000' });
  eq([pj.type, pj.file, pj.general.properties.schemecolor.value], ['web', 'index.html', '1.000 0.000 0.000']);
});
