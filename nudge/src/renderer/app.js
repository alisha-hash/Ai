// Panel UI. Plain DOM; model output is only ever set via textContent.
// `window.cue` is the host bridge: Electron's preload, or web.js in the browser.
const $ = (id) => document.getElementById(id)
const api = window.cue

let state = null
let view = null // "config" | "checkin" | "plan" | "settings" | "insights"
let redoing = false // editing today's plan from scratch
let reminder = null // the waiting reminder shown at the top of the plan
let why = null // { logIndex, taskId, timer }: the optional reason picker after a snooze/dismiss
let shrink = null // { taskId, from, proposal }: the "Shrink it" card
let focusTimer = null // redraws the focus countdown every second

const VIEWS = ["config", "checkin", "plan", "settings", "insights"]
const WHY_SECONDS = 15 // the reason picker goes away on its own: no extra tap needed

function show(name) {
  view = name
  document.body.dataset.view = name
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== name
  $("composer").hidden = !(name === "checkin" || name === "plan")
  if (name === "checkin") setTimeout(() => $("input").focus(), 0)
}

function hello() {
  const name = state.settings.name
  return name ? `Hello ${name}` : "Hello"
}

function headline() {
  const h = new Date().getHours()
  if (redoing) return "What's changed today?"
  if (h < 12) return "What are you doing today?"
  if (h < 17) return "What's left on today?"
  return "What's still on for tonight?"
}

function formatDate(key) {
  const [y, m, d] = key.split("-").map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })
}

const clock = (date) => date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

function formatTime(hhmm) {
  if (!hhmm) return ""
  const [h, m] = hhmm.split(":").map(Number)
  return clock(new Date(2000, 0, 1, h, m))
}

function pickView(requested) {
  if (state.configMissing.length) return "config"
  if (requested) return requested
  if (view === "settings" || view === "insights") return view
  if (redoing) return "checkin"
  return state.day?.plan ? "plan" : "checkin"
}

function textItem(tag, text) {
  const el = document.createElement(tag)
  el.textContent = text
  return el
}

function render(requestedView) {
  const plan = state.day?.plan
  $("date").textContent = formatDate(state.today)
  document.body.classList.toggle("thinking", state.planning)

  // Setup
  $("config-missing").replaceChildren(...state.configMissing.map((n) => textItem("li", `${n}=`)))
  $("config-path").textContent = state.envFile

  // Check-in
  $("hello").textContent = hello()
  $("headline").textContent = state.planning ? "Making your plan…" : headline()
  $("checkin-hint").textContent = state.planning
    ? "Picking your top 3 and the first step for each."
    : "Brain-dump it. Messy is fine. I'll pick the top 3 and remind you."

  // Plan
  $("plan-hello").textContent = hello()
  const next = plan?.tasks.find((t) => !t.done)
  $("task-list").replaceChildren(...(plan?.tasks ?? []).map((t) => renderTask(t, t === next)))
  $("plan-empty").hidden = !plan || plan.tasks.length > 0
  $("deferred-wrap").hidden = !plan?.deferred.length
  $("deferred-list").replaceChildren(...(plan?.deferred ?? []).map((d) => textItem("li", d)))
  renderReminder()
  renderPopout()
  renderFocus()

  // Settings. Optional flags let another host (the web version) hide what it can't do.
  $("close-btn").hidden = state.canHide === false
  $("checkin-time-field").hidden = state.hasCheckinTime === false
  $("launch-at-login-field").hidden = state.canLaunchAtLogin === false
  if (state.privacyNote) $("privacy-note").textContent = state.privacyNote
  if (document.activeElement !== $("name")) $("name").value = state.settings.name
  $("checkin-time").value = state.settings.checkinTime
  $("launch-at-login").checked = state.settings.launchAtLogin
  $("shortcut-hint").textContent = state.shortcut ? `Open Cue from anywhere with ${state.shortcut}.` : ""

  const nextView = pickView(requestedView)
  // Composer
  const input = $("input")
  input.disabled = state.planning
  $("send-btn").disabled = state.planning
  input.placeholder = nextView === "plan" ? "Anything changed? Tell me…" : "Tell me about your day…"
  $("send-btn").title = nextView === "plan" ? "Update my plan (Enter)" : "Make my plan (Enter)"

  show(nextView)
  autosize()
  if (nextView === "insights") loadInsights()
}

