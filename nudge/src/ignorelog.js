// The ignore log: which reminders got snoozed or dismissed, and why.
// Pure functions with no requires, shared by the desktop app (main.js) and the
// web version (served to the browser as window.CueIgnoreLog).
//
// One entry:
//   { date: "2026-12-15", task_title: "Reply to Ada", reminder_type: "scheduled",
//     reason: "too_big" | null, time: "09:30" }
// `time` is when the reminder was due, so the time-of-day pattern reflects
// when reminders get ignored, not when you got round to tapping a button.

const REASONS = ["bad_time", "wrong_task", "too_big", "didnt_want"]
const REASON_LABELS = {
  bad_time: "Bad time",
  wrong_task: "Wrong task",
  too_big: "Too big",
  didnt_want: "Just didn't want to",
}
const REMINDER_TYPES = ["scheduled", "midday", "rollover"]
const FLAG_THRESHOLD = 3 // ignored this many times in FLAG_DAYS: flag the task in the plan
const FLAG_DAYS = 7
const KEEP_DAYS = 90

const pad = (n) => String(n).padStart(2, "0")
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** Same task across days, even if the model changes capitals or spacing. */
function normalizeTitle(title) {
  return String(title ?? "").trim().toLowerCase().replace(/\s+/g, " ")
}

function isReason(reason) {
  return reason === null || REASONS.includes(reason)
}

function isEntry(e) {
  return (
    !!e &&
    typeof e === "object" &&
    typeof e.date === "string" &&
    DATE_RE.test(e.date) &&
    typeof e.task_title === "string" &&
    e.task_title.trim() !== "" &&
    REMINDER_TYPES.includes(e.reminder_type) &&
    isReason(e.reason) &&
    typeof e.time === "string" &&
    TIME_RE.test(e.time)
  )
}

/** A new entry, logged with no reason; a reason can be added afterwards. */
function makeEntry({ taskTitle, reminderType = "scheduled", date, time, reason = null }) {
  const entry = {
    date,
    task_title: String(taskTitle ?? "").trim().slice(0, 200),
    reminder_type: reminderType,
    reason,
    time,
  }
  if (!isEntry(entry)) throw new Error(`Invalid ignore-log entry: ${JSON.stringify(entry)}`)
  return entry
}

/** Add a reason to the entry at `index` (the optional one-tap picker). Returns true if it changed. */
function setReason(entries, index, reason) {
  if (!Number.isInteger(index) || !entries[index] || !isReason(reason)) return false
  entries[index].reason = reason
  return true
}

/** Drop entries older than KEEP_DAYS. Returns a new array. */
function prune(entries, now = new Date(), keepDays = KEEP_DAYS) {
  const cutoff = new Date(now)
  cutoff.setDate(cutoff.getDate() - keepDays)
  const min = dayKey(cutoff)
  return entries.filter((e) => isEntry(e) && e.date >= min)
}

/**
 * How often each task was ignored in the last `days` days (today included),
 * keyed by normalized title.
 */
function ignoredCounts(entries, now = new Date(), days = FLAG_DAYS) {
  const from = new Date(now)
  from.setDate(from.getDate() - (days - 1))
  const min = dayKey(from)
  const max = dayKey(now)
  const counts = {}
  for (const e of entries) {
    if (!isEntry(e) || e.date < min || e.date > max) continue
    const key = normalizeTitle(e.task_title)
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

/** Times a task was put off recently, if it's enough to flag it (else 0). */
function putOffCount(counts, title) {
  const n = counts[normalizeTitle(title)] ?? 0
  return n >= FLAG_THRESHOLD ? n : 0
}

/**
 * The summary screen:
 *   topTasks: up to `topN` most-ignored tasks, [{ title, count }]
 *   topReason: { reason, label, count } or null if no reasons were picked
 *   busiest: the 2-hour window with the most ignores, { from: "14:00", to: "16:00", count } or null
 */
function summarize(entries, { topN = 5 } = {}) {
  const valid = entries.filter(isEntry)

  const tasks = new Map() // normalized title -> { title, count, last }
  valid.forEach((e, i) => {
    const key = normalizeTitle(e.task_title)
    const t = tasks.get(key) ?? { title: e.task_title, count: 0, last: -1 }
    t.count++
    t.title = e.task_title // show the most recent wording
    t.last = i
    tasks.set(key, t)
  })
  const topTasks = [...tasks.values()]
    .sort((a, b) => b.count - a.count || b.last - a.last)
    .slice(0, topN)
    .map(({ title, count }) => ({ title, count }))

  const reasonCounts = Object.fromEntries(REASONS.map((r) => [r, 0]))
  for (const e of valid) if (e.reason) reasonCounts[e.reason]++
  let topReason = null
  for (const r of REASONS) {
    if (reasonCounts[r] > 0 && (!topReason || reasonCounts[r] > topReason.count)) {
      topReason = { reason: r, label: REASON_LABELS[r], count: reasonCounts[r] }
    }
  }

  const windows = new Array(12).fill(0) // 00-02, 02-04, ... 22-24
  for (const e of valid) windows[Math.floor(Number(e.time.slice(0, 2)) / 2)]++
  let busiest = null
  windows.forEach((count, i) => {
    if (count > 0 && (!busiest || count > busiest.count)) {
      busiest = { from: `${pad(i * 2)}:00`, to: `${pad(i * 2 + 2)}:00`, count }
    }
  })

  return {
    total: valid.length,
    withReason: valid.filter((e) => e.reason).length,
    topTasks,
    topReason,
    busiest,
  }
}

module.exports = {
  REASONS,
  REASON_LABELS,
  REMINDER_TYPES,
  FLAG_THRESHOLD,
  FLAG_DAYS,
  KEEP_DAYS,
  normalizeTitle,
  isEntry,
  makeEntry,
  setReason,
  prune,
  ignoredCounts,
  putOffCount,
  summarize,
}
