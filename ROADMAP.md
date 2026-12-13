# Flowdeck roadmap

This plan covers four things:
- Where Flowdeck is now.
- The research behind its features.
- What to build next, in order.
- How you can help speed it up.

Sizes are rough: **S** is one session, **M** is a few sessions, **L** is a larger piece of work.

---

## 1. Where it stands (v1)

Done and tested in a browser:

- **Tasks:**
  - Smart lists, custom lists, and a natural-language quick add.
  - Priorities, status, start and due dates, times, reminders, repeats, steps.
  - Estimates with a per-task timer, progress, tags, dependencies, and an if-then "When & where" plan.
  - List, Board and Eisenhower matrix views.
- **Calendar:**
  - Day, work week, week, month and agenda views.
  - Drag to create, move and resize events; recurring events; time-blocking tasks.
  - Read-only Outlook, Google and iCloud subscriptions (ICS); .ics import and export.
- **Timeline:** a Gantt chart with drag to reschedule or resize, dependency arrows with conflict warnings, and a tray of unscheduled tasks.
- **Dashboard:** customisable widgets, including a two-week Gantt summary, agenda with free time, priority matrix, 14-day chart, deadlines, habits, insights and a scratchpad.
- **Plan my day:** review what slipped, choose tasks against your real capacity, then time-block automatically.
- **Focus:** Pomodoro and Flowtime timers, ambient noise, a daily goal and a session log.
- **Habits:** streaks and a heatmap.
- **Notes:** checklists, with a "make tasks" button.
- **Everywhere:**
  - The Ctrl K command palette and keyboard shortcuts.
  - Dark, light and system themes, accent colours, and a reduced-motion mode.
  - Sounds, confetti, desktop notifications, and daily backups.

---

## 2. Research behind the features

Each feature below has a reason behind it. The last column says how to push each idea further.

