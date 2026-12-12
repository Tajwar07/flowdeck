// Tests for online sync (Apps Script backend + cloud.js) and Google Calendar sync.
// Everything runs in memory against simulations: nothing is saved anywhere.
import { store, blankState } from '../store.js';
import * as M from '../model.js';
import * as G from '../gsync.js';
import { merge3way } from '../merge.js';
import { setCloudTransport, setCloudConfig, connectCloud, disconnectCloud, cloudSync, cloud, CloudError, cloudConfig, updateKey } from '../cloud.js';
import { combine, today, addDaysStr } from '../util.js';
import { FakeGoogle, batchFor } from './fakegoogle.js';
import { loadGas } from './gassim.js';

export const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const assert = (c, msg) => { if (!c) throw new Error(msg || 'assertion failed'); };
const eq = (a, b, msg) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${msg || 'not equal'}\n  got:      ${x}\n  expected: ${y}`); };
const iso = (d, h, m = 0) => combine(addDaysStr(today(), d), `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`).toISOString();
const KEY = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4';
const URL_ = 'https://script.google.com/macros/s/AKfycbTESTtestTESTtestTESTtest1234/exec';
const PRIMARY = 'me@example.com';
const HOLIDAYS = 'en.australian#holiday@group.v.calendar.google.com';
const req = (sim, action, extra = {}, key = KEY) => sim.call(JSON.stringify({ key, action, ...extra }));
const writes = google => google.calls.filter(c => !c.startsWith('GET'));

/* ================================================================ merge */
test('merge: different fields on two devices both survive', () => {
  const base = { settings: { theme: 'dark', dayStart: 8 }, tasks: [{ id: 't1', title: 'A', due: null, steps: [{ id: 's1', title: 'x', done: false }] }] };
  const local = structuredClone(base); local.tasks[0].title = 'A (renamed)'; local.settings.theme = 'light';
  const remote = structuredClone(base); remote.tasks[0].due = '2026-12-20'; remote.tasks[0].steps[0].done = true; remote.settings.dayStart = 9;
  eq(merge3way(base, local, remote), { settings: { theme: 'light', dayStart: 9 }, tasks: [{ id: 't1', title: 'A (renamed)', due: '2026-12-20', steps: [{ id: 's1', title: 'x', done: true }] }] });
});

test('merge: adds on both sides kept; deletions respected; edited-vs-deleted kept', () => {
  const base = { tasks: [{ id: 'a', t: 1 }, { id: 'b', t: 1 }, { id: 'c', t: 1 }] };
  const local = { tasks: [{ id: 'a', t: 1 }, { id: 'c', t: 2 }, { id: 'l', t: 1 }] }; // deleted b, edited c, added l
  const remote = { tasks: [{ id: 'b', t: 1 }, { id: 'r', t: 1 }] };                  // deleted a and c, added r
  eq(merge3way(base, local, remote).tasks.map(x => x.id).sort(), ['c', 'l', 'r']);
});

test('merge: habit ticks from two phones add up; same value clash → this device wins', () => {
  const base = { habits: [{ id: 'h', log: { '2026-12-10': 1 } }], scratch: 'x' };
  const local = { habits: [{ id: 'h', log: { '2026-12-10': 1, '2026-12-11': 1 } }], scratch: 'mine' };
  const remote = { habits: [{ id: 'h', log: { '2026-12-10': 1, '2026-12-12': 1 } }], scratch: 'theirs' };
  const m = merge3way(base, local, remote);
  eq(Object.keys(m.habits[0].log).sort(), ['2026-12-10', '2026-12-11', '2026-12-12']);
  eq(m.scratch, 'mine');
});

/* ======================================================= backend script */
test('script: refuses wrong or missing keys', async () => {
  const sim = await loadGas({ key: KEY, google: new FakeGoogle() });
  eq(req(sim, 'ping', {}, 'nope').error, 'bad_key');
  const unset = await loadGas({ google: new FakeGoogle() }); // script pasted without a key
  eq(req(unset, 'ping').error, 'no_key');
  const ok = req(sim, 'ping');
  eq([ok.ok, ok.email], [true, 'test@example.com']);
  eq(JSON.parse(sim.gas.doGet().getContent()).app, 'flowdeck', 'GET only proves the address works');
});

test('script: save/load with clash detection and data checks', async () => {
  const sim = await loadGas({ key: KEY, google: new FakeGoogle() });
  eq(req(sim, 'load'), { rev: 0, data: null });
  const d1 = { tasks: [{ id: 't', title: 'one' }], meta: {} };
  eq(req(sim, 'save', { baseRev: 0, data: d1 }), { ok: true, rev: 1 });
  eq(req(sim, 'load').data.tasks[0].title, 'one');
  const clash = req(sim, 'save', { baseRev: 0, data: { tasks: [], meta: {} } });
  assert(clash.conflict && clash.rev === 1 && clash.data.tasks[0].title === 'one', 'stale save returns the current copy');
  eq(req(sim, 'save', { baseRev: 1, data: { hello: 1 } }).error, 'bad_data');
  eq(req(sim, 'head').rev, 1);
  const file = [...sim.drive.files.values()].find(f => f.name === 'Flowdeck data.json');
  const folder = [...sim.drive.files.values()].find(f => f.name === 'Flowdeck');
  assert(file && folder && file.parents[0] === folder.id, 'data file lives in the Flowdeck folder');
});

test('script: one dated backup a day, only the last 14 kept', async () => {
  const sim = await loadGas({ key: KEY, google: new FakeGoogle() });
  req(sim, 'save', { baseRev: 0, data: { tasks: [], meta: {} } });
  req(sim, 'save', { baseRev: 1, data: { tasks: [{ id: 'x' }], meta: {} } });
  req(sim, 'save', { baseRev: 2, data: { tasks: [{ id: 'y' }], meta: {} } });
  const backups = () => [...sim.drive.files.values()].filter(f => f.name.startsWith('Flowdeck backup'));
  eq(backups().length, 1, 'one backup for today');
  const folder = sim.props.get('folderId');
  for (let i = 1; i <= 16; i++) sim.drive.files.set('old' + i, { id: 'old' + i, name: `Flowdeck backup 2025-01-${String(i).padStart(2, '0')}.json`, parents: [folder], content: '{}', trashed: false });
  sim.props.delete('backupDay');
  req(sim, 'save', { baseRev: 3, data: { tasks: [], meta: {} } });
  eq(backups().length, 14, 'pruned to 14');
  assert(backups().some(f => f.name.includes(new Date().toISOString().slice(0, 10))), 'today’s backup kept');
});

test('script: data file deleted in Drive → starts a fresh one', async () => {
  const sim = await loadGas({ key: KEY, google: new FakeGoogle() });
  req(sim, 'save', { baseRev: 0, data: { tasks: [{ id: 'a' }], meta: {} } });
  sim.drive.files.delete(sim.props.get('dataId'));
  eq(req(sim, 'load').data, null);
  eq(req(sim, 'save', { baseRev: 1, data: { tasks: [{ id: 'b' }], meta: {} } }).rev, 2);
  eq(req(sim, 'load').data.tasks[0].id, 'b');
});

test('script: only one device syncs the calendar at a time', async () => {
  const sim = await loadGas({ key: KEY, google: new FakeGoogle() });
  assert(req(sim, 'lease', { device: 'laptop', ms: 60000 }).ok, 'laptop gets it');
  const phone = req(sim, 'lease', { device: 'phone', ms: 60000 });
  assert(!phone.ok && phone.holder === 'laptop', 'phone waits');
  assert(req(sim, 'lease', { device: 'laptop', ms: 60000 }).ok, 'holder can renew');
  req(sim, 'release', { device: 'laptop' });
  assert(req(sim, 'lease', { device: 'phone', ms: 60000 }).ok, 'phone after release');
});

test('script: passes only Google Calendar requests through', async () => {
  const google = new FakeGoogle();
  const sim = await loadGas({ key: KEY, google });
  const r = req(sim, 'api', { requests: [{ method: 'GET', url: 'https://www.googleapis.com/calendar/v3/users/me/calendarList' }] });
  eq([r.results[0].status, r.results[0].body.items.length], [200, 2]);
  const bad = req(sim, 'api', { requests: [{ method: 'GET', url: 'https://www.googleapis.com/drive/v3/files' }] });
  assert(bad.error === 'server' && /Only Google Calendar/.test(bad.message), 'Drive is not reachable through the proxy');
  eq(req(sim, 'api', { requests: Array(41).fill({ method: 'GET', url: 'https://www.googleapis.com/calendar/v3/users/me/calendarList' }) }).error, 'server', 'batch size limited');
});

test('script: fetches calendar links (webcal too)', async () => {
  const sim = await loadGas({ key: KEY, google: new FakeGoogle() });
  sim.feeds.set('https://outlook.office365.com/owa/calendar/x/calendar.ics', 'BEGIN:VCALENDAR\r\nEND:VCALENDAR');
  eq(req(sim, 'feed', { url: 'webcal://outlook.office365.com/owa/calendar/x/calendar.ics' }).text, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR');
  eq(req(sim, 'feed', { url: 'file:///etc/passwd' }).error, 'bad_url');
  eq(req(sim, 'feed', { url: 'https://example.com/missing.ics' }).error, 'http');
});

/* ======================================================== online sync */
async function cloudSetup(google = new FakeGoogle()) {
  const sim = await loadGas({ key: KEY, google });
  setCloudTransport(async (cfg, body) => sim.call(body));
  setCloudConfig(null);
  return sim;
}
function cloudDone() { G.stopGSync(); disconnectCloud(); setCloudTransport(null); }
const online = sim => req(sim, 'load').data;

test('first device uploads; a new device adopts the online copy', async () => {
  const sim = await cloudSetup();
  try {
    store.memoryOnly(blankState());
    M.newTask({ title: 'Laptop task' });
    await connectCloud(URL_, KEY);
    eq(online(sim).tasks.map(t => t.title), ['Laptop task']);
    // a brand-new phone
    setCloudConfig(null);
    store.memoryOnly(blankState());
    await connectCloud(URL_, KEY);
    eq(store.state.tasks.map(t => t.title), ['Laptop task'], 'phone got the laptop’s data');
    eq(online(sim).tasks.length, 1, 'nothing duplicated');
  } finally { cloudDone(); }
});

test('two devices edit at once → merged, nothing lost', async () => {
  const sim = await cloudSetup();
  try {
    store.memoryOnly(blankState());
    const id = M.newTask({ title: 'Essay' });
    await connectCloud(URL_, KEY);
    // the other device renames it and saves first
    const cur = req(sim, 'load');
    cur.data.tasks[0].title = 'Essay final';
    eq(req(sim, 'save', { baseRev: cur.rev, data: cur.data }).ok, true);
    // this device adds notes at the same time
    M.updateTask(id, { notes: 'Check references' });
    await cloudSync();
    const t = online(sim).tasks[0];
    eq([t.title, t.notes], ['Essay final', 'Check references']);
    eq([M.task(id).title, M.task(id).notes], ['Essay final', 'Check references'], 'this device has both too');
  } finally { cloudDone(); }
});

test('offline: changes stay on the device and go up later', async () => {
  const sim = await cloudSetup();
  try {
    store.memoryOnly(blankState());
    await connectCloud(URL_, KEY);
    setCloudTransport(async () => { throw new CloudError('offline', 'You’re offline.'); });
    M.newTask({ title: 'Written on the train' });
    await cloudSync();
    eq(cloud.status, 'offline');
    assert(M.S().tasks.some(t => t.title === 'Written on the train'), 'kept locally');
    setCloudTransport(async (cfg, body) => sim.call(body));
    await cloudSync();
    eq(cloud.status, 'idle');
    assert(online(sim).tasks.some(t => t.title === 'Written on the train'), 'uploaded when back online');
  } finally { cloudDone(); }
});

test('connect rejects the test (/dev) address and wrong keys', async () => {
  await cloudSetup();
  try {
    store.memoryOnly(blankState());
    let e1 = null, e2 = null;
    try { await connectCloud(URL_.replace('/exec', '/dev'), KEY); } catch (e) { e1 = e; }
    try { await connectCloud(URL_, 'wrong-key'); } catch (e) { e2 = e; }
    assert(e1 && /\/exec/.test(e1.message), '/dev rejected with a hint');
    assert(e2 && e2.code === 'bad_key', 'wrong key rejected');
  } finally { cloudDone(); }
});

test('change key: old links stop working, nothing is lost, other devices re-key', async () => {
  const KEY2 = 'f'.repeat(16) + 'e'.repeat(16) + 'd'.repeat(16);
  let sim = await cloudSetup();
  const viaSim = () => setCloudTransport(async (cfg, body) => sim.call(body));
  try {
    store.memoryOnly(blankState());
    const id = M.newTask({ title: 'Before the change' });
    await connectCloud(URL_, KEY);
    // script not updated yet: switching is refused and the device keeps its old key
    let early = null;
    try { await updateKey(KEY2); } catch (e) { early = e; }
    assert(early?.code === 'bad_key' && /New version/.test(early.message), 'explains what to do');
    eq(cloudConfig().key, KEY, 'still on the old key');
    // edited while the user updates the script
    M.updateTask(id, { notes: 'written meanwhile' });
    // user pastes the new script and deploys a new version: same storage, new key
    sim = await loadGas({ key: KEY2, from: sim });
    viaSim();
    await cloudSync();
    eq(cloud.errorCode, 'bad_key', 'old key is now refused');
    await updateKey(KEY2);
    eq([cloudConfig().key, cloud.status], [KEY2, 'idle']);
    eq(req(sim, 'load', {}, KEY2).data.tasks[0].notes, 'written meanwhile', 'the change made in between reached the cloud');
    eq(req(sim, 'load', {}, KEY).error, 'bad_key', 'anyone with an old link is locked out');
    eq(req(sim, 'load', {}, KEY2).data.tasks[0].title, 'Before the change', 'data untouched');
  } finally { cloudDone(); }
});

/* ===================================================== Google Calendar */
async function gsetup(opts) {
  setCloudConfig(null);
  store.memoryOnly(blankState());
  const google = new FakeGoogle(opts);
  const client = G.clientFrom(batchFor(google));
  await G.enableGoogle(client);
  const calId = store.state.calendars.find(c => c.type === 'google' && c.gId === PRIMARY).id;
  return { google, client, calId };
}
const gsync = (client, o = {}) => G.runGSync({ client, cloud: false, ...o });
const evs = calId => store.state.events.filter(e => e.calendarId === calId);

test('google: task reminders go to their own calendar, follow the tasks, and leave when turned off', async () => {
  const { google, client } = await gsetup();
  const soon = Date.now() + 2 * 36e5, min = ms => Math.round(ms / 6e4) * 6e4;
  const a = M.newTask({ title: 'Book Bupa appointment', reminder: soon });
  const b = M.newTask({ title: 'Lodge visa', reminder: soon + 864e5, due: addDaysStr(today(), 2), dueTime: '15:00' });
  M.newTask({ title: 'No reminder' });
  M.newTask({ title: 'Long gone', reminder: Date.now() - 3 * 864e5 });
  assert(!G.remindersPending(), 'off: nothing to send');
  store.update(s => { s.g.rem.on = true; });
  assert(G.remindersPending(), 'on: waiting to be sent');
  await gsync(client);
  const cal = store.state.g.rem.cal;
  assert(cal && google.calendars.some(c => c.id === cal && c.summary === G.REMINDER_CAL), 'its own calendar was made');
  let list = google.eventsIn(cal);
  eq(list.map(e => e.summary).sort(), ['⏰ Book Bupa appointment', '⏰ Lodge visa'], 'only upcoming reminders');
  const ev = list.find(e => e.summary.includes('Bupa'));
  eq([Date.parse(ev.start.dateTime), ev.reminders, ev.transparency], [min(soon), { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }] }, 'transparent']);
  assert(list.find(e => e.summary.includes('Lodge')).description.includes(`due ${addDaysStr(today(), 2)} at 15:00`), 'mentions the due date');
  assert(!G.remindersPending(), 'in step after the round');
  assert(!store.state.events.some(e => e.title.startsWith('⏰')), 'reminders are not pulled back in as events');
  assert(!store.state.calendars.some(c => c.gId === cal), 'the reminders calendar is not synced as a calendar');
  const w = writes(google).length;
  await gsync(client);
  eq(writes(google).length, w, 'nothing sent when nothing changed');

  M.updateTask(a, { reminder: soon + 36e5, title: 'Book Bupa (urgent)' });
  M.toggleDone(b);
  await gsync(client);
  list = google.eventsIn(cal);
  eq(list.map(e => [e.summary, Date.parse(e.start.dateTime)]), [['⏰ Book Bupa (urgent)', min(soon + 36e5)]], 'moved, renamed, and the done task’s reminder removed');

  google.remove(list[0].id); // deleted by hand in Google
  M.updateTask(a, { reminder: soon + 2 * 36e5 });
  await gsync(client);
  eq(google.eventsIn(cal).length, 1, 'put back');

  google.removeCalendar(cal); // the whole calendar deleted in Google
  await gsync(client);
  const cal2 = store.state.g.rem.cal;
  assert(cal2 && cal2 !== cal && google.eventsIn(cal2).length === 1, 'calendar made again, with the reminder');
  eq(google.calendars.filter(c => c.summary === G.REMINDER_CAL).length, 1, 'never two reminders calendars');

  store.update(s => { s.g.rem.on = false; });
  await gsync(client);
  eq([google.eventsIn(cal2).length, store.state.g.rem.map], [0, {}], 'turned off: reminders removed from Google');
});

test('google mapping: timed, all-day (exclusive end), default reminder, html notes', () => {
  const t = G.fromGoogleEvent({ summary: 'Lecture', start: { dateTime: '2026-12-15T10:00:00+11:00' }, end: { dateTime: '2026-12-15T12:00:00+11:00' }, reminders: { useDefault: true }, description: 'Room <b>157</b><br>Bring laptop' }, 10);
  eq([t.start, t.end, t.reminder], ['2026-12-14T23:00:00.000Z', '2026-12-15T01:00:00.000Z', 10]);
  assert(t.notes.includes('Room 157') && t.notes.includes('\nBring laptop'), 'html description → text');
  const a = G.fromGoogleEvent({ summary: 'Trip', start: { date: '2026-12-24' }, end: { date: '2026-12-27' }, reminders: { useDefault: false, overrides: [{ method: 'email', minutes: 60 }, { method: 'popup', minutes: 30 }] } });
  eq([a.allDay, a.start, a.end, a.reminder], [true, '2026-12-24', '2026-12-26', 30]);
  eq(G.googleRecurrence({ freq: 'WEEKLY', interval: 2, byday: ['MO', 'WE'], until: '2027-03-01' }, { allDay: false }), ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270301T235959Z']);
});

test('google: first sync imports events; invites, birthdays and read-only calendars stay read-only', async () => {
  const { google, client, calId } = await gsetup();
  google.add(PRIMARY, { summary: 'COMP2123 lecture', start: iso(1, 10), end: iso(1, 12), location: 'Carslaw 157' });
  google.add(PRIMARY, { summary: 'Project sync', start: iso(2, 11), end: iso(2, 11, 30), organizer: 'lee@uni.edu', organizerName: 'Dr Lee', meet: 'https://meet.google.com/abc-defg-hij' });
  google.add(PRIMARY, { summary: 'Sam’s birthday', start: addDaysStr(today(), 3), end: addDaysStr(today(), 4), allDay: true, eventType: 'birthday' });
  google.add(PRIMARY, { summary: 'Cancelled thing', start: iso(1, 15), end: iso(1, 16), status: 'cancelled' });
  google.add(HOLIDAYS, { summary: 'Christmas Day', start: '2026-12-25', end: '2026-12-26', allDay: true });
  const hol = G.enableCalendar(HOLIDAYS);
  await gsync(client);
  eq(evs(calId).map(e => e.title).sort(), ['COMP2123 lecture', 'Project sync', 'Sam’s birthday']);
  const meet = evs(calId).find(e => e.title === 'Project sync');
  assert(meet.readonly && meet.g.organizer === 'Dr Lee' && meet.g.join.startsWith('https://meet.google.com'), 'invite read-only, with Meet link');
  assert(evs(calId).find(e => e.title === 'Sam’s birthday').readonly, 'birthday read-only');
  eq(evs(calId).find(e => e.title === 'COMP2123 lecture').reminder, 10, 'calendar default reminder');
  assert(evs(hol).every(e => e.readonly) && evs(hol).length === 1, 'holiday calendar read-only');
  assert(!M.localCalendars().some(c => c.id === hol), 'not offered for new events');
  eq(writes(google), []);
});

test('google: event created in Flowdeck goes up once and settles', async () => {
  const { google, client, calId } = await gsetup();
  M.saveEvent({ calendarId: calId, title: 'Study group', start: iso(3, 17), end: iso(3, 18, 30), location: 'Fisher', notes: 'Ch. 5', reminder: 15 });
  await gsync(client);
  eq(writes(google).length, 1);
  const r = google.events.find(e => e.summary === 'Study group');
  eq([r.start.dateTime, r.location, r.description, r.reminders], [iso(3, 17), 'Fisher', 'Ch. 5', { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }]);
  assert(r.start.timeZone, 'time zone sent');
  google.calls = [];
  await gsync(client); await gsync(client);
  eq(writes(google), [], 'settled');
});

test('google: moving an event patches only its time (description kept)', async () => {
  const { google, client, calId } = await gsetup();
  const r = google.add(PRIMARY, { summary: 'Tutorial', start: iso(1, 9), end: iso(1, 10), description: '<a href="https://x">Zoom link</a>' });
  await gsync(client);
  google.calls = [];
  M.saveEvent({ ...evs(calId)[0], start: iso(1, 13), end: iso(1, 14) });
  await gsync(client);
  eq(writes(google), [`PATCH /calendars/${encodeURIComponent(PRIMARY)}/events/${r.id}`]);
  eq([r.start.dateTime, r.description], [iso(1, 13), '<a href="https://x">Zoom link</a>']);
  google.calls = [];
  await gsync(client);
  eq(writes(google), [], 'settled');
});

test('google: switching to all-day and back works', async () => {
  const { google, client, calId } = await gsetup();
  const r = google.add(PRIMARY, { summary: 'Conference', start: iso(4, 9), end: iso(4, 17) });
  await gsync(client);
  const d = addDaysStr(today(), 4);
  M.saveEvent({ ...evs(calId)[0], allDay: true, start: d, end: d });
  await gsync(client);
  eq(r.start, { date: d });
  M.saveEvent({ ...evs(calId)[0], allDay: false, start: iso(4, 9), end: iso(4, 10) });
  await gsync(client);
  eq(r.start.dateTime, iso(4, 9));
  google.calls = [];
  await gsync(client);
  eq(writes(google), [], 'settled');
});

test('google: edits from Google come in; different fields on both sides merge', async () => {
  const { google, client, calId } = await gsetup();
  const r = google.add(PRIMARY, { summary: 'Gym', start: iso(1, 18), end: iso(1, 19) });
  await gsync(client);
  M.saveEvent({ ...evs(calId)[0], location: 'Uni gym' });
  google.edit(r.id, { summary: 'Gym (legs)' });
  await gsync(client);
  eq([evs(calId)[0].title, evs(calId)[0].location], ['Gym (legs)', 'Uni gym']);
  eq([r.summary, r.location], ['Gym (legs)', 'Uni gym']);
});

test('google: deletions both ways; deleted-in-Google but edited here comes back', async () => {
  const { google, client, calId } = await gsetup();
  const a = google.add(PRIMARY, { summary: 'A', start: iso(1, 9), end: iso(1, 10) });
  const b = google.add(PRIMARY, { summary: 'B', start: iso(1, 11), end: iso(1, 12) });
  const c = google.add(PRIMARY, { summary: 'C', start: iso(1, 13), end: iso(1, 14) });
  await gsync(client);
  M.deleteEvent(evs(calId).find(e => e.title === 'A').id);
  google.remove(b.id);
  google.remove(c.id);
  M.saveEvent({ ...evs(calId).find(e => e.title === 'C'), notes: 'keep me' });
  await gsync(client);
  assert(!google.events.some(e => e.id === a.id), 'A deleted in Google');
  eq(evs(calId).map(e => e.title), ['C'], 'B removed here, C kept');
  assert(google.events.some(e => e.summary === 'C' && e.description === 'keep me'), 'C re-created in Google');
});

test('google: pushing to an event already deleted (410) re-creates it', async () => {
  const { google, client, calId } = await gsetup();
  const a = google.add(PRIMARY, { summary: 'Ghost', start: iso(1, 9), end: iso(1, 10) });
  await gsync(client);
  google.remove(a.id);
  M.saveEvent({ ...evs(calId)[0], title: 'Ghost (edited)' });
  await gsync(client, { pull: false });
  const again = google.events.find(e => e.summary === 'Ghost (edited)');
  assert(again && again.id !== a.id, 're-created');
});

test('google: repeating event made here becomes a Google series; deleting the series is one call', async () => {
  const { google, client, calId } = await gsetup();
  M.saveEvent({ calendarId: calId, title: 'Standup', start: iso(1, 9), end: iso(1, 9, 15), rrule: { freq: 'WEEKLY', interval: 1, byday: ['MO', 'TU', 'WE', 'TH', 'FR'] } });
  await gsync(client);
  const master = google.events.find(e => e.recurrence);
  eq(master.recurrence, ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR']);
  const local = evs(calId);
  assert(local.length >= 5 && local.every(e => e.g?.master === master.id && !e.rrule), 'occurrences linked to the series');
  google.calls = [];
  M.deleteGoogleSeries(PRIMARY, master.id);
  await gsync(client);
  eq(writes(google), [`DELETE /calendars/${encodeURIComponent(PRIMARY)}/events/${master.id}`]);
  eq([evs(calId).length, google.events.length], [0, 0]);
});

test('google: long calendars are read page by page', async () => {
  const { google, client, calId } = await gsetup({ pageSize: 2 });
  for (let i = 0; i < 5; i++) google.add(PRIMARY, { summary: 'E' + i, start: iso(1, 8 + i), end: iso(1, 9 + i) });
  await gsync(client);
  eq(evs(calId).length, 5);
});

test('google: moving an event to a local calendar removes it from Google', async () => {
  const { google, client, calId } = await gsetup();
  google.add(PRIMARY, { summary: 'Private', start: iso(1, 9), end: iso(1, 10) });
  await gsync(client);
  M.saveEvent({ ...evs(calId)[0], calendarId: 'personal' });
  await gsync(client);
  eq(google.events.length, 0);
  assert(store.state.events.some(e => e.title === 'Private' && e.calendarId === 'personal' && !e.g), 'kept here, unlinked');
});

test('google: more than 10 deletions wait for your OK', async () => {
  const { google, client, calId } = await gsetup();
  for (let i = 0; i < 11; i++) google.add(PRIMARY, { summary: 'X' + i, start: iso(2, 8), end: iso(2, 9) });
  await gsync(client);
  for (const e of evs(calId)) M.deleteEvent(e.id);
  await gsync(client);
  eq([google.events.length, store.state.g.held?.count], [11, 11]);
  await G.resolveHeld(true, { client, cloud: false });
  eq(google.events.length, 0);
});

/* ============================================================ end to end */
test('end to end: app → your script → Drive and Google Calendar, two devices', async () => {
  const google = new FakeGoogle();
  const sim = await cloudSetup(google);
  try {
    google.add(PRIMARY, { summary: 'Lecture', start: iso(1, 10), end: iso(1, 12) });
    store.memoryOnly(blankState());
    await connectCloud(URL_, KEY);
    await G.enableGoogle();       // the real client: through the script
    await G.runGSync();           // with the lease and online sync around it
    const calId = store.state.calendars.find(c => c.type === 'google').id;
    eq(evs(calId).map(e => e.title), ['Lecture']);
    M.saveEvent({ calendarId: calId, title: 'Added on laptop', start: iso(2, 9), end: iso(2, 10) });
    await G.runGSync();
    assert(google.events.some(e => e.summary === 'Added on laptop'), 'reached Google Calendar');
    const saved = online(sim);
    assert(saved.events.some(e => e.title === 'Added on laptop' && e.g?.id), 'saved online, linked');
    eq(sim.props.get('lease'), undefined, 'lease released');
    // the phone joins and syncs: no duplicates anywhere
    setCloudConfig(null);
    store.memoryOnly(blankState());
    await connectCloud(URL_, KEY);
    await G.runGSync();
    eq(google.events.filter(e => e.summary === 'Added on laptop').length, 1, 'one copy in Google');
    eq(store.state.events.filter(e => e.title === 'Added on laptop').length, 1, 'one copy on the phone');
  } finally { cloudDone(); }
});