// ---------- web version: the pinned window ----------
// canPopOut: true = this browser can pin Cue on top of other windows, false = it can't,
// undefined = not relevant (the desktop app has its own bubble).
function renderPopout() {
  const can = state.canPopOut
  $("popout").hidden = can === undefined || state.poppedOut === true || !state.day?.plan
  $("popout-btn").hidden = can !== true
  $("popout-hint").textContent =
    can === true
      ? "A small window that stays on top of your other apps and reminds you, even with the browser minimized."
      : "Keep this tab open to get reminders. To keep Cue on top of your other windows, open this page in Chrome or Edge on a computer."
}

// ---------- reminders and the ignore log ----------
function renderReminder() {
  reminder = state.reminders?.[0] ?? null
  $("reminder").hidden = !reminder
  if (!reminder) return
  $("reminder-time").textContent = formatTime(reminder.time)
  $("reminder-title").textContent = reminder.title
  $("reminder-step").textContent = `${reminder.first_step} (~${reminder.estimate_min} min)`
  $("reminder-snooze").textContent = `Snooze ${state.snoozeChoices[0]}m`
}

/** After a reminder was snoozed or dismissed (and logged), offer the optional reasons. */
function offerWhy(result, taskId) {
  if (result?.logIndex == null) return
  clearTimeout(why?.timer)
  why = { logIndex: result.logIndex, taskId, timer: setTimeout(hideWhy, WHY_SECONDS * 1000) }
  $("why-text").textContent = "Why?"
  $("why-chips").hidden = false
  $("why-shrink").hidden = true
  $("why").hidden = false
}

function hideWhy() {
  clearTimeout(why?.timer)
  why = null
  $("why").hidden = true
}

function buildWhyChips(reasons) {
  $("why-chips").replaceChildren(
    ...reasons.map(({ id, label }) => {
      const b = textItem("button", label)
      b.className = "why-chip"
      b.addEventListener("click", async () => {
        if (!why) return
        const { logIndex } = why
        clearTimeout(why.timer)
        await api.setIgnoreReason(logIndex, id)
        $("why-chips").hidden = true
        // "Too big" is exactly what Shrink it is for: offer it (still optional).
        const task = state.day?.plan?.tasks.find((t) => t.id === why.taskId)
        if (id === "too_big" && state.canShrink && task && !task.done) {
          $("why-text").textContent = "Noted. Want a smaller version?"
          $("why-shrink").hidden = false
          why.timer = setTimeout(hideWhy, 12_000)
        } else {
          $("why-text").textContent = "Noted. Thanks."
          why.timer = setTimeout(hideWhy, 1500)
        }
      })
      return b
    })
  )
}

// ---------- "Shrink it" ----------
async function startShrink(task) {
  hideWhy()
  shrink = { taskId: task.id, from: task.title, proposal: null }
  $("shrink-from").textContent = `"${task.title}"`
  $("shrink-status").textContent = "Making it smaller…"
  $("shrink-status").hidden = false
  $("shrink-proposal").hidden = true
  $("shrink-close").hidden = true
  $("shrink").hidden = false
  const result = await api.shrinkTask(task.id)
  if (shrink?.taskId !== task.id) return // closed or replaced meanwhile
  if (result.ok) {
    shrink.proposal = result.proposal
    $("shrink-status").hidden = true
    $("shrink-title").textContent = `${result.proposal.title} (~${result.proposal.estimate_min} min)`
    $("shrink-step").textContent = result.proposal.first_step
    $("shrink-proposal").hidden = false
  } else {
    $("shrink-status").textContent = result.error || "Couldn't shrink it. Try again in a moment."
    $("shrink-close").hidden = false
  }
}

function closeShrink() {
  shrink = null
  $("shrink").hidden = true
}

