// Cue: a floating bubble (plus a tray icon as backup) that opens a small panel.
// Asks what you're doing today, turns it into a short plan with an LLM, and
// reminds you at the right times.
const fs = require("node:fs")
const path = require("node:path")
const crypto = require("node:crypto")
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage, screen, powerMonitor, globalShortcut } = require("electron")
const OpenAI = require("openai")

const { loadConfig } = require("./config")
const { Store, IgnoreLogStore } = require("./store")
const { createPlan, shrinkTask, normalizeShrink, PlannerError } = require("./planner")
const { startFocus, extendFocus, focusTimeUp, endFocus, focusView, minutesIn } = require("./focus")
const { dateKey, dueAt, dueTaskReminders, checkinDue } = require("./scheduler")
const { REASONS, REASON_LABELS, ignoredCounts, putOffCount, summarize } = require("./ignorelog")
const { migrateFromNudge } = require("./migrate")
const { createBubble } = require("./bubble")
const { placePanel } = require("./placement")

const APP_NAME = "Cue"
const PANEL = { width: 390, height: 640 }
const SHORTCUT = "CommandOrControl+Shift+Space" // open/close Cue from anywhere
const SHORTCUT_LABEL = process.platform === "darwin" ? "⌘⇧Space" : "Ctrl+Shift+Space"
const STARTED_HIDDEN = process.argv.includes("--hidden") // set when launched at login
const TICK_MS = 20_000
const SNOOZE_CHOICES = [10, 30, 60]

let tray = null
let panel = null
let bubble = null // null if the bubble couldn't be created: the tray is the way in
let store = null
let ignoreLog = null
let config = null
let client = null
let planning = false
let shortcutOk = false
let hiddenByBlurAt = 0
let focusTimer = null // fires when the current focus round ends
const notifications = new Set() // keep references so click handlers survive GC

// ---------- log ----------
// Errors go to the console and to cue.log in the user data folder.
function log(level, message, err) {
  const line = `${new Date().toISOString()} [${level}] ${message}${err ? `: ${err.stack || err}` : ""}`
  ;(level === "error" ? console.error : console.log)(line)
  try {
    fs.appendFileSync(path.join(app.getPath("userData"), "cue.log"), line + "\n")
  } catch {}
}

// ---------- single instance ----------
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on("second-instance", () => showPanel())
  app.whenReady().then(start)
}

// A tray app keeps running with no windows open.
app.on("window-all-closed", (e) => e.preventDefault?.())

function start() {
  app.setAppUserModelId(app.isPackaged ? "com.cue.app" : process.execPath) // Windows notifications
  if (process.platform === "darwin") app.dock?.hide()

  // Data from when the app was called Nudge is copied over once (the old file is kept as .bak).
  const userData = app.getPath("userData")
  const dataFile = path.join(userData, "cue.json")
  migrateFromNudge({ userDataDir: userData, appDataDir: app.getPath("appData"), dataFile, log })

  config = loadConfig(userData)
  if (!config.missing.length) {
    client = new OpenAI({ baseURL: config.baseURL, apiKey: config.apiKey, timeout: 45_000, maxRetries: 1 })
  }
  store = new Store(dataFile)
  ignoreLog = new IgnoreLogStore(path.join(userData, "ignore-log.json"))

  createTray()
  createPanel()
  registerIpc()

  // Three ways in: the floating bubble (main), the tray icon (backup, may be
  // hidden in the Windows 11 overflow) and a keyboard shortcut.
  shortcutOk = globalShortcut.register(SHORTCUT, togglePanel)
  if (!shortcutOk) log("warn", `Couldn't register the ${SHORTCUT_LABEL} shortcut (another app may be using it)`)
  app.on("will-quit", () => globalShortcut.unregisterAll())
  startBubble()
  refreshTrayMenu()

  armFocusTimer() // a focus round may still be running from before a restart
  setInterval(tick, TICK_MS)
  powerMonitor.on("resume", tick)
  powerMonitor.on("unlock-screen", tick)
  tick()
}

// ---------- bubble ----------
function startBubble() {
  try {
    bubble = createBubble({
      store,
      open: ({ anchor, focusInput, view }) => showPanel({ anchor, focusInput, view }),
      quit,
      onChange: refreshTrayMenu,
      onError: bubbleFailed,
    })
  } catch (err) {
    bubbleFailed(err)
  }
}