| Idea | What the evidence says | In Flowdeck now | Next step |
| --- | --- | --- | --- |
| **Implementation intentions** ("When X happens, I will do Y at Z") | One of the best-supported follow-through techniques in behavioural science. Concrete if-then plans make people more likely to act on goals they already hold. | A **When & where** field on every task, with an explanation in a tooltip | Prompt for it on high-priority tasks that have been postponed twice. Show it in the reminder notification. |
| **Planning fallacy** (we underestimate how long things take, even when we know past tasks overran) | Predictions are systematically optimistic. In one study, forming implementation intentions helped people finish closer to the time they predicted (Koole & Van't Spijker, 2000). | The task timer compares actual time against your estimates. A personal **estimate factor** (for example 1.3×) pads the capacity in Plan my day, and the dashboard shows it. | Separate factors per list or tag (for example, "coding takes 1.6×, email 1.0×"). Suggest an estimate when you add a task. |
| **Structured breaks** (Pomodoro and Flowtime) | Studies that compare fixed and self-regulated breaks find that planned breaks keep fatigue and mood in check during long study or work sessions. Flowtime-style breaks, which scale with the work, are a popular middle ground. | Both modes, with auto-start options, a long break every N rounds, and a daily focus goal | "Break suggestions" (stand, water, eyes). Detect when you skip breaks and gently nudge. |
| **Time-blocking** (give tasks a slot, not just a due date) | Widely used by knowledge workers. Turns a to-do list into a realistic day and exposes overcommitment early. | Drag tasks onto the calendar, auto time-block in Plan my day, and free gaps shown on the dashboard | Protected recurring focus blocks. Auto-reschedule a block you overran. |
| **Eisenhower matrix** (urgent vs important) | A classic prioritisation lens that separates what feels pressing from what matters | A matrix view for any list, plus a dashboard widget | Suggest delegating or deleting tasks that sit in "Eliminate" for 2+ weeks. |
| **Eat the frog / energy management** | Do the hardest task while your energy is highest | Dashboard insights suggest a "frog" before 1 pm and show your best focus hour, based on your own sessions | Energy tags (high, low) on tasks. The scheduler puts high-energy tasks in your best hours. |
| **Capture everything** (GTD's "open loops") | Writing down unfinished items frees attention. You trust the system, not your memory. | Quick add everywhere (N, Ctrl K), a scratchpad, notes | A global hotkey outside the app (Phase 2). A weekly review that empties the inbox (Phase 3). |
| **Habit formation** | Habits form gradually. In a well-known study it took about two months on average, with a wide range (Lally et al., 2010). Missing a single day did not derail it. | Streaks, a heatmap and "N times a week" habits | Show "consistency %" alongside streaks, so one missed day doesn't feel like failure. Add habit stacking ("after coffee → read"). |
| **Progress and small wins** | Visible progress keeps motivation up | Progress ring, top 3, celebrations, a 14-day chart | A weekly recap card (done, focus hours, streaks) on Monday mornings |

---

## 3. What to build next

### Phase 1: sync and phone access (done)

**Built and tested** (68 automated tests in `app/tests.html`, against simulations of Microsoft Graph, Google Calendar, Google Drive and Apps Script):

| Part | Status |
| --- | --- |
| **Online sync** | Your data lives in your Google Drive through your own Apps Script (`app/backend/Code.gs`). Every device keeps a full copy and works offline. Changes merge field by field when devices meet. |
| **Hosting** | GitHub Pages (`.github/workflows/pages.yml`). Installable on iPhone from Safari via **Add to Home Screen**, with offline support. |
| **Google Calendar** | Two-way, through the script. Pull before push, field-by-field merge, big deletions held for your OK, and one device syncing at a time so nothing is duplicated. |
| **Calendar links** | Outlook or any ICS link refreshes online too: the script fetches it. |
| **Microsoft 365** | Two-way Outlook calendar and To Do sync. Local version only; it needs your own Microsoft app registration, and university and work accounts often block it. |

**Not yet verified against the real services.** The first real connection is the real test, and small fixes may follow.

**iPhone (done):** **Add your iPhone** shows a QR code. Safari then guides the Home Screen install and hands over the link by copy and paste, because iPhone Home Screen apps don't share Safari's storage. **Task reminders on your phone** mirror reminders into a "Flowdeck reminders" Google calendar, so the Google Calendar app notifies you even when Flowdeck is closed.

**Next in this area:**
- **Google Tasks** two-way sync (its API has no repeats, reminders or stars, so those stay Flowdeck-only).
- **Flowdeck's own push notifications** on iPhone (web push signed by the script on a timer), if Google Calendar reminders aren't enough.
- **Phone layout:** a bottom tab bar, a big + button, swipe to complete, pull to sync.
- **Siri and Shortcuts:** "add to Flowdeck" through an iOS Shortcut that calls the script.

### Phase 1b: planning and reflection (done)

**Built and tested** (86 automated tests in total; 17 cover these features):

| Part | Status |
| --- | --- |
| **Calendar** | Year view with busy shading, important-day rings and a "coming up" list; fit all 24 hours on screen; the all-day row lines up with the hour grid; diary entries and tasks on every view (all day when there's no time). |
| **Urgency** | A curve per task from when it was added (or its start date) to its deadline, with presets or a custom drag. It drives a glow on task rows, calendar chips and the wallpaper, and refreshes every 30 seconds, so it works for deadlines minutes away. |
| **New task window** | Every field up front, with typed shortcuts filling them in, plus subtasks and the urgency curve. |
| **Head tasks** | Nested subtasks, any depth: indented lists with folding, roll-up progress, a breadcrumb in the panel, and moves and deletes that carry the subtasks along. |
| **Diary** | A page per day of what you did (entries, completed tasks, focus time), with a one-line entry box that understands past dates and time ranges. |
| **Desktop wallpaper** | A Wallpaper Engine project generated from Settings: live through online sync (read-only), or a snapshot without it. |
| **Phone polish** | Fits around the notch, Dynamic Island and home bar; no more flicker or scroll jumps when syncs land; compact calendar toolbar and month dots on phones. |
| **Calendar removal** | Drag a task, time block or event onto the bin to take it off the calendar (with Undo), or right-click / long-press for a menu. |
| **Wallpaper link** | The wallpaper stays in sync by pasting the device link into its Device link setting; the downloaded file holds no key. |

**Next in this area:**
- A **read-only key** for the wallpaper, so the link pasted into Wallpaper Engine can't change your data (needs a small script update and redeploy).
- Urgency in **sorting**: an "Urgency" sort, and urgency as a factor in Plan my day.
- Head tasks on the **Timeline** as roll-up bars spanning their subtasks.

### Phase 2: works in the background (M)
- **Start with Windows:** an optional setting that adds a shortcut to the Startup folder, running the server silently (`pythonw`).
- **Reminders while the window is closed:** the server sends Windows notifications, so you aren't relying on an open tab.
- **Installable app (PWA):** a service worker caches the app shell, so it opens instantly and works offline. Changes are queued until the server is back.
- **Global quick add:** a system-wide hotkey (for example Win+Alt+N) opens a small quick-add box from anywhere. This needs a tiny helper; it's optional.
- **Tray icon** with "Start focus", "Quick add" and "Today's next event".

### Phase 3: reviews, goals and reports (M)
- **Weekly review wizard (GTD style):**
  - Empty the inbox.
  - Look back at last week (done, slipped, time spent).
  - Look at next week's calendar and deadlines.
  - Pick the week's **Big 3** goals.
- **Goals:** link tasks and projects to goals (OKR-lite). Progress rolls up automatically, and the dashboard gets a goals widget.
- **Reports:**
  - Time by list, tag and project.
  - Estimate accuracy over time.
  - Focus heatmap by hour and weekday.
  - Habit consistency.
  - CSV export.
- **Monday recap card** on the dashboard.

### Phase 4: smarter planning (M–L)
- **Auto-scheduler v2:** places tasks by deadline, priority, dependencies, energy and your best focus hours. It re-plans the rest of the day when something overruns (similar to Motion or Reclaim, but local).
- **Timeline:**
  - Critical path highlighting, milestones, and a baseline vs actual view.
  - Project swimlanes with roll-up bars.
- **Templates:** project templates (for example "Launch", "Assignment", "Trip") and recurring checklists.
- **Energy tags** and per-tag estimate factors (see the research table above).

### Phase 5: AI assistant (optional, opt-in) (M)
Only if you want it, using your own Claude API key stored on your computer. Nothing is sent anywhere unless you trigger it.
- **Plan my week:** "Here's what's due, here's my calendar. Propose a plan." You review and accept block by block.
- **Break it down:** turns a vague task into concrete steps with estimates.
- **Daily briefing:** today's priorities, conflicts and risks in three sentences.
- **Notes → tasks:** pulls action items out of meeting notes.
- **Natural-language commands** in Ctrl K ("move all study tasks to next week").

### Phase 6: polish and robustness (ongoing, S each)
- **Tests:**
  - A zero-dependency test page (`app/tests.html`) for the quick-add parser, ICS and recurrence, and scheduling.
  - End-to-end tests driven by Playwright.
- **Accessibility:** a full keyboard-navigation pass, screen-reader labels, and a contrast check in both themes.
- **Performance:** keep it smooth with 5,000+ tasks (virtualised long lists, an indexed store).
- **Data:** schema versioning and migrations (the groundwork is in `store.js`), optional encryption of `db.json`, and a backup to OneDrive or another folder.
- **More customisation:** custom fields on tasks, saved filters as smart lists, and dashboard widget sizes.

### Suggested next sprint (in this order)
1. **iPhone:** link the phone and turn on phone reminders, then polish the phone layout based on real use.
2. Phase 3 **weekly review**.
3. **Google Tasks** sync, if you want your tasks in Google's apps too.
4. Phase 2 **start with Windows and background reminders** (local version).

---

## 4. How you can help me work on it

**Things only you can do:**
1. **Keep the project in a real folder.** Right now it lives in a folder the app made for this session. Keep the files when the app offers, so future sessions can open them.
2. **Install Git** so every change is tracked and easy to undo:
   ```powershell
   winget install --id Git.Git -e
   ```
3. **Create the Azure app registration** in Phase 1 above, and paste me the client ID. It isn't a secret.
4. **Use it for a week, then tell me what annoyed you.** Screenshots plus a short list are perfect. A "Flowdeck feedback" note inside the app works well for this.
5. **Pick the order.** If something in the roadmap matters more to you (for example, the AI assistant before reports), say so.

**Plugins that make me more effective on this project** (from the Claude plugin marketplace):

| Plugin | Why it helps |
| --- | --- |
| **Playwright** | Lets me drive a real browser to run end-to-end tests of every feature after each change. Good for catching regressions in drag and drop, the calendar and sync. |
| **Frontend Design** | Stronger visual-design guidance for new screens (weekly review, reports, settings for sync), so they match the current polish |
| **Design** | Design-system and UI review skills, useful for an accessibility and consistency pass |
| **Productivity** | Task and workflow skills, useful as a second opinion on planning features |

Install them from the cards in this conversation, or from **Customize → Plugins** in the Claude app.

**Already set up for future sessions:**
- `CLAUDE.md` describes the architecture and conventions, so any new session starts with full context.
- `.claude/launch.json` lets me start the app and test it in the browser pane with one command.

---

## Sources
- Microsoft: [Share or publish your calendar in Outlook.com](https://support.microsoft.com/en-US/Outlook/share-your-calendar-in-outlook-com) and [Getting the ICS link of a calendar](https://learn.microsoft.com/en-us/answers/questions/5699139/how-to-get-the-url-or-ics-of-a-calendar)
- Microsoft: [Sign in users in a single-page app with MSAL.js (auth code flow)](https://learn.microsoft.com/entra/identity-platform/tutorial-v2-javascript-auth-code)
- Microsoft Graph: [To Do API overview](https://learn.microsoft.com/en-us/graph/api/resources/todo-overview) and [todoTask: delta](https://learn.microsoft.com/graph/api/todotask-delta)
- National Cancer Institute: [Implementation intentions (construct overview)](https://cancercontrol.cancer.gov/brp/research/constructs/implementation-intentions)
- Koole & Van't Spijker (2000), [Overcoming the planning fallacy through willpower](https://research.vu.nl/ws/files/1681741/Koole%20European%20Journal%20of%20Social%20Psychology%2030%202000%20u.pdf), *European Journal of Social Psychology*
- On structured vs self-regulated breaks: [PubMed 36859717](https://pubmed.ncbi.nlm.nih.gov/36859717/) and [Behavioral Sciences 15(7):861](https://www.mdpi.com/2076-328X/15/7/861)
- Lally, van Jaarsveld, Potts & Wardle (2010), "How are habits formed: Modelling habit formation in the real world", *European Journal of Social Psychology*
- Claude plugins: [Playwright](https://claude.com/marketplace/plugins/playwright) and [Frontend Design](https://claude.com/marketplace/plugins/frontend-design)