// ---------- "Start with me" ----------
function renderFocus() {
  const f = state.focus
  $("focus").hidden = !f
  clearInterval(focusTimer)
  if (!f) return
  $("focus-title").textContent = f.title
  $("focus-step").textContent = f.first_step
  const checkin = f.phase === "checkin"
  $("focus-running").hidden = checkin
  $("focus-checkin").hidden = !checkin
  if (checkin) {
    const minutes = Math.max(1, Math.round((Date.now() - Date.parse(f.startedAt)) / 60_000))
    $("focus-label").textContent = `${minutes === 1 ? "1 minute" : `${minutes} minutes`} in. Nice. Keep going?`
  } else {
    $("focus-label").textContent = f.rounds === 1 ? "Just the first step. That's all." : "Keep going"
  }
  tickFocus()
  if (!checkin) focusTimer = setInterval(tickFocus, 1000)
}

function tickFocus() {
  const f = state.focus
  if (!f) return
  const start = Date.parse(f.roundStartedAt)
  const end = Date.parse(f.endsAt)
  const left = f.phase === "checkin" ? 0 : Math.max(0, end - Date.now())
  const s = Math.ceil(left / 1000)
  $("focus-clock").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
  $("focus-bar").style.width = `${f.phase === "checkin" ? 100 : Math.min(100, ((Date.now() - start) / Math.max(1, end - start)) * 100)}%`
}

async function loadInsights() {
  const sum = await api.getIgnoreSummary()
  $("insights-empty").hidden = sum.total > 0
  $("insights-body").hidden = sum.total === 0
  if (!sum.total) return
  $("insights-tasks").replaceChildren(
    ...sum.topTasks.map(({ title, count }) => {
      const li = document.createElement("li")
      li.append(textItem("span", title), textItem("span", `${count}×`))
      li.lastChild.className = "count"
      return li
    })
  )
  $("insights-reason").textContent = sum.topReason
    ? `${sum.topReason.label} (${sum.topReason.count} of ${sum.withReason} with a reason)`
    : "No reasons picked yet."
  $("insights-when").textContent = sum.busiest ? `Most ignored between ${sum.busiest.from} and ${sum.busiest.to}` : ""
  $("insights-note").textContent = `Based on ${sum.total} snoozed or dismissed reminder${sum.total === 1 ? "" : "s"} from the last 90 days. This is only a log: reminders work the same as before.`
}

function renderTask(task, isNext) {
  const node = $("task-template").content.firstElementChild.cloneNode(true)
  node.classList.toggle("done", task.done)
  node.classList.toggle("next", isNext)

  const box = node.querySelector("input[type=checkbox]")
  box.checked = task.done
  box.addEventListener("change", () => api.toggleDone(task.id))

  node.querySelector(".task-title").textContent = task.title
  const time = node.querySelector(".task-time")
  time.textContent = formatTime(task.suggested_time)
  time.hidden = !task.suggested_time
  node.querySelector(".step-text").textContent = task.first_step
  node.querySelector(".task-estimate").textContent = `~${task.estimate_min} min`

  if (task.shrunkFrom) {
    const part = node.querySelector(".task-part")
    part.hidden = false
    part.textContent = `Part of: ${task.shrunkFrom}`
  }

  // A suggestion only: the task changes only if you shrink it and pick "Use this".
  const putOff = state.putOff?.[task.id]
  if (putOff && !task.done) {
    const flag = node.querySelector(".task-flag")
    flag.hidden = false
    flag.querySelector(".task-flag-text").textContent = `You've put this off ${putOff} times. Shrink it, drop it, or do it first?`
    const btn = flag.querySelector(".task-flag-btn")
    btn.hidden = !state.canShrink
    btn.addEventListener("click", () => startShrink(task))
  }

  const start = node.querySelector(".task-start")
  start.hidden = task.done || state.focus?.taskId === task.id
  start.addEventListener("click", () => api.startFocus(task.id))

  if (task.snoozedUntil && !task.done && new Date(task.snoozedUntil) > new Date()) {
    const s = node.querySelector(".task-snoozed")
    s.hidden = false
    s.textContent = `Reminder at ${clock(new Date(task.snoozedUntil))}`
  }

  const group = node.querySelector(".snooze-group")
  for (const minutes of state.snoozeChoices) {
    const b = textItem("button", minutes < 60 ? `${minutes}m` : `${minutes / 60}h`)
    b.title = `Remind me in ${minutes} minutes`
    b.addEventListener("click", async () => offerWhy(await api.snooze(task.id, minutes), task.id))
    group.append(b)
  }
  return node
}

