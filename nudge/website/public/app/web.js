// The web host for Cue's panel UI. In the desktop app, Electron's preload
// provides `window.cue`; here this file does, with the same functions:
// plans come from /api/plan, everything is saved in this browser
// (localStorage), and reminders fire while the tab is open.
;(() => {
  const KEY = "cue:web:v1"
  const LOG_KEY = "cue:ignore-log:v1"
  const OLD_KEY = "nudge:web:v1" // from when the app was called Nudge: copied once, then left alone
  const KEEP_DAYS = 14
  const SNOOZE_CHOICES = [10, 30, 60]
  const TICK_MS = 20_000
  const S = window.CueScheduler // src/scheduler.js, shared with the desktop app
  const L = window.CueIgnoreLog // src/ignorelog.js, shared with the desktop app
  const F = window.CueFocus // src/focus.js, shared with the desktop app

  const listeners = []
  let planning = false
  migrateOldKey()
  let data = load()
  let ignoreLog = loadLog()

  // ---------- storage ----------
  function migrateOldKey() {
    try {
      if (localStorage.getItem(KEY) === null && localStorage.getItem(OLD_KEY) !== null) {
        localStorage.setItem(KEY, localStorage.getItem(OLD_KEY))
      }
    } catch {}
  }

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

  function loadLog() {
    try {
      const list = JSON.parse(localStorage.getItem(LOG_KEY))
      if (Array.isArray(list)) return L.prune(list)
    } catch {}
    return []
  }

  function saveLog() {
    try {
      localStorage.setItem(LOG_KEY, JSON.stringify(ignoreLog))
    } catch {}
  }

  // Another tab changed the plan or the log: pick it up.
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) data = load()
    else if (e.key === LOG_KEY) ignoreLog = loadLog()
    else return
    push()
  })

  // ---------- state for the panel UI ----------
  function snapshot(extra = {}) {
    const now = new Date()
    const today = S.dateKey(now)
    const day = data.days[today] ?? null
    return {
      today,
      day,
      settings: { name: data.settings.name, checkinTime: "09:00", launchAtLogin: false },
      configMissing: [],
      envFile: "",
      planning,
      snoozeChoices: SNOOZE_CHOICES,
      shortcut: null,
      reminders: waitingReminders(day),
      putOff: putOffByTask(day, now),
      reasons: L.REASONS.map((id) => ({ id, label: L.REASON_LABELS[id] })),
      focus: F.focusView(day, now),
      canShrink: true,
      canPopOut, // can this browser pin Cue on top of other windows?
      poppedOut: !!pip,
      // What the web version can't do: hide itself, a scheduled check-in, launch at login.
      canHide: false,
      hasCheckinTime: false,
      canLaunchAtLogin: false,
      privacyNote:
        "Your plan is saved only in this browser. What you type goes through Cue's server to an AI model once, to make the plan. Our server doesn't keep it. Keep this tab open to get reminders.",
      ...extra,
    }
  }

  function push(extra) {
    const s = snapshot(extra)
    for (const cb of listeners) cb(s)
    if (pip) renderPip(s)
  }

  const findTask = (id) => data.days[S.dateKey()]?.plan?.tasks.find((t) => t.id === id) ?? null
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`)
  const pad = (n) => String(n).padStart(2, "0")
  const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

  // ---------- reminders waiting for an answer, and the ignore log ----------
  function waitingReminders(day) {
    const tasks = day?.plan?.tasks ?? []
    return (day?.activeReminders ?? [])
      .map((r) => ({ r, task: tasks.find((t) => t.id === r.taskId) }))
      .filter(({ task }) => task && !task.done)
      .map(({ r, task }) => ({ taskId: task.id, time: r.time, title: task.title, first_step: task.first_step, estimate_min: task.estimate_min }))
  }

  function putOffByTask(day, now) {
    const counts = L.ignoredCounts(ignoreLog, now)
    const out = {}
    for (const task of day?.plan?.tasks ?? []) {
      const n = L.putOffCount(counts, task.title)
      if (n) out[task.id] = n
    }
    return out
  }

  function takeReminder(taskId) {
    const list = data.days[S.dateKey()]?.activeReminders
    const i = list ? list.findIndex((r) => r.taskId === taskId) : -1
    return i < 0 ? null : list.splice(i, 1)[0]
  }

  function logIgnored(task, reminder) {
    try {
      ignoreLog.push(L.makeEntry({ taskTitle: task.title, reminderType: reminder.type, date: reminder.date, time: reminder.time }))
      saveLog()
      return ignoreLog.length - 1
    } catch {
      return null
    }
  }

  // ---------- making a plan ----------
  async function makePlan(text) {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "Tell me a little about your day first." }
    if (planning) return { ok: false, error: "Already making a plan…" }

    // Ask now, while the click still counts as the person's choice: pin Cue to the
    // screen (unless they closed it before), and allow notifications.
    if (canPopOut && !pip && !pipClosedByUser) popOut()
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
          localTime: hhmm(now),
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
      day.activeReminders = []
      delete day.focus
      save()
      armFocusTimer()
      return { ok: true }
    } catch {
      return { ok: false, error: "Couldn't reach Cue. Check your connection and try again." }
    } finally {
      planning = false
      push()
    }
  }

  // ---------- reminders (while this tab is open) ----------
  function remind(task) {
    if ("Notification" in window && Notification.permission === "granted") {
      try {
        const n = new Notification("Cue", {
          body: `Time for: ${task.title}\nFirst step: ${task.first_step} (~${task.estimate_min} min)`,
          icon: "/favicon.svg",
          tag: task.id,
        })
        n.onclick = () => window.focus()
      } catch {}
    }
  }

  // ---------- "Start with me": the focus timer ----------
  let focusTimer = null
  function armFocusTimer() {
    clearTimeout(focusTimer)
    const f = data.days[S.dateKey()]?.focus
    if (f?.phase === "running") focusTimer = setTimeout(checkFocus, Math.max(0, Date.parse(f.endsAt) - Date.now()) + 200)
  }

  /** The round is over: ask "keep going?" (notification, panel and pinned window). */
  function checkFocus() {
    const now = new Date()
    const day = data.days[S.dateKey(now)]
    F.focusView(day, now) // drops a focus whose task was ticked off
    if (F.focusTimeUp(day, now)) {
      const v = F.focusView(day, now)
      save()
      if (v && "Notification" in window && Notification.permission === "granted") {
        try {
          new Notification("Cue", { body: `${F.minutesIn(v.startedAt, now)} in on: ${v.title}. Nice. Keep going?`, icon: "/favicon.svg", tag: "cue-focus" })
        } catch {}
      }
      push()
    }
    armFocusTimer()
  }

  function tick() {
    const now = new Date()
    const key = S.dateKey(now)
    const day = data.days[key]
    checkFocus()
    const due = S.dueTaskReminders(day, now)
    for (const task of due) {
      const at = S.dueAt(task, now)
      task.remindedFor = at.toISOString()
      // Shown at the top of the plan until it's answered (done, snooze or dismiss).
      day.activeReminders = (day.activeReminders ?? []).filter((r) => r.taskId !== task.id)
      day.activeReminders.push({ taskId: task.id, type: "scheduled", date: key, time: hhmm(at) })
      remind(task)
    }
    if (due.length) {
      save()
      push()
    }
  }
  setInterval(tick, TICK_MS)
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && tick())

  // ---------- the pinned window ----------
  // Chrome and Edge (on computers) can open a small window that stays on top of
  // every other app, even with the browser minimized: Document Picture-in-Picture.
  // It's the web version's bubble: next task, and reminders with one-tap answers.
  const canPopOut = "documentPictureInPicture" in window
  let pip = null // the open pinned window
  let pipClosedByUser = false // closed it once: don't reopen it on every plan
  let pipWhy = null // { logIndex, timer } for the optional reason

  async function popOut() {
    if (!canPopOut) return false
    if (pip) return true
    let win
    try {
      win = await window.documentPictureInPicture.requestWindow({ width: 360, height: 210 })
    } catch {
      return false
    }
    pip = win
    buildPip(win.document)
    win.addEventListener("pagehide", () => {
      pip = null
      pipClosedByUser = true
      push()
    })
    push()
    return true
  }

  const PIP_HTML = `
    <main class="pip">
      <div class="orb" aria-hidden="true"></div>
      <section class="info">
        <p class="label" id="label"></p>
        <p class="title" id="title"></p>
        <p class="step" id="step"></p>
        <div class="actions" id="actions">
          <button id="start" class="primary">▶ Start · 5 min</button>
          <button id="keep" class="primary">Keep going · 10 min</button>
          <button id="done">Done</button>
          <button id="more">+5 min</button>
          <button id="snooze">Snooze 10m</button>
          <button id="dismiss">Dismiss</button>
          <button id="stop">Stop</button>
        </div>
        <div class="why" id="why" hidden>
          <p class="why-text" id="why-text">Why? <span>Optional</span></p>
          <div class="chips" id="chips"></div>
        </div>
      </section>
    </main>`

  function buildPip(doc) {
    doc.title = "Cue"
    const css = doc.createElement("link")
    css.rel = "stylesheet"
    css.href = new URL("/app/popout.css", location.href).href
    doc.head.append(css)
    doc.body.innerHTML = PIP_HTML // fixed markup; task text is only ever set with textContent
    const $ = (id) => doc.getElementById(id)
    const current = () => pip?.__shown // the task the window is showing
    const focusing = () => !!data.days[S.dateKey()]?.focus
    $("start").addEventListener("click", () => current() && window.cue.startFocus(current().id))
    $("keep").addEventListener("click", () => window.cue.extendFocus(10))
    $("more").addEventListener("click", () => window.cue.extendFocus(5))
    $("stop").addEventListener("click", () => window.cue.endFocus(false))
    $("done").addEventListener("click", () => {
      if (focusing()) window.cue.endFocus(true)
      else if (current()) window.cue.toggleDone(current().id)
    })
    $("snooze").addEventListener("click", async () => current() && pipOfferWhy(await window.cue.snooze(current().id, SNOOZE_CHOICES[0])))
    $("dismiss").addEventListener("click", async () => current() && pipOfferWhy(await window.cue.dismissReminder(current().id)))
    for (const id of L.REASONS) {
      const b = doc.createElement("button")
      b.textContent = L.REASON_LABELS[id]
      b.addEventListener("click", async () => {
        if (!pipWhy) return
        clearTimeout(pipWhy.timer)
        await window.cue.setIgnoreReason(pipWhy.logIndex, id)
        $("why-text").textContent = "Noted. Thanks."
        $("chips").hidden = true
        pipWhy.timer = setTimeout(pipHideWhy, 1500)
      })
      $("chips").append(b)
    }
  }

  function pipOfferWhy(result) {
    if (!pip || result?.logIndex == null) return
    const doc = pip.document
    clearTimeout(pipWhy?.timer)
    pipWhy = { logIndex: result.logIndex, timer: setTimeout(pipHideWhy, 15_000) }
    doc.getElementById("why-text").replaceChildren("Why? ", Object.assign(doc.createElement("span"), { textContent: "Optional" }))
    doc.getElementById("chips").hidden = false
    doc.getElementById("why").hidden = false
    renderPip(snapshot())
  }

  function pipHideWhy() {
    clearTimeout(pipWhy?.timer)
    pipWhy = null
    if (pip) {
      pip.document.getElementById("why").hidden = true
      renderPip(snapshot())
    }
  }

  const clock = (d) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  function untilText(due, now) {
    const min = Math.round((due - now) / 60_000)
    if (min <= 0) return "now"
    if (min < 60) return `in ${min} min`
    return `in ${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ""}`.trim()
  }

  function renderPip(s) {
    if (!pip) return
    const doc = pip.document
    const $ = (id) => doc.getElementById(id)
    const now = new Date()
    const tasks = s.day?.plan?.tasks ?? []
    const reminder = s.reminders?.[0]
    // Next up: the soonest task still ahead; else whatever is left for today.
    const open = tasks.filter((t) => !t.done)
    const upcoming = open
      .map((t) => ({ t, due: S.dueAt(t, now) }))
      .filter(({ due }) => due && due > now)
      .sort((a, b) => a.due - b.due)[0]?.t
    const next = upcoming ?? open[0]
    const focus = s.focus
    const task = focus ? tasks.find((t) => t.id === focus.taskId) : reminder ? tasks.find((t) => t.id === reminder.taskId) : next
    pip.__shown = task ?? null

    const checkin = focus?.phase === "checkin"
    doc.body.classList.toggle("ringing", (!!reminder && !focus) || checkin)
    doc.body.classList.toggle("focusing", !!focus && !checkin)
    $("actions").hidden = !task || !!pipWhy
    // Which buttons, by mode: focusing / time's up / reminder waiting / just showing what's next.
    const show = focus ? (checkin ? ["keep", "done", "stop"] : ["done", "more", "stop"]) : reminder ? ["start", "done", "snooze", "dismiss"] : ["start", "done"]
    for (const id of ["start", "keep", "done", "more", "snooze", "dismiss", "stop"]) $(id).hidden = !show.includes(id)

    if (focus) {
      const left = checkin ? 0 : Math.max(0, Date.parse(focus.endsAt) - now.getTime())
      $("label").textContent = checkin ? `${F.minutesIn(focus.startedAt, now)} in. Keep going?` : `Focus · ${F.formatRemaining(left)} left`
    } else if (reminder) {
      $("label").textContent = `Time to start · ${clock(S.dueAt(task, now) ?? now)}`
    } else if (upcoming) {
      const due = S.dueAt(upcoming, now)
      $("label").textContent = `Next up · ${clock(due)} (${untilText(due, now)})`
    } else if (next) {
      $("label").textContent = "Still on today"
    } else {
      $("label").textContent = tasks.length ? "All done" : "No plan yet"
    }
    $("title").textContent = task ? task.title : tasks.length ? "That's today. Nice work." : "Tell Cue about your day in the tab."
    $("step").textContent = task ? `Start: ${task.first_step}` : ""
  }
  setInterval(() => pip && renderPip(snapshot()), 1000) // keep the countdown and "in 12 min" fresh

  // ---------- the bridge the panel UI expects ----------
  window.cue = {
    getState: async () => snapshot(),
    makePlan,
    toggleDone: async (id) => {
      const task = findTask(id)
      if (!task) return
      task.done = !task.done
      if (task.done) {
        takeReminder(id)
        const day = data.days[S.dateKey()]
        if (day.focus?.taskId === id) delete day.focus
      }
      save()
      push()
      armFocusTimer()
    },
    snooze: async (id, minutes) => {
      const task = findTask(id)
      if (!task || !SNOOZE_CHOICES.includes(minutes)) return {}
      task.snoozedUntil = new Date(Date.now() + minutes * 60_000).toISOString()
      const reminder = takeReminder(id)
      const logIndex = reminder ? logIgnored(task, reminder) : null
      save()
      push()
      return { logIndex }
    },
    dismissReminder: async (id) => {
      const task = findTask(id)
      const reminder = takeReminder(id)
      if (!task || !reminder) return {}
      const logIndex = logIgnored(task, reminder)
      save()
      push()
      return { logIndex }
    },
    setIgnoreReason: async (index, reason) => {
      if (!L.REASONS.includes(reason) || !L.setReason(ignoreLog, index, reason)) return false
      saveLog()
      return true
    },
    getIgnoreSummary: async () => L.summarize(ignoreLog),
    startFocus: async (id) => {
      if (!F.startFocus(data.days[S.dateKey()], id, new Date())) return false
      save()
      push()
      armFocusTimer()
      return true
    },
    extendFocus: async (minutes) => {
      if (!F.extendFocus(data.days[S.dateKey()], new Date(), [5, 10].includes(minutes) ? minutes : undefined)) return false
      save()
      push()
      armFocusTimer()
      return true
    },
    endFocus: async (done) => {
      if (!F.endFocus(data.days[S.dateKey()], { done: done === true })) return false
      save()
      push()
      armFocusTimer()
      return true
    },
    shrinkTask: async (id) => {
      const task = findTask(id)
      if (!task || task.done) return { ok: false, error: "That task isn't in today's plan any more." }
      try {
        const res = await fetch("/api/shrink", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ task: { title: task.title, first_step: task.first_step, estimate_min: task.estimate_min } }),
        })
        const body = await res.json().catch(() => ({}))
        return res.ok && body.proposal ? { ok: true, proposal: body.proposal } : { ok: false, error: body.error || "Couldn't shrink it. Please try again." }
      } catch {
        return { ok: false, error: "Couldn't reach Cue. Check your connection and try again." }
      }
    },
    applyShrink: async (id, p) => {
      const task = findTask(id)
      const title = typeof p?.title === "string" ? p.title.trim().slice(0, 120) : ""
      const step = typeof p?.first_step === "string" ? p.first_step.trim().slice(0, 200) : ""
      if (!task || task.done || !title || !step) return false
      task.shrunkFrom ??= task.title
      task.title = title
      task.first_step = step
      task.estimate_min = Math.min(10, Math.max(2, Math.round(Number(p.estimate_min)) || 5))
      save()
      push()
      return true
    },
    updateSettings: async (patch) => {
      if (typeof patch?.name === "string") data.settings.name = patch.name.trim().slice(0, 40)
      save()
      push()
    },
    hide: async () => {},
    popOut,
    onState: (cb) => listeners.push(cb),
  }

  // A way back to the website, outside the panel.
  const back = document.createElement("a")
  back.href = "/"
  back.className = "web-back"
  back.textContent = "← Cue"
  document.body.append(back)

  setTimeout(tick, 1000)
  armFocusTimer()
})()
