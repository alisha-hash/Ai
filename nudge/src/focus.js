// "Start with me": a short focus timer on one task, just to get going.
// Start = 5 minutes on the first step. When it ends, Cue asks "keep going?":
// +10 minutes, done, or stop. Pure functions on a day object, shared by the
// desktop app (main.js) and the web version (served as window.CueFocus).
//
// day.focus = { taskId, startedAt, roundStartedAt, endsAt, phase: "running" | "checkin", rounds }

const START_MIN = 5 // the first round: small on purpose
const KEEP_GOING_MIN = 10 // after "keep going?"
const MORE_MIN = 5 // "+5 min" while running

const addMin = (d, min) => new Date(d.getTime() + min * 60_000).toISOString()

function findTask(day, taskId) {
  return day?.plan?.tasks.find((t) => t.id === taskId) ?? null
}

/** Start a focus round on a task. Answers its waiting reminder (starting isn't putting it off). */
function startFocus(day, taskId, now = new Date(), minutes = START_MIN) {
  const task = findTask(day, taskId)
  if (!task || task.done) return false
  day.focus = { taskId, startedAt: now.toISOString(), roundStartedAt: now.toISOString(), endsAt: addMin(now, minutes), phase: "running", rounds: 1 }
  if (day.activeReminders) day.activeReminders = day.activeReminders.filter((r) => r.taskId !== taskId)
  return true
}

/** "+5 min" while running, or "keep going" (10 more minutes) at the check-in. */
function extendFocus(day, now = new Date(), minutes) {
  const f = day?.focus
  if (!f) return false
  if (f.phase === "checkin") {
    f.roundStartedAt = now.toISOString()
    f.endsAt = addMin(now, minutes ?? KEEP_GOING_MIN)
    f.phase = "running"
    f.rounds += 1
  } else {
    const from = new Date(Math.max(new Date(f.endsAt).getTime(), now.getTime()))
    f.endsAt = addMin(from, minutes ?? MORE_MIN)
  }
  return true
}

/** Has the running round just ended? If so, switch to "keep going?" and return true (once). */
function focusTimeUp(day, now = new Date()) {
  const f = day?.focus
  if (!f || f.phase !== "running" || now < new Date(f.endsAt)) return false
  f.phase = "checkin"
  return true
}

/** End the focus round; with done: true the task is ticked off. */
function endFocus(day, { done = false } = {}) {
  const f = day?.focus
  if (!f) return false
  const task = findTask(day, f.taskId)
  if (done && task) task.done = true
  delete day.focus
  return true
}

/** What the UI shows, or null. Clears a focus whose task is gone or done. */
function focusView(day, now = new Date()) {
  const f = day?.focus
  if (!f) return null
  const task = findTask(day, f.taskId)
  if (!task || task.done) {
    delete day.focus
    return null
  }
  const ends = new Date(f.endsAt).getTime()
  return {
    taskId: task.id,
    title: task.title,
    first_step: task.first_step,
    phase: f.phase,
    rounds: f.rounds,
    startedAt: f.startedAt,
    roundStartedAt: f.roundStartedAt ?? f.startedAt,
    endsAt: f.endsAt,
    remainingMs: Math.max(0, ends - now.getTime()),
  }
}

/** "5 minutes" / "1 minute": how long since the focus started (at least 1). */
function minutesIn(startedAt, now = new Date()) {
  const n = Math.max(1, Math.round((now - new Date(startedAt)) / 60_000))
  return n === 1 ? "1 minute" : `${n} minutes`
}

/** "4:05" for a countdown. */
function formatRemaining(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

module.exports = { START_MIN, KEEP_GOING_MIN, MORE_MIN, startFocus, extendFocus, focusTimeUp, endFocus, focusView, minutesIn, formatRemaining }