/** The bubble couldn't be created or crashed: fall back to the tray and open the panel. */
function bubbleFailed(err) {
  log("error", "Floating bubble failed; falling back to the tray icon and showing the panel", err)
  const failed = bubble
  bubble = null
  if (failed && !failed.window.isDestroyed()) failed.window.destroy()
  refreshTrayMenu()
  if (STARTED_HIDDEN) return
  if (panel.webContents.isLoading()) panel.once("ready-to-show", () => showPanel())
  else showPanel()
}

function quit() {
  app.exit(0)
}

// ---------- tray ----------
function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, "..", "assets", "tray.png"))
  tray = new Tray(process.platform === "darwin" ? icon.resize({ width: 18, height: 18 }) : icon)
  tray.setToolTip(APP_NAME)
  tray.on("click", () => togglePanel({ anchor: tray.getBounds() }))
  refreshTrayMenu()
}

function refreshTrayMenu() {
  const plan = store.day(dateKey())?.plan
  const next = plan?.tasks.find((t) => !t.done)
  const hint = shortcutOk ? ` (${SHORTCUT_LABEL})` : ""
  tray.setToolTip(next ? `${APP_NAME}: next up, ${next.title}${hint}` : `${APP_NAME}${hint}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, accelerator: shortcutOk ? SHORTCUT : undefined, click: () => showPanel() },
      { label: plan ? "Redo today's plan" : "Plan my day", click: () => showPanel({ view: "checkin" }) },
      { label: "Ignore log", click: () => showPanel({ view: "insights" }) },
      ...(bubble && bubble.isHidden() ? [{ label: "Show the bubble", click: () => bubble.show() }] : []),
      { type: "separator" },
      {
        label: "Launch at login",
        type: "checkbox",
        checked: store.data.settings.launchAtLogin,
        click: (item) => updateSettings({ launchAtLogin: item.checked }),
      },
      { type: "separator" },
      { label: `Quit ${APP_NAME}`, click: quit },
    ])
  )
}

// ---------- panel ----------
function createPanel() {
  panel = new BrowserWindow({
    ...PANEL,
    title: APP_NAME,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: false,
    backgroundColor: "#000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  panel.loadFile(path.join(__dirname, "renderer", "index.html"))
  panel.on("blur", () => {
    if (panel.webContents.isDevToolsOpened()) return
    panel.hide()
    hiddenByBlurAt = Date.now()
  })
  // Never navigate away or open new windows from the panel.
  panel.webContents.on("will-navigate", (e) => e.preventDefault())
  panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
}

function togglePanel(options = {}) {
  // Clicking the tray blurs (and so hides) the panel just before the click
  // arrives: treat that click as "close", not "open again".
  if (Date.now() - hiddenByBlurAt < 300) return
  if (panel.isVisible() && panel.isFocused()) panel.hide()
  else showPanel(options)
}

/**
 * Show the panel. options.anchor: what opened it (bubble or tray bounds);
 * options.focusInput: put the cursor in the text box; options.view: a screen.
 * Only now does Cue take focus (the bubble never does).
 */
function showPanel({ anchor, ...rest } = {}) {
  positionPanel(anchor)
  panel.show()
  panel.focus()
  pushState(rest)
}

/** Next to whatever opened it: the bubble if it's showing, else the tray icon. */
function positionPanel(anchor) {
  const trayBounds = tray.getBounds()
  anchor ??= bubble?.isVisible() ? bubble.bounds() : trayBounds.width ? trayBounds : null
  const point = anchor ? { x: anchor.x, y: anchor.y } : screen.getCursorScreenPoint()
  const { workArea } = screen.getDisplayNearestPoint(point)
  const { x, y } = placePanel(anchor, workArea, PANEL)
  panel.setBounds({ x, y, ...PANEL }) // setBounds, not setPosition: on scaled screens Windows can resize on move
}

// ---------- state for the renderer ----------
function snapshot(extra = {}) {
  const now = new Date()
  const key = dateKey(now)
  const day = store.day(key)
  return {
    today: key,
    day,
    settings: store.data.settings,
    configMissing: config.missing,
    envFile: config.envFiles[0],
    planning,
    snoozeChoices: SNOOZE_CHOICES,
    shortcut: shortcutOk ? SHORTCUT_LABEL : null,
    reminders: waitingReminders(day),
    putOff: putOffByTask(day, now),
    reasons: REASONS.map((id) => ({ id, label: REASON_LABELS[id] })),
    focus: focusView(day, now),
    canShrink: !!client,
    ...extra,
  }
}

function pushState(extra) {
  const s = snapshot(extra)
  if (panel && !panel.isDestroyed()) panel.webContents.send("state", s)
  bubble?.setFocus(s.focus) // the bubble shows the focus timer as a ring
}

function saveAndRefresh() {
  store.save()
  refreshTrayMenu()
  pushState()
}

function findTask(id) {
  return store.day(dateKey())?.plan?.tasks.find((t) => t.id === id) ?? null
}

function updateSettings(patch) {
  const s = store.data.settings
  if (typeof patch.name === "string") s.name = patch.name.trim().slice(0, 40)
  if (typeof patch.checkinTime === "string" && /^\d{2}:\d{2}$/.test(patch.checkinTime)) s.checkinTime = patch.checkinTime
  if (typeof patch.launchAtLogin === "boolean") {
    s.launchAtLogin = patch.launchAtLogin
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: patch.launchAtLogin, args: ["--hidden"] })
  }
  saveAndRefresh()
}

// ---------- reminders waiting for an answer, and the ignore log ----------
const hhmm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`

/** Reminders that fired and haven't been answered yet (shown at the top of the plan). */
function waitingReminders(day) {
  const tasks = day?.plan?.tasks ?? []
  return (day?.activeReminders ?? [])
    .map((r) => ({ r, task: tasks.find((t) => t.id === r.taskId) }))
    .filter(({ task }) => task && !task.done)
    .map(({ r, task }) => ({ taskId: task.id, time: r.time, title: task.title, first_step: task.first_step, estimate_min: task.estimate_min }))
}

/** taskId -> times put off in the last 7 days, for tasks at or over the flag threshold. */
function putOffByTask(day, now) {
  const counts = ignoredCounts(ignoreLog.entries, now)
  const out = {}
  for (const task of day?.plan?.tasks ?? []) {
    const n = putOffCount(counts, task.title)
    if (n) out[task.id] = n
  }
  return out
}

/** A task's waiting reminder has been answered: take it off the list. */
function takeReminder(taskId) {
  const list = store.day(dateKey())?.activeReminders
  const i = list ? list.findIndex((r) => r.taskId === taskId) : -1
  return i < 0 ? null : list.splice(i, 1)[0]
}

/** The reminder was snoozed or dismissed: log it with no reason. Returns the entry's index, or null. */
function logIgnored(task, reminder) {
  try {
    return ignoreLog.add({ taskTitle: task.title, reminderType: reminder.type, date: reminder.date, time: reminder.time })
  } catch (err) {
    log("error", "Couldn't write to the ignore log", err)
    return null
  }
}

function registerIpc() {
  ipcMain.handle("get-state", () => snapshot())

  ipcMain.handle("make-plan", async (_e, text) => {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "Tell me a little about your day first." }
    if (!client) return { ok: false, error: `Add ${config.missing.join(", ")} to your .env file, then restart ${APP_NAME}.` }
    if (planning) return { ok: false, error: "Already making a plan…" }
    planning = true
    pushState()
    try {
      const plan = await createPlan({ client, model: config.model, text: text.slice(0, 4000) })
      const day = store.ensureDay(dateKey())
      day.input = text
      day.createdAt = new Date().toISOString()
      day.plan = {
        tasks: plan.tasks.map((t) => ({ ...t, id: crypto.randomUUID(), done: false, snoozedUntil: null, remindedFor: null })),
        deferred: plan.deferred,
      }
      day.activeReminders = [] // they belonged to the old plan's tasks
      delete day.focus
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof PlannerError ? err.message : `Something went wrong: ${err.message}` }
    } finally {
      planning = false
      saveAndRefresh()
    }
  })

  ipcMain.handle("toggle-done", (_e, id) => {
    const task = findTask(id)
    if (task) {
      task.done = !task.done
      if (task.done) {
        takeReminder(id) // done isn't ignoring: not logged
        const day = store.day(dateKey())
        if (day.focus?.taskId === id) delete day.focus
      }
      saveAndRefresh()
      armFocusTimer()
    }
  })

  // Snoozing a reminder that's waiting counts as putting it off: logged.
  // Snoozing ahead of time (no reminder yet) is just planning: not logged.
  ipcMain.handle("snooze", (_e, id, minutes) => {
    const task = findTask(id)
    if (!task || !SNOOZE_CHOICES.includes(minutes)) return {}
    task.snoozedUntil = new Date(Date.now() + minutes * 60_000).toISOString()
    const reminder = takeReminder(id)
    const logIndex = reminder ? logIgnored(task, reminder) : null
    saveAndRefresh()
    return { logIndex }
  })

  ipcMain.handle("dismiss-reminder", (_e, id) => {
    const task = findTask(id)
    const reminder = takeReminder(id)
    if (!task || !reminder) return {}
    const logIndex = logIgnored(task, reminder)
    saveAndRefresh()
    return { logIndex }
  })

  ipcMain.handle("set-ignore-reason", (_e, index, reason) => {
    if (!REASONS.includes(reason)) return false
    return ignoreLog.setReason(index, reason)
  })

  ipcMain.handle("get-ignore-summary", () => summarize(ignoreLog.entries))

  // ---------- "Start with me" ----------
  ipcMain.handle("start-focus", (_e, id) => {
    const day = store.day(dateKey())
    if (!startFocus(day, id, new Date())) return false
    saveAndRefresh()
    armFocusTimer()
    return true
  })
  ipcMain.handle("extend-focus", (_e, minutes) => {
    const day = store.day(dateKey())
    if (!extendFocus(day, new Date(), [5, 10].includes(minutes) ? minutes : undefined)) return false
    saveAndRefresh()
    armFocusTimer()
    return true
  })
  ipcMain.handle("end-focus", (_e, done) => {
    if (!endFocus(store.day(dateKey()), { done: done === true })) return false
    saveAndRefresh()
    armFocusTimer()
    return true
  })

  // ---------- "Shrink it" ----------
  ipcMain.handle("shrink-task", async (_e, id) => {
    const task = findTask(id)
    if (!task || task.done) return { ok: false, error: "That task isn't in today's plan any more." }
    if (!client) return { ok: false, error: `Add ${config.missing.join(", ")} to your .env file, then restart ${APP_NAME}.` }
    try {
      return { ok: true, proposal: await shrinkTask({ client, model: config.model, task }) }
    } catch (err) {
      return { ok: false, error: err instanceof PlannerError ? err.message : `Something went wrong: ${err.message}` }
    }
  })
  ipcMain.handle("apply-shrink", (_e, id, proposal) => {
    const task = findTask(id)
    const { task: small } = normalizeShrink(proposal)
    if (!task || task.done || !small.title || !small.first_step) return false
    task.shrunkFrom ??= task.title // remember the original, even after shrinking twice
    Object.assign(task, small)
    saveAndRefresh()
    return true
  })
  ipcMain.handle("update-settings", (_e, patch) => updateSettings(patch ?? {}))
  ipcMain.handle("hide", () => panel.hide())
}

