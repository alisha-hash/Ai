# Cue

A small desktop assistant that floats in a corner of your screen. Each morning it asks what you're doing today, turns your messy answer into a short plan (at most 3 tasks, each with a literal first step), and reminds you when it's time to start.

- **Local only.** Your plans are saved in one JSON file on your computer. No accounts, no cloud sync, no telemetry.
- **Any OpenAI-compatible LLM**, e.g. [Cencori](https://cencori.com). Only the text you type into the check-in is sent to it.

## Setup

```bash
npm install
cp .env.example .env    # then fill in the three values
npm start
```

`.env`:

```ini
LLM_BASE_URL=https://cencori.com/api/v1   # any OpenAI-compatible endpoint
LLM_API_KEY=csk_...                        # your key, never committed
LLM_MODEL=gpt-5.4-mini
```

`.env` is in `.gitignore`. An installed copy of Cue also reads `.env` from its data folder (on Windows, `%APPDATA%\Cue\.env`).

## Using it

- **The bubble** (bottom-right of your screen at first) is the main way in. It stays on top of other windows but never takes focus from the app you're in.
  - **Click:** open Cue. **Double-click:** open it with the cursor in the text box.
  - **Drag:** move it anywhere. Its position is remembered.
  - **Right-click:** Open Cue, Ignore log, Hide bubble for 1 hour, Quit.
- **Backups:** press **Ctrl+Shift+Space** (⌘⇧Space on Mac) from anywhere, or use the blue orb in the tray. On Windows 11 new tray icons are hidden behind the **^** arrow; drag the orb onto the taskbar to keep it visible. The tray menu has plan my day, ignore log, "Show the bubble" (while it's hidden), launch at login and quit.
- If the bubble can't be created, Cue opens the panel at startup instead and writes the error to `cue.log` in its data folder.
- **Talk to it** in the pill at the bottom: Enter sends, Shift+Enter adds a new line. On the plan screen, the pill updates today's plan ("the meeting moved to 3pm").
- **Your name:** set it in ⚙ so Cue says "Hello <name>".
- **Check-in:** at your check-in time (default 09:00, change it in ⚙), Cue shows a notification and opens the panel. If you start your computer later than that, it asks as soon as it starts.
- **Plan:** up to 3 tasks with a time, an estimate and a first step, plus up to 2 "Later" items. Tick a task when it's done, or snooze its reminder by 10 minutes, 30 minutes or 1 hour. To start over, right-click the tray orb and choose **Redo today's plan**.
- **Reminders:** a notification at each task's time shows its first step. Click it to open Cue: the reminder waits at the top of the plan with **▶ Start with me**, **Done**, **Snooze 10m** and **Dismiss** (one tap each). If your computer was asleep, reminders more than 15 minutes late are skipped rather than all firing at once.

## Ignore log

Every time you **snooze** or **dismiss** a reminder, Cue writes it to `ignore-log.json` (next to `cue.json`). Ticking a task done is not logged.

- Right after a snooze or dismiss, Cue asks **Why?** with four optional reasons: *Bad time*, *Wrong task*, *Too big*, *Just didn't want to*. Tap one, or ignore it and it disappears after 15 seconds. The entry is saved the moment you snooze or dismiss, with `reason: null`; picking a reason fills it in.
- Snoozing from a task's own Snooze buttons counts too, but only while its reminder is waiting. Snoozing ahead of time isn't logged.
- Each entry looks like `{ "date": "2026-12-15", "task_title": "Finish the deck", "reminder_type": "scheduled", "reason": "too_big", "time": "10:00" }`. `time` is when the reminder was due. Cue only has scheduled reminders for now; `midday` and `rollover` are reserved. Entries older than 90 days are dropped.
- **Summary:** the bar-chart button in the panel, or **Ignore log** in the tray or bubble menu. It shows your 5 most put-off tasks, your most common reason and the 2-hour window when you ignore the most.
- **Flag:** if a task in today's plan was put off 3 or more times in the last 7 days (matched by title), it shows *"You've put this off N times. Shrink it, drop it, or do it first?"*. It's only a suggestion: the task changes only if you shrink it and tap **Use this**.
- Reminder timing doesn't change based on the log (yet).

## Start with me

A 5-minute timer on a task's first step, to get you going.

- Tap **▶ Start with me · 5 min** on a waiting reminder, or **▶ Start** on any task. Starting answers the reminder; it is not logged as ignored.
- While it runs, the panel shows the countdown with **Done**, **+5 min** and **Stop**. The bubble shows a ring and the minutes left. Cue doesn't remind you about that task meanwhile.
- When time's up, Cue asks "5 minutes in. Nice. Keep going?" (notification, panel and an amber bubble): **Keep going · 10 min**, **Done** or **Stop here**.
- Ticking the task done or making a new plan ends the timer. A timer still running survives a restart.

## Shrink it

When a task is too big to start, Cue proposes a 5–10 minute piece of it.

- Offered on the put-off flag (**Shrink it**), and after you pick *Too big* as the reason for snoozing or dismissing.
- You see the proposal first: **Use this** replaces the task's title, first step and estimate, and the task shows *Part of: <the original>*. **Keep the original** changes nothing.
- One AI call per shrink. If the reply is unusable after one retry, Cue falls back to "First 5 minutes of: <task>".

## How the plan is made

`src/planner.js` asks the model for exactly this JSON:

```json
{
  "tasks": [
    { "title": "Reply to Ada's email", "estimate_min": 10, "first_step": "Open the thread and write one line", "priority": 1, "suggested_time": "09:30" }
  ],
  "deferred": ["fix portfolio"]
}
```

The model is asked to use JSON mode (`response_format: json_object`). If the endpoint rejects that, Cue falls back to instructions alone. Either way the reply is parsed defensively (code fences and surrounding text are stripped) and then checked:

- At most 3 tasks (ordered by priority) and at most 2 deferred items.
- Every task has a physical first step. Steps like "plan X" or "think about X" are sent back to the model once to fix. If the second reply still isn't usable, Cue falls back to "Set a 5-minute timer and start: …".
- Estimates must be positive whole minutes (default 15). Times must be valid `HH:MM` and later than now. Past times get one retry, then are removed.

Note: Cencori accepts `json_object` but currently ignores `json_schema`, so Cue doesn't use `json_schema`.

## Project layout

```
src/main.js        app startup, panel window, tray, data handling, reminder timer, log
src/bubble.js      the floating bubble window (drag, menu, hide for an hour, screen changes)
src/placement.js   where the panel opens next to the bubble or tray (pure, unit-tested)
src/planner.js     prompts, JSON parsing, validation and retries for plans and "Shrink it" (no Electron, unit-tested)
src/scheduler.js   which reminders are due (pure functions, unit-tested)
src/store.js       local JSON storage: cue.json (keeps 30 days) and ignore-log.json
src/ignorelog.js   ignore log entries, summary and the put-off flag (pure, unit-tested, also used by the web version)
src/migrate.js     one-time move of data from the old Nudge name (unit-tested)
src/focus.js       "Start with me" focus timer (pure, unit-tested, also used by the web version)
src/config.js      reads .env
src/preload.js     the only bridge between the panel and the main process (bubble-preload.js for the bubble)
src/renderer/      panel UI (index.*) and bubble UI (bubble.*): plain HTML, CSS and JS
scripts/make-icon.js  draws the tray icons (npm run icon)
test/              npm test
```

## Data

`cue.json` lives in Electron's user data folder (on Windows, `%APPDATA%\Cue\`). It holds your plans, settings and the bubble's position and "hidden until" time. `ignore-log.json` sits next to it. Delete them to start fresh. Errors are logged to `cue.log` in the same folder.

**Coming from Nudge?** Cue used to be called Nudge. On first launch, if there's no `cue.json` yet, Cue copies your data from `%APPDATA%\nudge\nudge-data.json` and renames that file to `nudge-data.json.bak` (it isn't deleted). A `.env` in the old folder is copied too. The web version copies its browser storage the same way.

## Building installers

```bash
npm run dist:win    # dist/Cue-Setup-0.1.0.exe
npm run dist:mac    # dist/Cue-0.1.0.dmg (on a Mac)
```

Settings are under `build` in `package.json` (app id `com.cue.app`). `.env` is never packaged: an installed Cue reads it from its data folder (see Setup).

## Website and free browser version

```
npm run site        # http://localhost:4321
```

- `/` is the landing page (`website/public/`).
- `/app/` is the free version that runs in the browser. It is the same panel UI (`src/renderer/`), with `website/public/app/web.js` standing in for the desktop bridge. Plans are saved in the browser's localStorage for 14 days, and the ignore log is kept there too. Reminders work while the tab is open.
- **The pinned window** is the web version's bubble. In Chrome and Edge on a computer, making a plan also opens a small window (Document Picture-in-Picture) that stays on top of every other app, even with the browser minimized. It shows the next task with **▶ Start · 5 min**; when a reminder fires it rings with Start / Done / Snooze / Dismiss and the optional reasons. During Start with me it shows the countdown and asks "Keep going?" when time's up. Closed it? Use **Pin Cue to my screen** on the plan. Other browsers show a note instead. It closes if the tab is closed.
- `POST /api/plan` and `POST /api/shrink` are the only server routes that call the AI. They read the same `.env`, so the key never reaches the browser, and they share one rate limit. The text is sent to the model once and is not stored or logged by the server. Your AI gateway or provider may keep its own logs.

Options (environment variables):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | 4321 | port to listen on |
| `PLANS_PER_IP` | 8 | AI requests (plans and shrinks) per visitor IP per 15 minutes |
| `DAILY_PLAN_LIMIT` | 500 | AI requests per day across all visitors (caps AI cost) |
| `TRUST_PROXY` | off | set to `1` behind a reverse proxy so the limit uses `X-Forwarded-For` |

To deploy, use any host that runs Node (Render, Railway, Fly, a VPS). Run `npm ci --omit=dev && npm run site` with the three `LLM_*` variables set as secrets. Put it behind HTTPS.
