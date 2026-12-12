# Flowdeck

A personal productivity dashboard that brings together tasks, a calendar, a timeline (Gantt), focus timers, habits and notes, all in one animated app.

Run it two ways:
- **On your computer**, with a tiny Python server. Your data stays in one JSON file next to the app.
- **Online, on your laptop and iPhone**, hosted free on GitHub Pages. Your data lives in your own Google Drive through a small script in your Google account, with two-way Google Calendar sync. See [Use it online and on your iPhone](#use-it-online-and-on-your-iphone).

No third-party accounts, and no framework or build step.

---

## Run it

**Windows:** double-click **`Start Flowdeck.bat`**.

It starts a small local server and opens Flowdeck in its own app window (Microsoft Edge in app mode, so it feels like a desktop app). Keep the black console window open while you use Flowdeck. Close it to stop the app.

**Any OS, from a terminal:**

```powershell
python server.py --open
```

| Option | What it does |
| --- | --- |
| `--open` | Opens the app once the server is ready |
| `--browser` | With `--open`, uses a normal browser tab instead of an app window |
| `--port 5190` | Uses a different port (default 5180, or the `FLOWDECK_PORT` environment variable) |

Then go to <http://localhost:5180> in any browser.

**Requirements:** Python 3.9 or newer (standard library only; nothing to `pip install`). If Python is missing, the .bat file tells you where to get it.

**Pin it to the taskbar:** once the app window is open, right-click its taskbar icon and choose **Pin to taskbar**. You can also use the Edge menu: **Apps → Install this site as an app**.

---

## Use it online and on your iPhone

Three one-time steps. You need a GitHub account and a **personal** Google account. University and work Google accounts often block scripts like this one.

### 1. Put Flowdeck on GitHub Pages
1. Install Git and the GitHub command-line tool, then sign in. The sign-in opens your browser:
   ```powershell
   winget install --id Git.Git -e
   ```
   ```powershell
   winget install --id GitHub.cli -e
   ```
   ```powershell
   gh auth login
   ```
2. From the Flowdeck folder, create the repository and push. It must be **public** for free GitHub Pages; your data is never in it.
   ```powershell
   git init -b main; git add .; git commit -m "Flowdeck"
   ```
   ```powershell
   gh repo create flowdeck --public --source . --push
   ```
3. Turn on Pages: on GitHub, open the repository → **Settings → Pages** → **Source: GitHub Actions**. The included workflow (`.github/workflows/pages.yml`) publishes the `app` folder on every push. If its first run failed because Pages wasn't on yet, open the **Actions** tab and choose **Re-run all jobs**.
4. After a minute your app is at `https://<your-username>.github.io/flowdeck/`.

### 2. Connect your Google account (online sync)
Do this **in the Flowdeck you already use** (Start Flowdeck.bat → Settings → **Online sync → Set up online sync**), so your existing tasks, events and calendar links move online. Then, on your GitHub address, choose **Already set up on another device?** or open a device link (step 3).

Follow the 8 steps in the setup window. In short:
- Create a Google Apps Script project and paste in the two files Flowdeck gives you. The script already has your private key in it.
- Deploy it as a **Web app** with "Execute as: Me" and "Who has access: Anyone".
- Approve the "unverified app" screen. It's your own script.
- Paste the Web app address back into Flowdeck.

Then turn on **Google Calendar sync** in the same card and pick your calendars.

### 3. Add your iPhone
On your laptop: Settings → Online sync → **Copy device link**, then send it to yourself (email, Notes…). On the iPhone, open the link in **Safari**, tap **Link device**, then **Share → Add to Home Screen**. Flowdeck now opens like an app, full screen, and works offline.

**How sync behaves**
- Every device keeps a full copy, so the app is instant and works offline. Changes sync about 2 seconds after you make them, when you return to the app, and every 45 seconds while it's open.
- If two devices changed the same thing, edits are merged field by field. If you edited a task's title on your phone and its due date on your laptop, both survive.
- Google Calendar syncs both ways every 5 minutes and right after you change an event, covering 30 days back to 180 days ahead. Only one device syncs the calendar at a time, so nothing is duplicated.
- Your Outlook (or any) calendar link keeps refreshing online too. The script fetches it.
- The Web app address plus your key gives full access to your Flowdeck data and calendars, so treat the device link like a password.

**Privacy**
- **The GitHub address shows only the app, never your data.** Anyone who opens it gets an empty Flowdeck of their own, saved in their own browser.
- **If a device link leaks,** go to Settings → Online sync → **Change my key**. It gives you an updated script to paste into Apps Script; after you deploy a new version, every old link stops working. Your other devices keep their changes, show **Enter the new key**, and sync again once they have it.
- **To cut access off instantly,** open Apps Script → Deploy → Manage deployments → **Archive**. Nothing can reach your data until you deploy again.

---

## Your data

| What | Where |
| --- | --- |
| Online (when set up) | Your Google Drive → folder **Flowdeck** → `Flowdeck data.json`, plus one dated backup a day (last 14 kept) |
| On your computer (local server) | `data/db.json`, plus daily backups in `data/backups/` (last 30 days) |
| On each device | A copy in the browser, so it works offline |
| Manual backup or restore | Settings → Your data → Export backup / Restore backup |

The app saves about half a second after each change. The dot in the top bar is green when everything is saved (and synced online, if set up). Orange means saving, or that changes are waiting on this device until you're back online.

**First launch:** a short welcome screen asks your name, theme and accent colour. It also asks whether to start with **demo data**, so you can explore with realistic content, or an **empty** workspace. To remove the demo data later, use Settings → **Clear demo data**.

---

## Feature tour

### Tasks (like Microsoft To Do, but more flexible)
- **Smart lists:** My Day, Important, Planned, All tasks, Completed, plus your own lists. Each list can have its own icon and colour (right-click a list).
- **Quick add that understands plain English:**
  `Send report fri 3pm !high #work @work ~1h every week`
  - `fri 3pm`: due date and time. It also understands `today`, `tomorrow`, `next mon`, `25 dec`, `in 3 days`.
  - `!high`: priority (`!urgent`, `!high`, `!medium`, `!low`, or `p1`–`p4`).
  - `#work`: tag. `@work`: list.
  - `~1h`: time estimate (`~30m`, `~1.5h`).
  - `every week`, `daily`, `every monday`: repeats.
  - `*`: marks it important.
- **The detail panel** (click any task):
  - Priority, status, start and due dates, due time, reminder, repeat, list.
  - Steps, plus an estimate and a **built-in timer** that tracks actual time against the estimate.
  - Progress, tags, dependencies ("blocked by"), notes, and a **When & where** plan.
- **Three ways to view a list:** List, **Board** (To do / In progress / Done) and an **Eisenhower priority matrix**.
- **Sorting, filtering, drag and drop.** Drop a task on My Day, Important or another list in the sidebar.
- **Completing a task:** satisfying animations, optional sounds and confetti, and **Undo**.

### Calendar (like Outlook)
- **Views:** Day, Work week, Week, Month and Agenda, with a mini calendar, working-hours shading and a live "now" line.
- **Creating and editing events:**
  - Drag on the grid to create an event. Drag an event to move it, or drag its edge to resize it.
  - The event editor covers repeats, reminders, colour, location and notes.
- **Tasks on the calendar:** tasks with due times appear on the grid. Drag a task from the **Time-block** tray onto the calendar to reserve time for it.
- **Sync from Outlook, Google or iCloud:** subscribe to any calendar's ICS link, read-only and refreshed automatically. See [Calendar sync](#calendar-sync) below.
- **Import and export `.ics`** files.

### Timeline (Gantt)
- Tasks with dates appear as bars, grouped by list, priority or status. Zoom to Days, Weeks or Months.
- **Drag a bar to reschedule it**, or drag its ends to change the start or due date.
- **Dependency arrows.** They turn red when a task is scheduled before something it depends on.
- Tasks without dates appear in a tray underneath, ready to schedule.
- A compact two-week version sits on the dashboard as a summary.

### Dashboard
- **Customise it:** drag widgets to reorder them, and show or hide them.
- **Widgets:**
  - Greeting with your **top 3 for today**, a daily progress ring and at-a-glance stats.
  - Today's agenda with free gaps, the timeline summary and the priority matrix.
  - A 14-day completed tasks and focus chart, upcoming deadlines and habits.
  - **Insights**, for example: "your tasks take 1.3× your estimates", your best focus hour, and "eat the frog".
  - A scratchpad.

### Plan my day
A three-step guided ritual:
1. **Review** what slipped yesterday.
2. **Choose** today's tasks. A capacity bar compares the work against your free time, and estimates are corrected by your own track record.
3. **Time-block** them automatically into free slots on your calendar.

### Focus
- **Pomodoro** (25/5, with a long break every 4 rounds) or **Flowtime** (work until you naturally stop; the break scales with the work).
- **Link a task:** its time is tracked against that task.
- **Ambient noise:** white, pink or brown.
- **Progress:** a daily focus goal and a session log.
- **While a session runs:** the timer stays visible in the top bar and the browser tab.

### Habits
- **Schedules:** daily habits, or "N times a week".
- **Progress:** streaks, a week strip you can tap, and a contribution-style heatmap.

### Notes
- Coloured sticky notes with checklists (`[ ] item` or `- [ ] item`). Pin the important ones.
- **Make tasks** turns a note's checklist into real tasks.

### Everywhere
- **Ctrl K:** command palette (search everything, jump anywhere, run commands, or add a task with Ctrl Enter).
- **Keyboard shortcuts:** press **?** to see them all. `N` adds a new task, `1`–`7` switch views, `T` jumps to today in the calendar.
- **Themes and motion:** dark, light or system theme; a choice of accent colours (or your own); full or reduced animations.
- **Desktop notifications** for reminders. Allow notifications in Settings → Notifications.

---

## Calendar sync

| Kind | Direction | Needs |
| --- | --- | --- |
| **Google Calendar** | Both ways | Online sync (above), then Settings → Online sync → Turn on Google Calendar sync |
| **Calendar links** (Outlook, Google, iCloud) | Into Flowdeck only | The local server or online sync |
| **Microsoft 365** (Outlook calendar + To Do) | Both ways | The local server and your own Microsoft app registration. Many university and work accounts block this. |

**Calendar links.** Subscribe to any calendar's ICS link; it's read-only and refreshes automatically.

| Source | How to get the link |
| --- | --- |
| Outlook.com / Microsoft 365 | Outlook on the web → Settings → Calendar → **Shared calendars → Publish a calendar** → choose the calendar → "Can view all details" → Publish → copy the **ICS** link |
| Google Calendar | Settings → your calendar → **Integrate calendar → Secret address in iCal format** |
| iCloud | Calendar app → share calendar → **Public Calendar** → copy link |

In Flowdeck, go to Settings → Calendars & sync → **Subscribe to Outlook / Google** and paste the link. The calendar refreshes automatically; the interval is set in Settings.

**Sending Flowdeck events to Outlook without Microsoft 365 sync:** use **Export .ics** and import the file into Outlook.

---

## How it's built

| Part | What |
| --- | --- |
| `server.py` | Python standard-library HTTP server for the local version. It serves the app, saves `data/db.json` safely (write to a temp file, then swap), makes the daily backups, fetches calendar links, and handles Microsoft 365 sign-in. It only accepts requests from the app itself. `--static` makes it behave like GitHub Pages, for testing. |
| `app/backend/Code.gs` | The Google Apps Script backend for online sync: data file and backups in your Drive, clash detection, a one-device-at-a-time lease, a Google Calendar pass-through, calendar links |
| `app/js/cloud.js`, `merge.js` | Online sync and the three-way merge between devices |
| `app/js/gsync.js` | Two-way Google Calendar sync |
| `app/js/mssync.js`, `msgraph.js` | Two-way Microsoft 365 sync (local version) |
| `app/sw.js`, `manifest.webmanifest` | Home-screen app and offline support |
| `app/tests.html` | Open it to run the tests: the sync engines against simulated Microsoft Graph, Google Calendar and Drive, plus the real backend script in a simulated Apps Script |
| `.github/workflows/pages.yml` | Publishes the `app` folder to GitHub Pages |
| `app/index.html` | The app shell |
| `app/css/` | `base.css` (design tokens, layout, components), `tasks.css`, `calendar.css` (calendar, timeline, Gantt), `views.css` (dashboard, focus, habits, notes, settings) |
| `app/js/store.js` | Central state, auto-save, undo snapshots |
| `app/js/model.js` | All the logic: tasks, smart lists, recurrence, scheduling, statistics |
| `app/js/views/*.js` | One file per page |
| `app/js/nlp.js` | The quick-add language parser |
| `app/js/ics.js` | iCalendar parser and exporter (with recurring events and time zones) |
| `app/js/gantt.js` | The timeline engine, used by the Timeline page and the dashboard |

Plain HTML, CSS and JavaScript modules, with no framework and no build step. Edit a file, refresh, and you see the change.
