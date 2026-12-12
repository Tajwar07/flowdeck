// Tests for Microsoft 365 sync, run against FakeGraph. Open /tests.html.
// The store runs in memory only: nothing is saved to disk or to this browser.
import { store, blankState } from '../store.js';
import * as M from '../model.js';
import * as S from '../mssync.js';
import { zonedToDate, localZoneName } from '../ics.js';
import { dstr, addDays, addDaysStr, today, combine } from '../util.js';
import { AuthError } from '../msgraph.js';
import { FakeGraph } from './fakegraph.js';

export const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const assert = (c, msg) => { if (!c) throw new Error(msg || 'assertion failed'); };
const eq = (a, b, msg) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${msg || 'not equal'}\n  got:      ${x}\n  expected: ${y}`); };
const iso = (dayOffset, h, m = 0) => combine(addDaysStr(today(), dayOffset), `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`).toISOString();

/** Fresh in-memory app state + fake Graph, connected, with the main calendar and Tasks list synced. */
async function setup(opts = {}) {
  store.memoryOnly(blankState());
  const g = new FakeGraph(opts);
  store.update(s => { s.ms.enabled = true; s.ms.account = { username: 'test@example.com' }; });
  await S.runSync({ graph: g }); // loads the remote calendar / list names
  const calId = S.enableCalendar('cal-main');
  S.enableList('list-tasks');
  return { g, calId, cal: () => M.calendar(calId) };
}
const sync = (g, o = {}) => S.runSync({ graph: g, ...o });
const evs = calId => store.state.events.filter(e => e.calendarId === calId);
const inbox = () => store.state.tasks.filter(t => t.listId === 'inbox');
const writes = g => g.calls.filter(c => !c.startsWith('GET'));

/* ------------------------------------------------------------- mapping */
test('time zones: Windows names and UTC convert to the same instant', () => {
  eq(zonedToDate('2026-12-14T23:00:00.0000000', 'UTC').toISOString(), '2026-12-14T23:00:00.000Z');
  eq(zonedToDate('2026-12-15T10:00:00', 'AUS Eastern Standard Time').toISOString(), '2026-12-14T23:00:00.000Z', 'Sydney summer time is UTC+11');
  eq(zonedToDate('2026-07-15T10:00:00', 'Australia/Sydney').toISOString(), '2026-07-15T00:00:00.000Z', 'Sydney winter is UTC+10');
  assert(localZoneName(), 'has a local zone name');
});

test('fromGraphEvent: timed, all-day (exclusive end) and converted all-day', () => {
  const t = S.fromGraphEvent({ subject: ' Standup ', start: { dateTime: '2026-12-14T23:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-12-14T23:15:00.0000000', timeZone: 'UTC' }, isReminderOn: true, reminderMinutesBeforeStart: 5, location: { displayName: 'Teams' }, body: { contentType: 'html', content: '<html><body><p>Agenda</p><p>Item&nbsp;1</p></body></html>' } });
  eq([t.title, t.start, t.end, t.reminder, t.location], ['Standup', '2026-12-14T23:00:00.000Z', '2026-12-14T23:15:00.000Z', 5, 'Teams']);
  assert(t.notes.includes('Agenda') && !t.notes.includes('<'), 'html body turned into text');
  const a = S.fromGraphEvent({ subject: 'Trip', isAllDay: true, start: { dateTime: '2026-12-24T00:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-12-27T00:00:00.0000000', timeZone: 'UTC' } });
  eq([a.allDay, a.start, a.end], [true, '2026-12-24', '2026-12-26'], 'end becomes inclusive');
  const local = dstr(new Date(2026, 11, 25));
  const conv = S.fromGraphEvent({ isAllDay: true, start: { dateTime: new Date(2026, 11, 25).toISOString().slice(0, 19), timeZone: 'UTC' }, end: { dateTime: new Date(2026, 11, 26).toISOString().slice(0, 19), timeZone: 'UTC' } });
  eq([conv.start, conv.end], [local, local], 'all-day sent as a converted instant still lands on the right day');
});

test('toGraphEvent → fromGraphEvent round trip keeps every field', () => {
  const e = { title: 'Review', start: iso(2, 9, 30), end: iso(2, 10, 15), allDay: false, location: 'Room 4', notes: 'Bring notes', reminder: 10 };
  const body = S.toGraphEvent(e, S.EVENT_FIELDS, localZoneName());
  const back = S.fromGraphEvent({ ...body, start: { dateTime: zonedToDate(body.start.dateTime, body.start.timeZone).toISOString().slice(0, 19), timeZone: 'UTC' }, end: { dateTime: zonedToDate(body.end.dateTime, body.end.timeZone).toISOString().slice(0, 19), timeZone: 'UTC' } });
  eq(back, S.eventVals(e));
  const ad = S.toGraphEvent({ title: 'Holiday', allDay: true, start: '2026-12-25', end: '2026-12-26' });
  eq([ad.start.dateTime, ad.end.dateTime, ad.start.timeZone === ad.end.timeZone], ['2026-12-25T00:00:00', '2026-12-27T00:00:00', true]);
});

test('task dates: local midnight survives the trip through UTC', () => {
  const sent = S.toGraphTask({ title: 'x', due: '2026-12-20' }, ['due']).body.dueDateTime;
  const utc = zonedToDate(sent.dateTime, sent.timeZone).toISOString().slice(0, 19);
  eq(S.fromGraphTask({ title: 'x', dueDateTime: { dateTime: utc + '.0000000', timeZone: 'UTC' } }).vals.due, '2026-12-20');
  eq(S.fromGraphTask({ title: 'x', dueDateTime: { dateTime: '2026-12-20T00:00:00.0000000', timeZone: 'UTC' } }).vals.due, '2026-12-20', 'plain UTC midnight = a date');
});

test('repeat mapping both ways', () => {
  eq(S.repeatFrom({ pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] } }), { repeat: 'weekdays', interval: 1 });
  eq(S.repeatFrom({ pattern: { type: 'relativeMonthly', interval: 2, daysOfWeek: ['monday'] } }), { repeat: 'monthly', interval: 2 });
  eq(S.repeatFrom(null), { repeat: '', interval: 1 });
  const r = S.todoRecurrence('weekly', 2, '2026-12-16');
  eq([r.pattern.type, r.pattern.interval, r.pattern.daysOfWeek, r.range], ['weekly', 2, ['wednesday'], { type: 'noEnd', startDate: '2026-12-16' }]);
  const ev = S.eventRecurrence({ freq: 'WEEKLY', interval: 1, byday: ['MO', 'WE'], until: '20270131T000000Z' }, { start: iso(1, 9) }, 'UTC', 1);
  eq([ev.pattern.daysOfWeek, ev.pattern.firstDayOfWeek, ev.range.type, ev.range.endDate], [['monday', 'wednesday'], 'monday', 'endDate', '2027-01-31']);
});

test('merge3: different fields merge, same field → preferred side wins', () => {
  const base = { a: 1, b: 1, c: 1 };
  eq(S.merge3({ a: 2, b: 1, c: 1 }, base, { a: 1, b: 3, c: 1 }, ['a', 'b', 'c'], false), { out: { a: 2, b: 3, c: 1 }, conflicts: [] });
  eq(S.merge3({ a: 2, b: 1, c: 1 }, base, { a: 5, b: 1, c: 1 }, ['a', 'b', 'c'], true).out.a, 2);
  eq(S.merge3({ a: 2, b: 1, c: 1 }, base, { a: 5, b: 1, c: 1 }, ['a', 'b', 'c'], false), { out: { a: 5, b: 1, c: 1 }, conflicts: ['a'] });
});

/* ------------------------------------------------------------ calendar */
test('first sync imports Outlook events (skips cancelled and series masters)', async () => {
  const { g, calId } = await setup();
  g.addEvent('cal-main', { subject: 'Lecture', start: iso(1, 9), end: iso(1, 11), location: 'Hall A', reminder: 15 });
  g.addEvent('cal-main', { subject: 'Cancelled', start: iso(1, 12), end: iso(1, 13), isCancelled: true });
  g.addEvent('cal-main', { subject: 'Team meeting', start: iso(2, 14), end: iso(2, 15), isOrganizer: false, organizer: 'Dr Lee', joinUrl: 'https://teams.microsoft.com/l/meetup-join/x' });
  g.addEvent('cal-main', { subject: 'Exam week', start: addDaysStr(today(), 5), end: addDaysStr(today(), 8), allDay: true });
  g.addEvent('cal-main', { subject: 'Way past', start: iso(-90, 9), end: iso(-90, 10) });
  await sync(g);
  const list = evs(calId).map(e => e.title).sort();
  eq(list, ['Exam week', 'Lecture', 'Team meeting']);
  const meet = evs(calId).find(e => e.title === 'Team meeting');
  assert(meet.readonly && meet.ms.organizer === 'Dr Lee' && meet.ms.join.startsWith('https://teams'), 'invite is read-only with join link');
  const exam = evs(calId).find(e => e.title === 'Exam week');
  eq([exam.allDay, exam.start, exam.end], [true, addDaysStr(today(), 5), addDaysStr(today(), 7)]);
  eq(evs(calId).find(e => e.title === 'Lecture').location, 'Hall A');
  eq(writes(g), [], 'importing sends nothing back');
});

test('event created in Flowdeck goes to Outlook once, and settles (no update loop)', async () => {
  const { g, calId } = await setup();
  M.saveEvent({ calendarId: calId, title: 'Study group', start: iso(3, 17), end: iso(3, 18, 30), location: 'Library', notes: 'Chapter 5\r\n', reminder: 10 });
  await sync(g);
  eq(writes(g), ['POST /me/calendars/cal-main/events']);
  const remote = g.events.find(e => e.subject === 'Study group');
  assert(remote, 'created in Outlook');
  eq(zonedToDate(remote.start.dateTime, 'UTC').toISOString(), iso(3, 17), 'start time is right');
  const local = evs(calId).find(e => e.title === 'Study group');
  eq(local.ms.id, remote.id);
  eq(local.notes, 'Chapter 5', 'accepted Outlook’s trimmed notes');
  g.calls = [];
  await sync(g); await sync(g);
  eq(writes(g), [], 'second and third sync send nothing');
});

test('moving an event in Flowdeck patches only its time in Outlook', async () => {
  const { g, calId } = await setup();
  const r = g.addEvent('cal-main', { subject: 'Tutorial', start: iso(1, 9), end: iso(1, 10), notes: '<b>HTML body we must not overwrite</b>' });
  await sync(g);
  const e = evs(calId)[0];
  g.calls = [];
  M.saveEvent({ ...e, start: iso(1, 13), end: iso(1, 14) });
  await sync(g);
  eq(writes(g), ['PATCH /me/events/' + r.id]);
  eq(g.events[0].body.content, '<b>HTML body we must not overwrite</b>', 'notes untouched');
  eq(zonedToDate(g.events[0].start.dateTime, 'UTC').toISOString(), iso(1, 13));
  g.calls = [];
  await sync(g);
  eq(writes(g), [], 'settled');
});

test('edits in Outlook come into Flowdeck', async () => {
  const { g, calId } = await setup();
  const r = g.addEvent('cal-main', { subject: 'Gym', start: iso(1, 18), end: iso(1, 19) });
  await sync(g);
  g.editEvent(r.id, { subject: 'Gym (legs)', location: { displayName: 'Uni gym' } });
  await sync(g);
  const e = evs(calId)[0];
  eq([e.title, e.location], ['Gym (legs)', 'Uni gym']);
  eq(writes(g), []);
});

test('both sides edited different fields → both kept', async () => {
  const { g, calId } = await setup();
  const r = g.addEvent('cal-main', { subject: 'Meeting', start: iso(2, 10), end: iso(2, 11) });
  await sync(g);
  M.saveEvent({ ...evs(calId)[0], location: 'Room 9' });
  g.editEvent(r.id, { subject: 'Meeting with Sam' });
  await sync(g);
  const e = evs(calId)[0];
  eq([e.title, e.location], ['Meeting with Sam', 'Room 9']);
  eq([g.events[0].subject, g.events[0].location.displayName], ['Meeting with Sam', 'Room 9']);
});

test('both sides edited the same field → newer edit wins and it is logged', async () => {
  const { g, calId } = await setup();
  const r = g.addEvent('cal-main', { subject: 'Draft', start: iso(2, 10), end: iso(2, 11) });
  await sync(g);
  M.saveEvent({ ...evs(calId)[0], title: 'Local title' });
  await new Promise(res => setTimeout(res, 5));
  g.editEvent(r.id, { subject: 'Outlook title' }); // newer
  await sync(g);
  eq(evs(calId)[0].title, 'Outlook title');
  assert(store.state.ms.log.some(l => l.kind === 'conflict' && /Kept the Outlook version/.test(l.msg)), 'conflict logged');
});

test('deleting in Flowdeck deletes in Outlook; deleting in Outlook deletes here', async () => {
  const { g, calId } = await setup();
  const a = g.addEvent('cal-main', { subject: 'A', start: iso(1, 9), end: iso(1, 10) });
  const b = g.addEvent('cal-main', { subject: 'B', start: iso(1, 11), end: iso(1, 12) });
  await sync(g);
  M.deleteEvent(evs(calId).find(e => e.title === 'A').id);
  g.removeEvent(b.id);
  await sync(g);
  assert(!g.events.some(e => e.id === a.id), 'A deleted in Outlook');
  eq(evs(calId).length, 0, 'B removed here');
  eq(Object.keys(store.state.ms.index.events).length, 0, 'index clean');
});

test('deleted in Outlook but edited here → added back, not lost', async () => {
  const { g, calId } = await setup();
  const a = g.addEvent('cal-main', { subject: 'Keep me', start: iso(1, 9), end: iso(1, 10) });
  await sync(g);
  M.saveEvent({ ...evs(calId)[0], notes: 'important notes' });
  g.removeEvent(a.id);
  await sync(g);
  const again = g.events.find(e => e.subject === 'Keep me');
  assert(again && again.id !== a.id, 're-created in Outlook');
  eq(again.body.content, 'important notes');
});

test('a repeating event made in Flowdeck becomes an Outlook series', async () => {
  const { g, calId } = await setup();
  M.saveEvent({ calendarId: calId, title: 'Standup', start: iso(1, 9), end: iso(1, 9, 15), rrule: { freq: 'WEEKLY', interval: 1, byday: ['MO', 'TU', 'WE', 'TH', 'FR'] } });
  await sync(g);
  const master = g.events.find(e => e.type === 'seriesMaster');
  assert(master && master.recurrence.pattern.daysOfWeek.length === 5, 'series created with 5 weekdays');
  const local = evs(calId);
  assert(local.length >= 5 && local.every(e => e.ms?.master === master.id && !e.rrule), 'occurrences came back, linked to the series');
  // deleting the whole series sends one DELETE for the series
  g.calls = [];
  M.deleteOutlookSeries(master.id);
  await sync(g);
  eq(writes(g), ['DELETE /me/events/' + master.id]);
  eq(evs(calId).length, 0);
  eq(g.events.length, 0);
});

test('moving an event to a local calendar removes it from Outlook', async () => {
  const { g, calId } = await setup();
  g.addEvent('cal-main', { subject: 'Private', start: iso(1, 9), end: iso(1, 10) });
  await sync(g);
  M.saveEvent({ ...evs(calId)[0], calendarId: 'personal' });
  await sync(g);
  eq(g.events.length, 0);
  const e = store.state.events.find(x => x.title === 'Private');
  assert(e && e.calendarId === 'personal' && !e.ms, 'kept locally, unlinked');
});

test('an incomplete answer from Outlook never deletes anything', async () => {
  const { g, calId } = await setup({ pageSize: 1 });
  g.addEvent('cal-main', { subject: 'One', start: iso(1, 9), end: iso(1, 10) });
  g.addEvent('cal-main', { subject: 'Two', start: iso(1, 11), end: iso(1, 12) });
  g.addEvent('cal-main', { subject: 'Three', start: iso(1, 13), end: iso(1, 14) });
  await sync(g);
  eq(evs(calId).length, 3, 'all pages read');
  g.opts.calComplete = false; // from now on the server never finishes paging
  g.removeEvent(g.events[0].id);
  await sync(g);
  eq(evs(calId).length, 3, 'nothing removed when paging did not finish');
});

test('read-only calendars cannot receive new events', async () => {
  const { g } = await setup();
  const hol = S.enableCalendar('cal-hol');
  assert(!M.localCalendars().some(c => c.id === hol), 'not offered in the event editor');
  g.addEvent('cal-hol', { subject: 'Public holiday', start: addDaysStr(today(), 3), end: addDaysStr(today(), 4), allDay: true });
  await sync(g);
  const e = store.state.events.find(x => x.title === 'Public holiday');
  assert(e?.readonly, 'imported read-only');
});

test('all-day events sent as converted instants still land on the right day', async () => {
  const { g, calId } = await setup({ allDayAsInstant: true });
  g.addEvent('cal-main', { subject: 'Birthday', start: addDaysStr(today(), 4), end: addDaysStr(today(), 5), allDay: true });
  await sync(g);
  const e = evs(calId)[0];
  eq([e.start, e.end], [addDaysStr(today(), 4), addDaysStr(today(), 4)]);
  g.calls = [];
  await sync(g);
  eq(writes(g), [], 'no bogus update');
});

test('time zone name rejected by Outlook → falls back to UTC, same instant', async () => {
  const { g, calId } = await setup({ rejectZone: true });
  M.saveEvent({ calendarId: calId, title: 'Zone test', start: iso(2, 15), end: iso(2, 16) });
  await sync(g);
  const r = g.events.find(e => e.subject === 'Zone test');
  assert(r, 'created after retry');
  eq(zonedToDate(r.start.dateTime, 'UTC').toISOString(), iso(2, 15));
});

test('edit pushed to an event already deleted in Outlook → re-created (404 path)', async () => {
  const { g, calId } = await setup();
  const a = g.addEvent('cal-main', { subject: 'Ghost', start: iso(1, 9), end: iso(1, 10) });
  await sync(g);
  g.removeEvent(a.id);
  M.saveEvent({ ...evs(calId)[0], title: 'Ghost (edited)' });
  await sync(g, { pull: false }); // quick push-only sync, as after a local edit
  const again = g.events.find(e => e.subject === 'Ghost (edited)');
  assert(again && again.id !== a.id, 're-created');
  eq(evs(calId)[0].ms.id, again.id);
});

/* --------------------------------------------------------------- To Do */
test('first sync imports To Do tasks with steps; old completed ones stay out', async () => {
  const { g } = await setup();
  g.addTask('list-tasks', { title: 'Essay draft', due: addDaysStr(today(), 3), importance: 'high', steps: [['Outline', true], ['Write intro', false]] });
  g.addTask('list-tasks', { title: 'Done long ago', status: 'completed', completedAt: Date.now() - 90 * 864e5, lastModified: new Date(Date.now() - 90 * 864e5).toISOString() });
  g.addTask('list-tasks', { title: 'Done yesterday', status: 'completed', completedAt: Date.now() - 864e5 });
  g.addTask('list-flag', { title: 'Flagged email' });
  await sync(g);
  const titles = inbox().map(t => t.title).sort();
  eq(titles, ['Done yesterday', 'Essay draft']);
  const t = inbox().find(x => x.title === 'Essay draft');
  eq([t.due, t.important, t.steps.map(s => [s.title, s.done])], [addDaysStr(today(), 3), true, [['Outline', true], ['Write intro', false]]]);
  assert(M.isDone(inbox().find(x => x.title === 'Done yesterday')), 'completed state kept');
  eq(writes(g), []);
});

test('task created in Flowdeck (with steps) goes to To Do once', async () => {
  const { g } = await setup();
  const id = M.newTask({ title: 'Buy textbook', due: addDaysStr(today(), 2), important: true, notes: 'ISBN 123', steps: [{ id: 's1', title: 'Check library', done: false }] });
  await sync(g);
  const r = g.tasks.find(x => x.title === 'Buy textbook');
  assert(r, 'created');
  eq([r.importance, r.body.content, r.checklistItems.map(c => c.displayName)], ['high', 'ISBN 123', ['Check library']]);
  eq(M.task(id).ms.id, r.id);
  eq(M.task(id).due, addDaysStr(today(), 2), 'due date unchanged after the trip');
  g.calls = [];
  await sync(g); await sync(g);
  eq(writes(g), [], 'settled');
});

test('editing a task and ticking a step sends just those changes', async () => {
  const { g } = await setup();
  const r = g.addTask('list-tasks', { title: 'Lab report', steps: [['Results', false], ['Discussion', false]] });
  await sync(g);
  const t = inbox()[0];
  g.calls = [];
  M.updateTask(t.id, { title: 'Lab report 3', steps: t.steps.map((s, i) => ({ ...s, done: i === 0 })) });
  await sync(g);
  const w = writes(g);
  assert(w.includes(`PATCH /me/todo/lists/list-tasks/tasks/${r.id}`), 'task patched');
  assert(w.some(x => x.includes('/checklistItems/')), 'step patched');
  eq(w.length, 2, 'nothing else: ' + w.join(', '));
  eq([g.tasks[0].title, g.tasks[0].checklistItems.map(c => c.isChecked)], ['Lab report 3', [true, false]]);
  g.calls = [];
  await sync(g);
  eq(writes(g), [], 'settled');
});

test('changes made in To Do come in (title, star, steps, completion)', async () => {
  const { g } = await setup();
  const r = g.addTask('list-tasks', { title: 'Call landlord', steps: [['Find number', false]] });
  await sync(g);
  g.editTask(r.id, { title: 'Call landlord re lease', importance: 'high', checklistItems: [{ id: 'c9', displayName: 'Find number', isChecked: true }, { id: 'c10', displayName: 'Write questions', isChecked: false }] });
  await sync(g);
  let t = inbox()[0];
  eq([t.title, t.important, t.steps.map(s => [s.title, s.done])], ['Call landlord re lease', true, [['Find number', true], ['Write questions', false]]]);
  g.editTask(r.id, { status: 'completed', completedDateTime: { dateTime: new Date().toISOString().slice(0, 19), timeZone: 'UTC' } });
  await sync(g);
  t = inbox()[0];
  assert(M.isDone(t) && t.completedAt, 'completed here too');
  eq(writes(g), []);
});

test('deleting tasks: here → To Do, and To Do → here', async () => {
  const { g } = await setup();
  const a = g.addTask('list-tasks', { title: 'A' });
  const b = g.addTask('list-tasks', { title: 'B' });
  await sync(g);
  M.deleteTask(inbox().find(t => t.title === 'A').id);
  g.removeTask(b.id);
  await sync(g);
  assert(!g.tasks.some(t => t.id === a.id), 'A gone from To Do');
  eq(inbox().length, 0, 'B gone here');
});

test('same task on both sides at first sync is paired, not duplicated', async () => {
  store.memoryOnly(blankState());
  M.newTask({ title: 'Renew passport', due: addDaysStr(today(), 10) });
  const g = new FakeGraph();
  g.addTask('list-tasks', { title: 'renew passport', due: addDaysStr(today(), 10) });
  store.update(s => { s.ms.enabled = true; });
  await sync(g);
  S.enableList('list-tasks');
  await sync(g);
  eq(inbox().length, 1, 'one task here');
  eq(g.tasks.length, 1, 'one task in To Do');
});

test('repeating task completed here: To Do makes the next one, no duplicate', async () => {
  const { g } = await setup();
  const due = addDaysStr(today(), 1);
  g.addTask('list-tasks', { title: 'Water plants', due, recurrence: { pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday'], firstDayOfWeek: 'sunday' }, range: { type: 'noEnd', startDate: due } } });
  await sync(g);
  const t = inbox()[0];
  eq(t.repeat, 'weekly');
  const res = M.toggleDone(t.id);
  assert(res.syncNext && !res.next, 'did not create the next one locally');
  await sync(g); // sends completion; To Do creates the next
  await sync(g); // brings it in
  const open = inbox().filter(x => !M.isDone(x));
  eq(open.length, 1, 'exactly one next occurrence');
  eq(open[0].due, addDaysStr(due, 7));
  eq(g.tasks.filter(x => x.status !== 'completed').length, 1, 'one open in To Do too');
});

test('repeating task: if To Do does not create the next one, Flowdeck does (once)', async () => {
  const { g } = await setup({ spawnOnComplete: false });
  const due = addDaysStr(today(), 1);
  g.addTask('list-tasks', { title: 'Pay rent', due, recurrence: { pattern: { type: 'absoluteMonthly', interval: 1, dayOfMonth: 1 }, range: { type: 'noEnd', startDate: due } } });
  await sync(g);
  M.toggleDone(inbox()[0].id);
  for (let i = 0; i < 5; i++) await sync(g);
  eq(inbox().filter(x => !M.isDone(x)).length, 1, 'one next occurrence here');
  eq(g.tasks.filter(x => x.status !== 'completed').length, 1, 'and it was uploaded once');
});

test('a task given a repeat but no due date gets today as due date (To Do needs one)', async () => {
  const { g } = await setup();
  const id = M.newTask({ title: 'Journal', repeat: 'daily' });
  await sync(g);
  const r = g.tasks.find(x => x.title === 'Journal');
  assert(r?.recurrence && r.dueDateTime, 'created with recurrence and due date');
  eq(M.task(id).due, today());
  g.calls = [];
  await sync(g);
  eq(writes(g), [], 'settled');
});

test('moving a task between synced lists moves it in To Do', async () => {
  const { g } = await setup();
  g.lists.push({ id: 'list-uni', displayName: 'Uni', wellknownListName: 'none' });
  g.addTask('list-tasks', { title: 'Assignment 2' });
  await sync(g);
  S.enableList('list-uni');
  const uni = store.state.lists.find(l => l.ms?.id === 'list-uni');
  M.updateTask(inbox()[0].id, { listId: uni.id });
  await sync(g);
  eq(g.tasks.map(t => [t.title, t._list]), [['Assignment 2', 'list-uni']]);
});

test('adding a Flowdeck list to To Do creates it there with its tasks', async () => {
  const { g } = await setup();
  const lid = M.newList({ name: 'Side project' });
  M.newTask({ title: 'Landing page', listId: lid });
  await S.createRemoteList(lid, g);
  const remote = g.lists.find(l => l.displayName === 'Side project');
  assert(remote, 'list created in To Do');
  eq(store.state.lists.find(l => l.id === lid).ms.id, remote.id);
  eq(g.tasks.filter(t => t._list === remote.id).map(t => t.title), ['Landing page']);
});

test('a To Do list pairs with a Flowdeck list of the same name', async () => {
  const { g } = await setup();
  g.lists.push({ id: 'list-uni', displayName: 'Uni', wellknownListName: 'none' });
  const lid = M.newList({ name: 'uni' });
  await sync(g);
  S.enableList('list-uni');
  eq(store.state.lists.find(l => l.id === lid).ms?.id, 'list-uni');
});

test('delta expired (410) → full re-read, nothing duplicated', async () => {
  const { g } = await setup();
  g.addTask('list-tasks', { title: 'One' });
  await sync(g);
  const token = new URL(store.state.ms.lists['list-tasks'].delta).searchParams.get('$deltatoken');
  g.expiredTokens.add(token);
  g.addTask('list-tasks', { title: 'Two' });
  await sync(g);
  eq(inbox().map(t => t.title).sort(), ['One', 'Two']);
});

test('$expand ignored by the server → steps fetched per task', async () => {
  const { g } = await setup({ expand: false });
  g.addTask('list-tasks', { title: 'With steps', steps: [['a', false], ['b', true]] });
  await sync(g);
  eq(inbox()[0].steps.map(s => [s.title, s.done]), [['a', false], ['b', true]]);
  assert(g.calls.some(c => c.endsWith('/checklistItems')), 'fetched checklist separately');
});

/* ------------------------------------------------------------- safety */
test('more than 10 deletions at once wait for your OK', async () => {
  const { g } = await setup();
  for (let i = 0; i < 12; i++) g.addTask('list-tasks', { title: 'T' + i });
  await sync(g);
  for (const t of inbox()) M.deleteTask(t.id);
  await sync(g);
  eq(g.tasks.length, 12, 'nothing deleted yet');
  eq(store.state.ms.held?.count, 12);
  await S.resolveHeld(true, { graph: g });
  eq(g.tasks.length, 0, 'deleted after OK');
  eq(store.state.ms.held, null);
});

test('"keep them" brings held items back instead of deleting', async () => {
  const { g } = await setup();
  for (let i = 0; i < 11; i++) g.addTask('list-tasks', { title: 'K' + i });
  await sync(g);
  for (const t of inbox()) M.deleteTask(t.id);
  await sync(g);
  assert(store.state.ms.held, 'held');
  await S.resolveHeld(false, { graph: g });
  eq(g.tasks.length, 11, 'still in To Do');
  eq(inbox().length, 11, 'back in Flowdeck');
});

test('demo data blocks sync', async () => {
  const { g } = await setup();
  store.update(s => { s.meta.demo = true; });
  g.calls = [];
  const r = await sync(g);
  eq([r, g.calls.length], [null, 0]);
  assert(/demo/i.test(store.state.ms.error), 'explains why');
});

test('expired sign-in pauses sync and asks to reconnect', async () => {
  const { g } = await setup();
  g.failNext = new AuthError('reauth', 'Your Microsoft sign-in has expired.');
  await sync(g);
  assert(store.state.ms.needsReauth, 'flagged');
  g.calls = [];
  eq(await sync(g), null);
  eq(g.calls.length, 0, 'no calls while signed out');
});

test('deleting a synced list in Flowdeck does not delete it in To Do', async () => {
  const { g } = await setup();
  g.lists.push({ id: 'list-uni', displayName: 'Uni', wellknownListName: 'none' });
  g.addTask('list-uni', { title: 'Read chapter' });
  await sync(g);
  S.enableList('list-uni');
  await sync(g);
  const uni = store.state.lists.find(l => l.ms?.id === 'list-uni');
  M.deleteList(uni.id);
  await sync(g);
  eq(g.tasks.map(t => t.title), ['Read chapter'], 'still in To Do');
});

test('disconnecting removes Outlook calendars but keeps tasks', async () => {
  const { g, calId } = await setup();
  g.addEvent('cal-main', { subject: 'X', start: iso(1, 9), end: iso(1, 10) });
  g.addTask('list-tasks', { title: 'Keep this task' });
  await sync(g);
  await S.disconnect(); // runs against the test server, which has no sign-in to forget
  eq([M.calendar(calId), inbox().map(t => t.title), inbox()[0].ms, store.state.ms.enabled], [undefined, ['Keep this task'], undefined, false]);
});
