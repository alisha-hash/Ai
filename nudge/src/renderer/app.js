// Panel UI. Plain DOM; model output is only ever set via textContent.
const $ = (id) => document.getElementById(id)

let state = null
let view = null // "config" | "checkin" | "plan" | "settings"
let redoing = false // editing today's plan from scratch

const VIEWS = ["config", "checkin", "plan", "settings"]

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
  if (view === "settings") return "settings"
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

  // Settings. Optional flags let another host (the web version) hide what it can't do.
  $("close-btn").hidden = state.canHide === false
  $("checkin-time-field").hidden = state.hasCheckinTime === false
  $("launch-at-login-field").hidden = state.canLaunchAtLogin === false
  if (state.privacyNote) $("privacy-note").textContent = state.privacyNote
  if (document.activeElement !== $("name")) $("name").value = state.settings.name
  $("checkin-time").value = state.settings.checkinTime
  $("launch-at-login").checked = state.settings.launchAtLogin
  $("shortcut-hint").textContent = state.shortcut ? `Open Nudge from anywhere with ${state.shortcut}.` : ""

  const nextView = pickView(requestedView)
  // Composer
  const input = $("input")
  input.disabled = state.planning
  $("send-btn").disabled = state.planning
  input.placeholder = nextView === "plan" ? "Anything changed? Tell me…" : "Tell me about your day…"
  $("send-btn").title = nextView === "plan" ? "Update my plan (Enter)" : "Make my plan (Enter)"

  show(nextView)
  autosize()
}

function renderTask(task, isNext) {
  const node = $("task-template").content.firstElementChild.cloneNode(true)
  node.classList.toggle("done", task.done)
  node.classList.toggle("next", isNext)

  const box = node.querySelector("input[type=checkbox]")
  box.checked = task.done
  box.addEventListener("change", () => window.nudge.toggleDone(task.id))

  node.querySelector(".task-title").textContent = task.title
  const time = node.querySelector(".task-time")
  time.textContent = formatTime(task.suggested_time)
  time.hidden = !task.suggested_time
  node.querySelector(".step-text").textContent = task.first_step
  node.querySelector(".task-estimate").textContent = `~${task.estimate_min} min`

  if (task.snoozedUntil && !task.done && new Date(task.snoozedUntil) > new Date()) {
    const s = node.querySelector(".task-snoozed")
    s.hidden = false
    s.textContent = `Reminder at ${clock(new Date(task.snoozedUntil))}`
  }

  const group = node.querySelector(".snooze-group")
  for (const minutes of state.snoozeChoices) {
    const b = textItem("button", minutes < 60 ? `${minutes}m` : `${minutes / 60}h`)
    b.title = `Remind me in ${minutes} minutes`
    b.addEventListener("click", () => window.nudge.snooze(task.id, minutes))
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

  const result = await window.nudge.makePlan(text)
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
$("close-btn").addEventListener("click", () => window.nudge.hide())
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
$("name").addEventListener("change", (e) => window.nudge.updateSettings({ name: e.target.value }))
$("checkin-time").addEventListener("change", (e) => {
  if (e.target.value) window.nudge.updateSettings({ checkinTime: e.target.value })
})
$("launch-at-login").addEventListener("change", (e) => window.nudge.updateSettings({ launchAtLogin: e.target.checked }))
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (redoing) {
      redoing = false
      render()
    } else window.nudge.hide()
  }
})

window.nudge.onState((next) => {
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

window.nudge.getState().then((s) => {
  state = s
  render()
})