// ---------- reminders ----------
function notify({ body, view }) {
  if (!Notification.isSupported()) return
  const n = new Notification({ title: APP_NAME, body, silent: false })
  notifications.add(n)
  n.on("click", () => showPanel(view ? { view } : {}))
  n.on("close", () => notifications.delete(n))
  n.show()
}

// ---------- focus timer ----------
/** Set a timer for the end of the running focus round (the 20s tick is only a backup). */
function armFocusTimer() {
  clearTimeout(focusTimer)
  const f = store.day(dateKey())?.focus
  if (f?.phase === "running") focusTimer = setTimeout(checkFocus, Math.max(0, Date.parse(f.endsAt) - Date.now()) + 200)
}

/** The round is over: ask "keep going?" with a notification, in the panel and on the bubble. */
function checkFocus() {
  const now = new Date()
  const day = store.day(dateKey(now))
  focusView(day, now) // drops a focus whose task was ticked off or replaced
  if (focusTimeUp(day, now)) {
    const v = focusView(day, now)
    store.save()
    if (v) {
      notify({ body: `${minutesIn(v.startedAt, now)} in on: ${v.title}. Nice. Keep going?` })
    }
    pushState()
  }
  armFocusTimer()
}

function tick() {
  const now = new Date()
  const key = dateKey(now)
  const day = store.day(key)
  bubble?.refresh() // back after "Hide bubble for 1 hour"
  checkFocus()

  if (checkinDue(day, store.data.settings, now)) {
    store.ensureDay(key).checkinPromptedAt = now.toISOString()
    store.save()
    notify({ body: "Good morning 👋 What are you doing today? Tell me and I'll make a short plan.", view: "checkin" })
    showPanel({ view: "checkin" })
  }

  let changed = false
  for (const task of dueTaskReminders(day, now)) {
    const at = dueAt(task, now)
    task.remindedFor = at.toISOString() // fire once per due time
    // Wait for an answer in the panel: snooze or dismiss gets logged, done doesn't.
    day.activeReminders = (day.activeReminders ?? []).filter((r) => r.taskId !== task.id)
    day.activeReminders.push({ taskId: task.id, type: "scheduled", date: key, time: hhmm(at) })
    notify({ body: `Time for: ${task.title}\nFirst step: ${task.first_step}  (~${task.estimate_min} min)` })
    changed = true
  }
  if (changed) saveAndRefresh()
}
