// Nudge: a floating bubble (plus a tray icon as backup) that opens a small panel.
// Asks what you're doing today, turns it into a short plan with an LLM, and
// reminds you at the right times.
const fs = require("node:fs")
const path = require("node:path")
const crypto = require("node:crypto")
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage, screen, powerMonitor, globalShortcut } = require("electron")
const OpenAI = require("openai")

const { loadConfig } = require("./config")
const { Store } = require("./store")
const { createPlan, PlannerError } = require("./planner")
const { dateKey, dueAt, dueTaskReminders, checkinDue } = require("./scheduler")
const { createBubble } = require("./bubble")
const { placePanel } = require("./placement")

const PANEL = { width: 390, height: 640 }
const SHORTCUT = "CommandOrControl+Shift+Space" // open/close Nudge from anywhere
const SHORTCUT_LABEL = process.platform === "darwin" ? "⌘⇧Space" : "Ctrl+Shift+Space"
const STARTED_HIDDEN = process.argv.includes("--hidden") // set when launched at login
const TICK_MS = 20_000
const SNOOZE_CHOICES = [10, 30, 60]

let tray = null
let panel = null
let bubble = null // null if the bubble couldn't be created: the tray is the way in
let store = null
let config = null
let client = null
let planning = false
let shortcutOk = false
let hiddenByBlurAt = 0
const notifications = new Set() // keep references so click handlers survive GC

// ---------- log ----------
// Errors go to the console and to nudge.log in the user data folder.
function log(level, message, err) {
  const line = `${new Date().toISOString()} [${level}] ${message}${err ? `: ${err.stack || err}` : ""}`
  ;(level === "error" ? console.error : console.log)(line)
  try {
    fs.appendFileSync(path.join(app.getPath("userData"), "nudge.log"), line + "\n")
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
  app.setAppUserModelId(app.isPackaged ? "com.nudge.app" : process.execPath) // Windows notifications
  if (process.platform === "darwin") app.dock?.hide()

  config = loadConfig(app.getPath("userData"))
  if (!config.missing.length) {
    client = new OpenAI({ baseURL: config.baseURL, apiKey: config.apiKey, timeout: 45_000, maxRetries: 1 })
  }
  store = new Store(path.join(app.getPath("userData"), "nudge-data.json"))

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
      open: ({ anchor, focusInput }) => showPanel({ anchor, focusInput }),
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
  tray.setToolTip("Nudge")
  tray.on("click", () => togglePanel({ anchor: tray.getBounds() }))
  refreshTrayMenu()
}

function refreshTrayMenu() {
  const plan = store.day(dateKey())?.plan
  const next = plan?.tasks.find((t) => !t.done)
  const hint = shortcutOk ? ` (${SHORTCUT_LABEL})` : ""
  tray.setToolTip(next ? `Nudge: next up, ${next.title}${hint}` : `Nudge${hint}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Nudge", accelerator: shortcutOk ? SHORTCUT : undefined, click: () => showPanel() },
      { label: plan ? "Redo today's plan" : "Plan my day", click: () => showPanel({ view: "checkin" }) },
      ...(bubble && bubble.isHidden() ? [{ label: "Show the bubble", click: () => bubble.show() }] : []),
      { type: "separator" },
      {
        label: "Launch at login",
        type: "checkbox",
        checked: store.data.settings.launchAtLogin,
        click: (item) => updateSettings({ launchAtLogin: item.checked }),
      },
      { type: "separator" },
      { label: "Quit Nudge", click: quit },
    ])
  )
}

// ---------- panel ----------
function createPanel() {
  panel = new BrowserWindow({
    ...PANEL,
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
 * Only now does Nudge take focus (the bubble never does).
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
  const key = dateKey()
  return {
    today: key,
    day: store.day(key),
    settings: store.data.settings,
    configMissing: config.missing,
    envFile: config.envFiles[0],
    planning,
    snoozeChoices: SNOOZE_CHOICES,
    shortcut: shortcutOk ? SHORTCUT_LABEL : null,
    ...extra,
  }
}

function pushState(extra) {
  if (panel && !panel.isDestroyed()) panel.webContents.send("state", snapshot(extra))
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

function registerIpc() {
  ipcMain.handle("get-state", () => snapshot())

  ipcMain.handle("make-plan", async (_e, text) => {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "Tell me a little about your day first." }
    if (!client) return { ok: false, error: `Add ${config.missing.join(", ")} to your .env file, then restart Nudge.` }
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
      saveAndRefresh()
    }
  })

  ipcMain.handle("snooze", (_e, id, minutes) => {
    const task = findTask(id)
    if (task && SNOOZE_CHOICES.includes(minutes)) {
      task.snoozedUntil = new Date(Date.now() + minutes * 60_000).toISOString()
      saveAndRefresh()
    }
  })

  ipcMain.handle("update-settings", (_e, patch) => updateSettings(patch ?? {}))
  ipcMain.handle("hide", () => panel.hide())
}

// ---------- reminders ----------
function notify({ title, body, view }) {
  if (!Notification.isSupported()) return
  const n = new Notification({ title, body, silent: false })
  notifications.add(n)
  n.on("click", () => showPanel(view ? { view } : {}))
  n.on("close", () => notifications.delete(n))
  n.show()
}

function tick() {
  const now = new Date()
  const key = dateKey(now)
  const day = store.day(key)
  bubble?.refresh() // back after "Hide bubble for 1 hour"

  if (checkinDue(day, store.data.settings, now)) {
    store.ensureDay(key).checkinPromptedAt = now.toISOString()
    store.save()
    notify({ title: "Good morning 👋", body: "What are you doing today? Tell me and I'll make a short plan.", view: "checkin" })
    showPanel({ view: "checkin" })
  }

  let changed = false
  for (const task of dueTaskReminders(day, now)) {
    task.remindedFor = dueAt(task, now).toISOString() // fire once per due time
    notify({
      title: `Time for: ${task.title}`,
      body: `First step: ${task.first_step}  (~${task.estimate_min} min)`,
    })
    changed = true
  }
  if (changed) saveAndRefresh()
}