function showError(message) {
  const el = $("composer-error")
  el.textContent = message ?? ""
  el.hidden = !message
}

async function submit() {
  if (state.planning) return
  const typed = $("input").value.trim()
  if (!typed) return showError("Tell me a little about your day first.")
  showError(null)

  // On the plan screen, the pill adds to what you said this morning and re-plans.
  const updating = view === "plan" && state.day?.input
  const text = updating ? `${state.day.input}\n\nUpdate at ${clock(new Date())}: ${typed}` : typed

  const result = await api.makePlan(text)
  if (result.ok) {
    $("input").value = ""
    redoing = false
    render("plan")
  } else {
    showError(result.error)
  }
}

/** Grow the pill with its text, up to a few lines. */
function autosize() {
  const input = $("input")
  input.style.height = "auto"
  input.style.height = `${Math.min(input.scrollHeight, 132)}px`
}

// ---------- events ----------
$("send-btn").addEventListener("click", submit)
$("input").addEventListener("input", autosize)
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault()
    submit()
  }
})
$("close-btn").addEventListener("click", () => api.hide())
$("settings-btn").addEventListener("click", () => {
  if (view === "settings") {
    view = null
    render()
  } else render("settings")
})
$("settings-done-btn").addEventListener("click", () => {
  view = null
  render()
})
$("popout-btn").addEventListener("click", () => api.popOut?.())
$("insights-btn").addEventListener("click", () => {
  if (view === "insights") {
    view = null
    render()
  } else render("insights")
})
$("insights-done-btn").addEventListener("click", () => {
  view = null
  render()
})
// One tap each. Snooze and dismiss are logged straight away (no reason); the reason chips are optional.
$("reminder-start").addEventListener("click", () => reminder && api.startFocus(reminder.taskId))
$("reminder-done").addEventListener("click", () => reminder && api.toggleDone(reminder.taskId))
$("reminder-snooze").addEventListener("click", async () => {
  if (reminder) offerWhy(await api.snooze(reminder.taskId, state.snoozeChoices[0]), reminder.taskId)
})
$("reminder-dismiss").addEventListener("click", async () => {
  if (reminder) offerWhy(await api.dismissReminder(reminder.taskId), reminder.taskId)
})
// Focus
$("focus-done").addEventListener("click", () => api.endFocus(true))
$("focus-done-2").addEventListener("click", () => api.endFocus(true))
$("focus-more").addEventListener("click", () => api.extendFocus(5))
$("focus-keep").addEventListener("click", () => api.extendFocus(10))
$("focus-stop").addEventListener("click", () => api.endFocus(false))
$("focus-stop-2").addEventListener("click", () => api.endFocus(false))
// Shrink it
$("why-shrink").addEventListener("click", () => {
  const task = state.day?.plan?.tasks.find((t) => t.id === why?.taskId)
  if (task) startShrink(task)
})
$("shrink-use").addEventListener("click", async () => {
  if (shrink?.proposal) await api.applyShrink(shrink.taskId, shrink.proposal)
  closeShrink()
})
$("shrink-keep").addEventListener("click", closeShrink)
$("shrink-close").addEventListener("click", closeShrink)
$("name").addEventListener("change", (e) => api.updateSettings({ name: e.target.value }))
$("checkin-time").addEventListener("change", (e) => {
  if (e.target.value) api.updateSettings({ checkinTime: e.target.value })
})
$("launch-at-login").addEventListener("change", (e) => api.updateSettings({ launchAtLogin: e.target.checked }))
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (redoing) {
      redoing = false
      render()
    } else api.hide()
  }
})

api.onState((next) => {
  state = next
  if (next.view === "checkin" && next.day?.plan) {
    // "Redo today's plan" from the tray menu: start from what was said before.
    redoing = true
    $("input").value = next.day.input ?? ""
  }
  render(next.view)
  // Double-clicking the bubble: put the cursor straight in the text box.
  if (next.focusInput && !$("composer").hidden) {
    const input = $("input")
    setTimeout(() => {
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    }, 0)
  }
})

api.getState().then((s) => {
  state = s
  buildWhyChips(s.reasons ?? [])
  render()
})
