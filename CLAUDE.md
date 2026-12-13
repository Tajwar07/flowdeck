# Flowdeck: notes for Claude

A local productivity dashboard. See README.md for features and ROADMAP.md for the plan and its order.

## Run and test
- Start: `python server.py` (port 5180). In the desktop app, use `.claude/launch.json` → config `flowdeck` with the preview tools.
- **Never test against the user's real data.** Use the `flowdeck-test` config (port 5190, data in `data-test/`) or `flowdeck-static` (port 5195, `--static`: files only, like GitHub Pages). Open them in a new browser tab. Delete `data-test/` afterwards.
- Automated tests: open `/tests.html` on the test server and read `window.__results`. They run in memory (`store.memoryOnly()`), against `js/tests/fakegraph.js`, `fakegoogle.js` and `gassim.js` (the real `backend/Code.gs` in simulated Apps Script). Keep them green.
- **No build step and no dependencies.** Plain ES modules; Python standard library only. Keep it that way unless the user agrees otherwise. Vendor any library into `app/vendor/`.
- After editing JS or CSS, **reload the page** (`location.reload()`). Changing only the hash does not reload modules.
- If the preview pane is hidden, `requestAnimationFrame` is throttled. Animations then look frozen in screenshots, so show the pane before judging visuals.
- Test data lives in `data/` (git-ignore it). Delete `data/` to see the first-run welcome screen again.

## Architecture
- `server.py`: static files from `app/`.
  - `GET/PUT /api/data` reads and writes `data/db.json`, writing atomically, with daily backups (30 kept).
  - `/api/feed?url=` is the ICS proxy.
  - The API requires the header `X-Flowdeck: 1`, a localhost Host and the app's own Origin. The feed proxy refuses non-http(s) and loopback targets.
- `app/js/store.js`: the single state object.
  - `store.update(fn, meta)` mutates the state, notifies subscribers, saves to the server after 450 ms, and mirrors to localStorage.
  - `snapshot()`/`restore()` handle undo. `migrate()` upgrades old data: **bump it when the schema changes**.
- `app/js/model.js` (`M`): all domain logic (tasks, smart lists, recurrence, events, scheduling, statistics). Views call `M.*`; they never edit the state ad hoc.
- `app/js/main.js`: the shell, which covers the router (`#/view/params`), sidebar, top bar, global keys, the 1 s tick and boot.
- `app/js/views/*.js`: each exports `{ mount(host, params), update(meta), tick(), onKey(e), unmount() }`. `update` must be **incremental**:
  - Use `patchList` (keyed diff with FLIP) from `util.js`, or `paint(el, html)` / `paintWith(el, render)` for blocks of HTML: they only touch the DOM when the HTML changed, and repaints don't replay entrance animations (`.no-enter`). Never assign `innerHTML` on every update: background syncs call `update` often, and that made pages flicker and jump.
  - Background sync must not write the data when nothing changed (no "last synced" stamps in the state: keep those on the device), or every other device repaints.
  - Skip work when `meta.source === 'panel-text'` (typing in the detail panel).
- Shared UI comes from these files:
  - `ui.js`: modal, menu, popover, toast, confirmDialog, confetti, the Escape layer stack.
  - `taskrow.js`: the task row and check animation.
  - `panel.js`: the task detail panel.
  - `quickadd.js` and `nlp.js`: the quick-add parser.
  - `palette.js`: Ctrl K.
  - `planner.js`: Plan my day.
  - `gantt.js`: the timeline engine.
  - `ics.js`: parsing, recurrence expansion and export.
  - `focus-engine.js`, `reminders.js`, `feeds.js`, `eventeditor.js`.
  - `taskeditor.js`: the New task window. `diaryeditor.js`: diary entries and their past-looking parser.
  - `urgency.js`: pure urgency maths with **no imports**; the wallpaper inlines it, along with `util.js` and `ics.js`. Keep those three free of DOM work at load time. `urgencyeditor.js` is the graph.
  - `wallpaper.js` + `wallpaper-template.js` + `zip.js`: the Wallpaper Engine export. Functions in the template are inlined with `toString()`, so they can't use module scope.
  - `phonelink.js` + `qr.js`: adding an iPhone. iPhone Home Screen apps don't share Safari's storage, so Safari copies the device link and the Home Screen app pastes it. `qr.js` is a from-scratch encoder; its tests check the standard's reference values and read codes back.
  - Phone reminders: `gsync.js` mirrors task reminders into its own "Flowdeck reminders" Google calendar (`s.g.rem`), inside the normal leased sync round. Never sync that calendar back in as events.
- Head tasks: `t.parentId`. Use `M.children/descendants/ancestors/canParent`; never create cycles. Diary: `state.diary`, with `M.saveDiary/diaryOn/diarySpan`.
- Sync:
  - `cloud.js` + `merge.js`: online sync through the user's Apps Script (`app/backend/Code.gs`, deployed as a web app; text/plain POST with a key). Each device keeps a base copy and merges three-way.
  - `gsync.js`: Google Calendar via the script's `api` pass-through, holding the script's lease. `mssync.js`/`msgraph.js`: Microsoft 365, local server only.
  - Synced items carry `g`/`ms` metadata with a `base` (the remote version last agreed on). Dirty = differs from base. Pull before push. Never re-import an item whose id is still in the deletion index.
- Hosting: GitHub Pages publishes `app/` (`.github/workflows/pages.yml`). Use relative URLs (the app lives under `/flowdeck/`). `store.noServer` is true there. `sw.js` is network-first and only registers on https.
- CSS:
  - `base.css` holds the tokens (`--accent`, `--p0..4`, `--ease`, `--spring`), layout and components.
  - `tasks.css`, `calendar.css` (calendar, timeline and Gantt) and `views.css` hold page styles.

## Conventions
- iPhone safe areas: use `var(--safe-t/b/l/r)` (from `env(safe-area-inset-*)`) for anything fixed to the screen edges, in the stylesheet that defines the element (a later file would override it). Test with `localStorage['flowdeck:fake-notch'] = 1`, which simulates a notch and home bar. (`--sat` is the Gantt's own variable, not a safe area.)
- Every animation must respect `motionOK()` and `[data-motion="reduced"]` / `prefers-reduced-motion`.
- Dates are stored as `YYYY-MM-DD` strings (task `due`/`start`); times as `HH:MM`; events use ISO timestamps (all-day events use date strings). Use the `util.js` helpers (`dstr`, `pdate`, `relDay`, `relDayLower` for mid-sentence use, `fmtDur`, `plural`).
- Escape all user text with `esc()` before putting it into HTML.
- UI copy is short and friendly, in sentence case.
- Icons come from `icons.js` → `icon(name, size)`.
