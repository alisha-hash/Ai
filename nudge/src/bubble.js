// The floating bubble: a 56x56 always-on-top circle that opens Cue.
//
// It never takes focus: `focusable: false` (and on macOS a non-activating
// "panel" window), shown with showInactive(). Clicking it opens the panel, and
// only the panel takes focus. Dragging is done by hand (not CSS app-region),
// so clicks, double-clicks and right-clicks still reach the page.
const path = require("node:path")
const { BrowserWindow, Menu, ipcMain, screen } = require("electron")

const SIZE = 56
const MARGIN = 24 // from the screen edge on first launch
const HIDE_FOR_MS = 60 * 60 * 1000
const isMac = process.platform === "darwin"

/** Bottom-right of the primary screen, above the taskbar (the work area excludes it). */
function defaultPosition() {
  const { workArea: w } = screen.getPrimaryDisplay()
  return { x: w.x + w.width - SIZE - MARGIN, y: w.y + w.height - SIZE - MARGIN }
}

/** Keep the bubble fully inside the work area of the screen it's on. */
function clampToScreen({ x, y }) {
  const { workArea: w } = screen.getDisplayNearestPoint({ x: Math.round(x + SIZE / 2), y: Math.round(y + SIZE / 2) })
  return {
    x: Math.round(Math.min(Math.max(x, w.x), w.x + w.width - SIZE)),
    y: Math.round(Math.min(Math.max(y, w.y), w.y + w.height - SIZE)),
  }
}

/** A saved spot is only reused if it's still on a connected screen. */
function isOnAScreen({ x, y }) {
  return screen.getAllDisplays().some(({ workArea: w }) => x >= w.x && y >= w.y && x + SIZE <= w.x + w.width && y + SIZE <= w.y + w.height)
}

/**
 * Create the bubble. Throws if the window can't be created; reports later
 * failures (page didn't load, renderer crashed) through onError.
 *
 * @param {object} o
 * @param {import('./store').Store} o.store  bubble state lives in store.data.bubble
 * @param {(opts: {anchor: Electron.Rectangle, focusInput: boolean}) => void} o.open
 * @param {() => void} o.quit
 * @param {() => void} o.onChange  bubble shown/hidden (e.g. to refresh the tray menu)
 * @param {(err: Error) => void} o.onError
 */
function createBubble({ store, open, quit, onChange, onError }) {
  const state = (store.data.bubble ??= { x: null, y: null, hiddenUntil: null })
  const saved = { x: state.x, y: state.y }
  const start = Number.isFinite(saved.x) && Number.isFinite(saved.y) && isOnAScreen(saved) ? saved : defaultPosition()

  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    x: start.x,
    y: start.y,
    show: false,
    transparent: true,
    backgroundColor: "#00000000",
    frame: false,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false, // never steal focus from the app you're in
    acceptFirstMouse: true, // macOS: the first click works without activating Cue
    ...(isMac ? { type: "panel" } : {}), // macOS: non-activating panel, never in the dock
    webPreferences: {
      preload: path.join(__dirname, "bubble-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  // Above normal windows (and the macOS menu bar / Windows taskbar when focused).
  win.setAlwaysOnTop(true, isMac ? "floating" : "screen-saver")
  if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  win.webContents.on("did-fail-load", (_e, code, desc) => onError(new Error(`bubble page failed to load (${code} ${desc})`)))
  win.webContents.on("render-process-gone", (_e, d) => onError(new Error(`bubble renderer gone (${d.reason})`)))
  win.webContents.on("will-navigate", (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  win.loadFile(path.join(__dirname, "renderer", "bubble.html"))
  // The focus timer, drawn by the bubble page as a ring. Re-sent if the page reloads.
  let focus = null
  function setFocus(next) {
    focus = next ?? null
    if (!win.isDestroyed()) win.webContents.send("bubble:focus", focus)
  }
  win.webContents.on("did-finish-load", () => setFocus(focus))

  win.once("ready-to-show", () => {
    if (!isHidden()) win.showInactive()
    onChange()
  })

  function isHidden() {
    return !!state.hiddenUntil && Date.parse(state.hiddenUntil) > Date.now()
  }

  function setPos(p) {
    // setBounds (not setPosition) so mixed-DPI screens can't change its size.
    win.setBounds({ ...p, width: SIZE, height: SIZE })
  }

  function save() {
    const [x, y] = win.getPosition()
    state.x = x
    state.y = y
    store.save()
  }

  function show() {
    state.hiddenUntil = null
    store.save()
    if (!win.isDestroyed()) {
      const [x, y] = win.getPosition()
      setPos(clampToScreen({ x, y }))
      win.showInactive()
    }
    onChange()
  }

  function hideForAnHour() {
    state.hiddenUntil = new Date(Date.now() + HIDE_FOR_MS).toISOString()
    store.save()
    win.hide()
    onChange()
  }

  /** Called on Cue's timer: bring the bubble back once its hour is up. */
  function refresh() {
    if (state.hiddenUntil && !isHidden()) show()
  }

  // ----- messages from the bubble page (only from this window) -----
  const fromBubble = (handler) => (e, ...args) => {
    if (!win.isDestroyed() && e.sender === win.webContents) handler(...args)
  }
  let drag = null
  const handlers = {
    "bubble:drag-start": fromBubble(() => {
      const c = screen.getCursorScreenPoint()
      const [x, y] = win.getPosition()
      drag = { dx: c.x - x, dy: c.y - y }
    }),
    "bubble:drag-move": fromBubble(() => {
      if (!drag) return
      const c = screen.getCursorScreenPoint()
      setPos({ x: c.x - drag.dx, y: c.y - drag.dy })
    }),
    "bubble:drag-end": fromBubble(() => {
      if (!drag) return
      drag = null
      const [x, y] = win.getPosition()
      setPos(clampToScreen({ x, y }))
      save()
    }),
    "bubble:open": fromBubble((focusInput) => open({ anchor: win.getBounds(), focusInput: focusInput === true })),
    "bubble:menu": fromBubble(() => {
      Menu.buildFromTemplate([
        { label: "Open Cue", click: () => open({ anchor: win.getBounds(), focusInput: false }) },
        { label: "Ignore log", click: () => open({ anchor: win.getBounds(), focusInput: false, view: "insights" }) },
        { label: "Hide bubble for 1 hour", click: hideForAnHour },
        { type: "separator" },
        { label: "Quit", click: quit },
      ]).popup({ window: win })
    }),
  }
  for (const [channel, handler] of Object.entries(handlers)) ipcMain.on(channel, handler)
  win.on("closed", () => {
    for (const [channel, handler] of Object.entries(handlers)) ipcMain.removeListener(channel, handler)
  })

  // If a screen is unplugged or resized, pull the bubble back onto one.
  const recheck = () => {
    if (win.isDestroyed()) return
    const [x, y] = win.getPosition()
    if (!isOnAScreen({ x, y })) {
      setPos(clampToScreen(isOnAScreen(defaultPosition()) ? defaultPosition() : { x, y }))
      save()
    }
  }
  screen.on("display-removed", recheck)
  screen.on("display-metrics-changed", recheck)

  return {
    window: win,
    isVisible: () => !win.isDestroyed() && win.isVisible(),
    isHidden,
    bounds: () => win.getBounds(),
    show,
    hideForAnHour,
    refresh,
    setFocus,
  }
}

module.exports = { createBubble, BUBBLE_SIZE: SIZE }
