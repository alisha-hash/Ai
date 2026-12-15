const test = require("node:test")
const assert = require("node:assert/strict")
const { dateKey, dueAt, dueTaskReminders, checkinDue } = require("../src/scheduler")

const at = (h, m) => new Date(2026, 11, 14, h, m)
const task = (over = {}) => ({ id: "1", title: "T", suggested_time: "09:30", done: false, snoozedUntil: null, remindedFor: null, ...over })
const day = (...tasks) => ({ plan: { tasks, deferred: [] } })

test("dateKey uses the local date", () => {
  assert.equal(dateKey(at(0, 5)), "2026-12-14")
})

test("a task reminder fires at its time, and only within the grace window", () => {
  const d = day(task())
  assert.equal(dueTaskReminders(d, at(9, 29)).length, 0)
  assert.equal(dueTaskReminders(d, at(9, 30)).length, 1)
  assert.equal(dueTaskReminders(d, at(9, 44)).length, 1)
  assert.equal(dueTaskReminders(d, at(9, 46)).length, 0) // e.g. laptop was asleep: don't fire stale reminders
})

test("a reminder fires once per due time, and never for done tasks", () => {
  const t = task()
  t.remindedFor = dueAt(t, at(9, 30)).toISOString()
  assert.equal(dueTaskReminders(day(t), at(9, 31)).length, 0)
  assert.equal(dueTaskReminders(day(task({ done: true })), at(9, 30)).length, 0)
})

test("snoozing moves the reminder and lets it fire again", () => {
  const t = task({ snoozedUntil: at(9, 45).toISOString() })
  t.remindedFor = at(9, 30).toISOString() // the original reminder already fired
  assert.equal(dueTaskReminders(day(t), at(9, 40)).length, 0)
  assert.equal(dueTaskReminders(day(t), at(9, 45)).length, 1)
})

test("tasks without a time never fire", () => {
  assert.equal(dueTaskReminders(day(task({ suggested_time: null })), at(12, 0)).length, 0)
})

test("check-in is due once a day, at or after the check-in time, until there's a plan", () => {
  const settings = { checkinTime: "09:00" }
  assert.equal(checkinDue(null, settings, at(8, 59)), false)
  assert.equal(checkinDue(null, settings, at(9, 0)), true)
  assert.equal(checkinDue({ checkinPromptedAt: "x" }, settings, at(10, 0)), false)
  assert.equal(checkinDue(day(task()), settings, at(10, 0)), false)
})
