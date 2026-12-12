// Demo content so the first launch looks alive. Removable from Settings.
import { uid, today, addDaysStr, addDays, dstr, pdate } from './util.js';

export function seedDemo(s) {
  const T = today();
  const d = n => addDaysStr(T, n);
  const at = (n, hh, mm = 0) => { const x = addDays(pdate(T), n); x.setHours(hh, mm, 0, 0); return x.toISOString(); };
  const ago = (n, hh = 15) => { const x = addDays(pdate(T), -n); x.setHours(hh, Math.floor(Math.random() * 50), 0, 0); return x.getTime(); };

  s.meta.demo = true;
  s.lists.push(
    { id: 'work', name: 'Work', icon: '💼', color: '#4c8dff', order: 1 },
    { id: 'personal', name: 'Personal', icon: '🏡', color: '#2ed3a0', order: 2 },
    { id: 'study', name: 'Study', icon: '📚', color: '#ffb547', order: 3 },
    { id: 'project', name: 'Side project', icon: '🚀', color: '#b07cff', order: 4 },
  );

  let order = 0;
  const mk = p => {
    const t = {
      id: uid(), listId: 'inbox', title: '', notes: '', priority: 0, important: false, status: 'todo', myDay: null,
      due: null, dueTime: null, start: null, reminder: null, remindedAt: null, repeat: '', repeatInterval: 1,
      estimate: null, tracked: 0, timerStartedAt: null, steps: [], tags: [], dependsOn: [], progress: 0, when: '',
      createdAt: Date.now() - 864e5 * 6, updatedAt: Date.now(), completedAt: null, order: order++, ...p,
    };
    t.steps = t.steps.map(x => (typeof x === 'string' ? { id: uid(), title: x, done: false } : { id: uid(), ...x }));
    s.tasks.push(t);
    return t;
  };

  const deck = mk({ listId: 'work', title: 'Prepare Q1 roadmap deck', priority: 3, important: true, start: d(-2), due: d(3), estimate: 240, tracked: 5400, myDay: T, status: 'doing',
    steps: [{ title: 'Gather last quarter metrics', done: true }, { title: 'Draft the outline', done: true }, 'Design the slides', 'Rehearse with the team'], tags: ['planning'],
    when: 'After standup, at my desk with notifications off', notes: 'Focus on the 3 big bets. Keep it to 12 slides.' });
  mk({ listId: 'work', title: 'Review open pull requests', priority: 2, due: T, dueTime: '11:00', estimate: 45, myDay: T, repeat: 'weekdays', tags: ['code'] });
  mk({ listId: 'work', title: 'Reply to client about the contract', priority: 4, due: d(-1), estimate: 15, tags: ['email'] });
  mk({ listId: 'work', title: 'Update project budget sheet', priority: 2, start: d(1), due: d(5), estimate: 90 });
  mk({ listId: 'work', title: 'Team retrospective notes', priority: 1, due: d(4), estimate: 30 });
  const launch = mk({ listId: 'work', title: 'Launch v2 onboarding flow', priority: 3, start: d(4), due: d(14), estimate: 600, steps: ['Finalise copy', 'QA on mobile', 'Staged rollout', 'Monitor metrics'], tags: ['launch'] });
  launch.dependsOn = [deck.id];

  mk({ listId: 'personal', title: 'Book dentist appointment', priority: 2, due: d(2), estimate: 10 });
  mk({ listId: 'personal', title: 'Grocery run', priority: 1, due: T, myDay: T, estimate: 45, steps: ['Milk', 'Eggs', { title: 'Coffee beans', done: true }, 'Spinach'] });
  mk({ listId: 'personal', title: 'Pay electricity bill', priority: 3, due: d(6), repeat: 'monthly', estimate: 5 });
  mk({ listId: 'personal', title: 'Plan weekend hike', due: d(9), estimate: 60, tags: ['fun'] });

  const ch5 = mk({ listId: 'study', title: 'Finish chapter 5 — Algorithms', priority: 3, start: d(-4), due: d(2), estimate: 180, tracked: 6000, progress: 60, status: 'doing' });
  const probs = mk({ listId: 'study', title: 'Practice problem set 3', priority: 2, start: d(3), due: d(8), estimate: 120 });
  probs.dependsOn = [ch5.id];
  mk({ listId: 'study', title: 'Watch lecture 9', priority: 1, due: d(1), estimate: 75 });

  const landing = mk({ listId: 'project', title: 'Design landing page', priority: 2, start: d(0), due: d(6), estimate: 300, tags: ['design'] });
  const analytics = mk({ listId: 'project', title: 'Set up analytics', priority: 1, start: d(7), due: d(11), estimate: 120 });
  const blog = mk({ listId: 'project', title: 'Write launch blog post', priority: 2, start: d(10), due: d(16), estimate: 180, tags: ['writing'] });
  analytics.dependsOn = [landing.id];
  blog.dependsOn = [landing.id];
  mk({ listId: 'inbox', title: 'Try the command palette (Ctrl + K)', estimate: 2 });
  mk({ listId: 'inbox', title: 'Drag a task onto the calendar to time-block it', estimate: 5 });

  // Completed work (feeds charts and the estimate-accuracy insight)
  const doneList = [
    ['Fix login redirect bug', 'work', 60, 95, 1], ['Weekly status report', 'work', 30, 40, 1], ['Read research paper on caching', 'study', 90, 120, 2],
    ['Inbox zero', 'work', 20, 18, 2], ['Set up dev environment', 'project', 60, 110, 3], ['Call the bank', 'personal', 15, 12, 4],
    ['Draft newsletter', 'project', 45, 70, 4], ['Lecture 8 notes', 'study', 60, 65, 5], ['Renew gym membership', 'personal', 10, 8, 6],
    ['Sprint planning prep', 'work', 40, 55, 0],
  ];
  for (const [title, listId, est, mins, n] of doneList) {
    mk({ title, listId, estimate: est, tracked: mins * 60, status: 'done', completedAt: ago(n, 9 + (n * 3) % 8), priority: 1 + (n % 3) });
  }

  // Events
  const weekdays = { freq: 'WEEKLY', interval: 1, byday: ['MO', 'TU', 'WE', 'TH', 'FR'] };
  s.events.push(
    { id: uid(), calendarId: 'personal', title: 'Team standup', start: at(-21, 9, 30), end: at(-21, 9, 45), rrule: weekdays, location: 'Teams', reminder: 5, color: '#4c8dff' },
    { id: uid(), calendarId: 'personal', title: '1:1 with manager', start: at(1, 14, 0), end: at(1, 14, 30), rrule: { freq: 'WEEKLY', interval: 1 }, color: '#4c8dff' },
    { id: uid(), calendarId: 'personal', title: 'Gym', start: at(-14, 18, 0), end: at(-14, 19, 0), rrule: { freq: 'WEEKLY', interval: 1, byday: ['MO', 'WE', 'FR'] }, color: '#ff6b9a' },
    { id: uid(), calendarId: 'personal', title: 'Product review', start: at(1, 11, 0), end: at(1, 12, 0), location: 'Room 4B', color: '#ff9f43' },
    { id: uid(), calendarId: 'personal', title: 'Lunch with Sam', start: at(2, 12, 30), end: at(2, 13, 30), location: 'Café Nero' },
    { id: uid(), calendarId: 'blocks', title: deck.title, start: at(0, 13, 0), end: at(0, 15, 0), taskId: deck.id, color: '#4c8dff' },
    { id: uid(), calendarId: 'personal', title: 'Study group', start: at(3, 17, 0), end: at(3, 18, 30), color: '#ffb547' },
    { id: uid(), calendarId: 'personal', title: 'Design conference', start: d(8), end: d(9), allDay: true, color: '#b07cff' },
    { id: uid(), calendarId: 'personal', title: "Mum's birthday 🎂", start: d(12), end: d(12), allDay: true, rrule: { freq: 'YEARLY', interval: 1 }, color: '#ff6b9a' },
  );

  // Habits with history
  const habit = (name, icon, color, target, p) => {
    const log = {};
    for (let i = 1; i < 84; i++) if (Math.random() < p) log[dstr(addDays(new Date(), -i))] = 1;
    s.habits.push({ id: uid(), name, icon, color, target, log, createdAt: Date.now() - 84 * 864e5 });
  };
  habit('Drink 2L of water', '💧', '#4cc3ff', 7, 0.82);
  habit('Read 20 minutes', '📖', '#ffb547', 7, 0.7);
  habit('Exercise', '🏃', '#ff6b9a', 4, 0.55);
  habit('Meditate', '🧘', '#b07cff', 7, 0.6);
  habit('No phone after 10pm', '📵', '#2ed3a0', 7, 0.5);
  s.habits[0].log[T] = 1;

  // Focus history
  const taskIds = s.tasks.filter(t => t.status !== 'done').map(t => t.id);
  for (let n = 1; n <= 9; n++) {
    const count = 2 + Math.floor(Math.random() * 4);
    for (let k = 0; k < count; k++) {
      const hour = [9, 10, 11, 14, 15, 16][Math.floor(Math.random() * 6)];
      const st = addDays(pdate(T), -n); st.setHours(hour, Math.floor(Math.random() * 30));
      s.sessions.push({ id: uid(), start: st.getTime(), end: st.getTime() + 25 * 60000, minutes: 25, taskId: taskIds[k % taskIds.length], type: 'focus' });
    }
  }

  s.notes.push(
    { id: uid(), title: 'This week’s goals', body: '- [x] Ship the roadmap outline\n- [ ] Finish chapter 5\n- [ ] 3 gym sessions\n- [ ] Call grandma', color: '#7c5cff', pinned: true, createdAt: Date.now(), updatedAt: Date.now() },
    { id: uid(), title: 'Side project ideas', body: 'Habit-stacking reminders\nWeekly review template\nShare-a-timer with friends', color: '#2ed3a0', pinned: false, createdAt: Date.now(), updatedAt: Date.now() - 3600e3 },
    { id: uid(), title: 'Product review prep', body: 'Questions:\n• What did we learn from the beta?\n• Which metric moves first?\n• Risks for launch week', color: '#ff9f43', pinned: false, createdAt: Date.now(), updatedAt: Date.now() - 7200e3 },
  );
  s.scratch = 'Quick thoughts go here… they save automatically.';
  return s;
}

/** Removes demo content but keeps settings and anything you created yourself after launch. */
export function stripDemo(s) {
  s.lists = s.lists.filter(l => l.id === 'inbox');
  s.tasks = []; s.events = []; s.habits = []; s.notes = []; s.sessions = []; s.scratch = '';
  s.focus = { ...s.focus, taskId: null };
  s.meta.demo = false;
  return s;
}
