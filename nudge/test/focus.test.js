const test = require("node:test")
const assert = require("node:assert/strict")
const F = require("../src/focus")
const { dueTaskReminders } = require("../src/scheduler")

const at = (h, m = 0, s = 0) => new Date(2026, 11, 15, h, m, s)

function makeDay() {
  return {
    plan: {
      createdAt: at(8).toISOString(),
      tasks: [
        { id: "a", title: "Write the report", first_step: "Open the doc", estimate_min: 30, suggested_time: "09:00", done: false },
        { id: "b", title: "Call Sam", first_step: "Find the number", estimate_min: 10, suggested_time: "09:00", done: false },
      ],
    },
    activeReminders: [{ taskId: "a", type: "scheduled", date: "2026-12-15", time: "09:00" }],
  }
}

test("startFocus runs 5 minutes and answers the waiting reminder", () => {
  const day = makeDay()
  assert.equal(F.startFocus(day, "a", at(9, 1)), true)
  assert.equal(day.focus.phase, "running")
  assert.equal(new Date(day.focus.endsAt).getTime(), at(9, 6).getTime())
  assert.deepEqual(day.activeReminders, [])
  const v = F.focusView(day, at(9, 3))
  assert.equal(v.title, "Write the report")
  assert.equal(v.remainingMs, 3 * 60_000)
})

test("startFocus refuses a missing or finished task", () => {
  const day = makeDay()
  assert.equal(F.startFocus(day, "zzz", at(9)), false)
  day.plan.tasks[1].done = true
  assert.equal(F.startFocus(day, "b", at(9)), false)
  assert.equal(day.focus, undefined)
})

test("time up switches to keep-going once; keep going adds 10 minutes and a round", () => {
  const day = makeDay()
  F.startFocus(day, "a", at(9))
  assert.equal(F.focusTimeUp(day, at(9, 4)), false)
  assert.equal(F.focusTimeUp(day, at(9, 5)), true)
  assert.equal(F.focusTimeUp(day, at(9, 6)), false) // only once
  assert.equal(day.focus.phase, "checkin")
  F.extendFocus(day, at(9, 7))
  assert.equal(day.focus.phase, "running")
  assert.equal(day.focus.rounds, 2)
  assert.equal(new Date(day.focus.endsAt).getTime(), at(9, 17).getTime())
})

test("+5 min while running adds to the end time", () => {
  const day = makeDay()
  F.startFocus(day, "a", at(9))
  F.extendFocus(day, at(9, 2))
  assert.equal(new Date(day.focus.endsAt).getTime(), at(9, 10).getTime())
  assert.equal(day.focus.rounds, 1)
})

test("endFocus: done ticks the task off, stop leaves it open", () => {
  let day = makeDay()
  F.startFocus(day, "a", at(9))
  F.endFocus(day, { done: true })
  assert.equal(day.plan.tasks[0].done, true)
  assert.equal(day.focus, undefined)

  day = makeDay()
  F.startFocus(day, "a", at(9))
  F.endFocus(day)
  assert.equal(day.plan.tasks[0].done, false)
  assert.equal(F.endFocus(day), false)
})

test("focusView drops a focus whose task was ticked off elsewhere", () => {
  const day = makeDay()
  F.startFocus(day, "a", at(9))
  day.plan.tasks[0].done = true
  assert.equal(F.focusView(day, at(9, 1)), null)
  assert.equal(day.focus, undefined)
  assert.equal(F.focusView(undefined), null)
})

test("formatRemaining", () => {
  assert.equal(F.formatRemaining(0), "0:00")
  assert.equal(F.formatRemaining(65_000), "1:05")
  assert.equal(F.formatRemaining(299_001), "5:00")
})

test("the scheduler doesn't remind about the task you're focusing on", () => {
  const day = makeDay()
  day.activeReminders = []
  const before = dueTaskReminders(day, at(9, 1)).map((t) => t.id ?? t.task?.id ?? t.taskId)
  F.startFocus(day, "a", at(9))
  const after = dueTaskReminders(day, at(9, 1)).map((t) => t.id ?? t.task?.id ?? t.taskId)
  assert.ok(before.includes("a"), `expected a in ${JSON.stringify(before)}`)
  assert.ok(!after.includes("a"))
  assert.ok(after.includes("b"))
})

test("minutesIn says how long you've been going", () => {
  assert.equal(F.minutesIn(at(9).toISOString(), at(9, 0, 20)), "1 minute")
  assert.equal(F.minutesIn(at(9).toISOString(), at(9, 5)), "5 minutes")
})
