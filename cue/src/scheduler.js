// Decides which reminders are due. Pure functions: main.js runs them on a timer.

/** Local date key, e.g. "2026-12-14". */
function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

/** "HH:MM" on the same day as `ref`, as a Date. */
function atTime(hhmm, ref = new Date()) {
  const [h, m] = hhmm.split(":").map(Number)
  const d = new Date(ref)
  d.setHours(h, m, 0, 0)
  return d
}

/** When a task's reminder should fire: its snooze if set, else its suggested time. */
function dueAt(task, ref) {
  if (task.snoozedUntil) return new Date(task.snoozedUntil)
  return task.suggested_time ? atTime(task.suggested_time, ref) : null
}

/**
 * Tasks whose reminder is due now. A reminder fires once per due time, only
 * within `graceMin` after it (so waking a laptop at 6pm doesn't fire the whole
 * morning at once), and never for tasks that are done or being worked on right now (focus).
 */
function dueTaskReminders(day, now = new Date(), graceMin = 15) {
  if (!day?.plan) return []
  return day.plan.tasks.filter((task) => {
    if (task.done || day.focus?.taskId === task.id) return false
    const at = dueAt(task, now)
    if (!at) return false
    const late = now - at
    return late >= 0 && late <= graceMin * 60_000 && task.remindedFor !== at.toISOString()
  })
}

/** Should Cue ask "what are you doing today?" now? Once a day, at or after check-in time. */
function checkinDue(day, settings, now = new Date()) {
  if (day?.plan || day?.checkinPromptedAt) return false
  return now >= atTime(settings.checkinTime || "09:00", now)
}

module.exports = { dateKey, atTime, dueAt, dueTaskReminders, checkinDue }
