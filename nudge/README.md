# Nudge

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

`.env` is in `.gitignore`. An installed copy of Nudge also reads `.env` from its data folder (on Windows, `%APPDATA%\nudge\.env`).

## Using it

- **The bubble** (bottom-right of your screen at first) is the main way in. It stays on top of other windows but never takes focus from the app you're in.
  - **Click:** open Nudge. **Double-click:** open it with the cursor in the text box.
  - **Drag:** move it anywhere. Its position is remembered.
  - **Right-click:** Open Nudge, Hide bubble for 1 hour, Quit.
- **Backups:** press **Ctrl+Shift+Space** (⌘⇧Space on Mac) from anywhere, or use the blue orb in the tray. On Windows 11 new tray icons are hidden behind the **^** arrow; drag the orb onto the taskbar to keep it visible. The tray menu has plan my day, "Show the bubble" (while it's hidden), launch at login and quit.
- If the bubble can't be created, Nudge opens the panel at startup instead and writes the error to `nudge.log` in its data folder.
- **Talk to it** in the pill at the bottom: Enter sends, Shift+Enter adds a new line. On the plan screen, the pill updates today's plan ("the meeting moved to 3pm").
- **Your name:** set it in ⚙ so Nudge says "Hello <name>".
- **Check-in:** at your check-in time (default 09:00, change it in ⚙), Nudge shows a notification and opens the panel. If you start your computer later than that, it asks as soon as it starts.
- **Plan:** up to 3 tasks with a time, an estimate and a first step, plus up to 2 "Later" items. Tick a task when it's done, or snooze its reminder by 10 minutes, 30 minutes or 1 hour. To start over, right-click the tray orb and choose **Redo today's plan**.
- **Reminders:** a notification at each task's time shows its first step. Click it to open Nudge. If your computer was asleep, reminders more than 15 minutes late are skipped rather than all firing at once.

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

The model is asked to use JSON mode (`response_format: json_object`). If the endpoint rejects that, Nudge falls back to instructions alone. Either way the reply is parsed defensively (code fences and surrounding text are stripped) and then checked:

- At most 3 tasks (ordered by priority) and at most 2 deferred items.
- Every task has a physical first step. Steps like "plan X" or "think about X" are sent back to the model once to fix. If the second reply still isn't usable, Nudge falls back to "Set a 5-minute timer and start: …".
- Estimates must be positive whole minutes (default 15). Times must be valid `HH:MM` and later than now. Past times get one retry, then are removed.

Note: Cencori accepts `json_object` but currently ignores `json_schema`, so Nudge doesn't use `json_schema`.

## Project layout

```
src/main.js        app startup, panel window, tray, data handling, reminder timer, log
src/bubble.js      the floating bubble window (drag, menu, hide for an hour, screen changes)
src/placement.js   where the panel opens next to the bubble or tray (pure, unit-tested)
src/planner.js     prompt, JSON parsing, validation and retries (no Electron, unit-tested)
src/scheduler.js   which reminders are due (pure functions, unit-tested)
src/store.js       local JSON storage (atomic writes, keeps 30 days)
src/config.js      reads .env
src/preload.js     the only bridge between the panel and the main process (bubble-preload.js for the bubble)
src/renderer/      panel UI (index.*) and bubble UI (bubble.*): plain HTML, CSS and JS
scripts/make-icon.js  draws the tray icons (npm run icon)
test/              npm test
```

## Data

`nudge-data.json` lives in Electron's user data folder (on Windows, `%APPDATA%\nudge\`). It holds your plans, settings and the bubble's position and "hidden until" time. Delete it to start fresh. Errors are logged to `nudge.log` in the same folder.

## Website and free browser version

```
npm run site        # http://localhost:4321
```

- `/` is the landing page (`website/public/`).
- `/app/` is the free version that runs in the browser. It is the same panel UI (`src/renderer/`), with `website/public/app/web.js` standing in for the desktop bridge. Plans are saved in the browser's localStorage for 14 days. Reminders work while the tab is open.
- `POST /api/plan` is the only server route that calls the AI. It reads the same `.env`, so the key never reaches the browser. The text is sent to the model once and is not stored or logged by the server. Your AI gateway or provider may keep its own logs.

Options (environment variables):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | 4321 | port to listen on |
| `PLANS_PER_IP` | 8 | plans per visitor IP per 15 minutes |
| `DAILY_PLAN_LIMIT` | 500 | plans per day across all visitors (caps AI cost) |
| `TRUST_PROXY` | off | set to `1` behind a reverse proxy so the limit uses `X-Forwarded-For` |

To deploy, use any host that runs Node (Render, Railway, Fly, a VPS). Run `npm ci --omit=dev && npm run site` with the three `LLM_*` variables set as secrets. Put it behind HTTPS.
