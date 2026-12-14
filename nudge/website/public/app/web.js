// The web host for Nudge's panel UI. In the desktop app, Electron's preload
// provides `window.nudge`; here this file does, with the same functions:
// plans come from /api/plan, everything is saved in this browser
// (localStorage), and reminders fire while the tab is open.
;(() => {
  const KEY = "nudge:web:v1"
  const KEEP_DAYS = 14
  const SNOOZE_CHOICES = [10, 30, 60]
  const TICK_MS = 20_000
  const S = window.NudgeScheduler // src/scheduler.js, shared with the desktop app

  const listeners = []
  let planning = false
  let data = load()

  // ---------- storage ----------
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY))
      if (d && typeof d.days === "object") return { settings: { name: "", ...d.settings }, days: d.days }
    } catch {}
    return { settings: { name: "" }, days: {} }
  }

  function save() {
    const keys = Object.keys(data.days).sort()
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete data.days[k]
    try {
      localStorage.setItem(KEY, JSON.stringify(data))
    } catch {}
  }

  // Another tab changed the plan: pick it up.
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) {
      data = load()
      push()
    }
  })

  // ---------- state for the panel UI ----------
  function snapshot(extra = {}) {
    const today = S.dateKey()
    return {
      today,
      day: data.days[today] ?? null,
      settings: { name: data.settings.name, checkinTime: "09:00", launchAtLogin: false },
      configMissing: [],
      envFile: "",
      planning,
      snoozeChoices: SNOOZE_CHOICES,
      shortcut: null,
      // What the web version can't do: hide itself, a scheduled check-in, launch at login.
      canHide: false,
      hasCheckinTime: false,
      canLaunchAtLogin: false,
      privacyNote:
        "Your plan is saved only in this browser. What you type goes through Nudge's server to an AI model once, to make the plan. Our server doesn't keep it. Keep this tab open to get reminders.",
      ...extra,
    }
  }

  function push(extra) {
    const s = snapshot(extra)
    for (const cb of listeners) cb(s)
  }

  const findTask = (id) => data.days[S.dateKey()]?.plan?.tasks.find((t) => t.id === id) ?? null
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`)
  const pad = (n) => String(n).padStart(2, "0")

  // ---------- making a plan ----------
  async function makePlan(text) {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "Tell me a little about your day first." }
    if (planning) return { ok: false, error: "Already making a plan…" }

    // Ask now, while the click still counts as the person's choice.
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {})

    planning = true
    push()
    const now = new Date()
    try {
      const res = await fetch("/api/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: text.slice(0, 2000),
          localDate: S.dateKey(now),
          localTime: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) return { ok: false, error: body.error || "Couldn't make your plan. Please try again." }

      const today = S.dateKey()
      const day = (data.days[today] ??= { input: "", plan: null, createdAt: null })
      day.input = text
      day.createdAt = new Date().toISOString()
      day.plan = {
        tasks: body.plan.tasks.map((t) => ({ ...t, id: newId(), done: false, snoozedUntil: null, remindedFor: null })),
        deferred: body.plan.deferred,
      }
      save()
      return { ok: true }
    } catch {
      return { ok: false, error: "Couldn't reach Nudge. Check your connection and try again." }
    } finally {
      planning = false
      push()
    }
  }

  // ---------- reminders (while this tab is open) ----------
  function remind(task) {
    const title = `Time for: ${task.title}`
    const body = `First step: ${task.first_step} (~${task.estimate_min} min)`
    if ("Notification" in window && Notification.permission === "granted") {
      try {
        const n = new Notification(title, { body, icon: "/favicon.svg", tag: task.id })
        n.onclick = () => window.focus()
      } catch {}
    }
    toast(title, body)
  }

  function toast(title, body) {
    let box = document.getElementById("web-toast")
    if (!box) {
      box = document.createElement("div")
      box.id = "web-toast"
      box.setAttribute("role", "status")
      document.body.append(box)
    }
    const item = document.createElement("div")
    item.className = "web-toast-item"
    const strong = document.createElement("strong")
    strong.textContent = title
    const p = document.createElement("p")
    p.textContent = body
    const close = document.createElement("button")
    close.textContent = "OK"
    close.addEventListener("click", () => item.remove())
    item.append(strong, p, close)
    box.append(item)
  }

  function tick() {
    const now = new Date()
    const day = data.days[S.dateKey(now)]
    const due = S.dueTaskReminders(day, now)
    for (const task of due) {
      task.remindedFor = S.dueAt(task, now).toISOString()
      remind(task)
    }
    if (due.length) {
      save()
      push()
    }
  }
  setInterval(tick, TICK_MS)
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && tick())

  // ---------- the bridge the panel UI expects ----------
  window.nudge = {
    getState: async () => snapshot(),
    makePlan,
    toggleDone: async (id) => {
      const task = findTask(id)
      if (!task) return
      task.done = !task.done
      save()
      push()
    },
    snooze: async (id, minutes) => {
      const task = findTask(id)
      if (!task || !SNOOZE_CHOICES.includes(minutes)) return
      task.snoozedUntil = new Date(Date.now() + minutes * 60_000).toISOString()
      save()
      push()
    },
    updateSettings: async (patch) => {
      if (typeof patch?.name === "string") data.settings.name = patch.name.trim().slice(0, 40)
      save()
      push()
    },
    hide: async () => {},
    onState: (cb) => listeners.push(cb),
  }

  // A way back to the website, outside the panel.
  const back = document.createElement("a")
  back.href = "/"
  back.className = "web-back"
  back.textContent = "← Nudge"
  document.body.append(back)

  setTimeout(tick, 1000)
})()
