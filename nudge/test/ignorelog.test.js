const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const L = require("../src/ignorelog")
const { IgnoreLogStore } = require("../src/store")

const now = new Date(2026, 11, 15, 10, 0) // Tue 15 Dec 2026, 10:00
const entry = (task_title, date, time, reason = null) => ({ date, task_title, reminder_type: "scheduled", reason, time })

test("makeEntry has exactly the logged shape, with no reason by default", () => {
  const e = L.makeEntry({ taskTitle: "  Reply to Ada ", date: "2026-12-15", time: "09:30" })
  assert.deepEqual(e, { date: "2026-12-15", task_title: "Reply to Ada", reminder_type: "scheduled", reason: null, time: "09:30" })
  assert.throws(() => L.makeEntry({ taskTitle: "x", date: "2026-12-15", time: "9:30" }))
  assert.throws(() => L.makeEntry({ taskTitle: "x", date: "2026-12-15", time: "09:30", reason: "lazy" }))
  assert.throws(() => L.makeEntry({ taskTitle: "x", reminderType: "hourly", date: "2026-12-15", time: "09:30" }))
})

test("setReason only accepts the four reasons (or null) on an existing entry", () => {
  const list = [entry("Gym", "2026-12-15", "18:00")]
  assert.equal(L.setReason(list, 0, "too_big"), true)
  assert.equal(list[0].reason, "too_big")
  assert.equal(L.setReason(list, 0, "lazy"), false)
  assert.equal(L.setReason(list, 5, "bad_time"), false)
  assert.equal(L.setReason(list, 0, null), true)
  assert.equal(list[0].reason, null)
})

test("summary: top 5 tasks, most common reason, busiest 2-hour window", () => {
  const list = [
    entry("Gym", "2026-12-10", "14:30", "didnt_want"),
    entry("gym ", "2026-12-11", "15:10", "didnt_want"), // same task, different spelling
    entry("Gym", "2026-12-12", "14:00", "bad_time"),
    entry("Finish deck", "2026-12-12", "10:00", "too_big"),
    entry("Finish deck", "2026-12-13", "15:45", null),
    entry("A", "2026-12-14", "09:00"),
    entry("B", "2026-12-14", "09:00"),
    entry("C", "2026-12-14", "09:00"),
    entry("D", "2026-12-14", "20:00"),
  ]
  const s = L.summarize(list)
  assert.equal(s.total, 9)
  assert.equal(s.withReason, 4)
  assert.equal(s.topTasks.length, 5)
  assert.deepEqual(s.topTasks[0], { title: "Gym", count: 3 })
  assert.deepEqual(s.topTasks[1], { title: "Finish deck", count: 2 })
  assert.deepEqual(s.topReason, { reason: "didnt_want", label: "Just didn't want to", count: 2 })
  assert.deepEqual(s.busiest, { from: "14:00", to: "16:00", count: 4 })
})

test("summary of an empty log, or one with no reasons picked", () => {
  assert.deepEqual(L.summarize([]), { total: 0, withReason: 0, topTasks: [], topReason: null, busiest: null })
  const s = L.summarize([entry("Gym", "2026-12-15", "23:10")])
  assert.equal(s.topReason, null)
  assert.deepEqual(s.busiest, { from: "22:00", to: "24:00", count: 1 })
})

test("flag: 3+ ignores in the last 7 days (today included), matched by title", () => {
  const list = [
    entry("Finish the deck", "2026-12-08", "10:00"), // 8 days ago: outside the window
    entry("Finish the deck", "2026-12-09", "10:00"),
    entry("finish the  deck", "2026-12-12", "10:00"),
    entry("Finish the deck", "2026-12-15", "10:00"),
    entry("Gym", "2026-12-14", "18:00"),
    entry("Gym", "2026-12-15", "18:00"),
  ]
  const counts = L.ignoredCounts(list, now)
  assert.equal(L.putOffCount(counts, "Finish the deck"), 3)
  assert.equal(L.putOffCount(counts, "Gym"), 0, "2 times is not enough to flag")
  assert.equal(L.putOffCount(counts, "Something new"), 0)
})

test("prune drops entries older than 90 days and invalid ones", () => {
  const list = [entry("old", "2026-09-01", "10:00"), entry("recent", "2026-12-01", "10:00"), { nope: true }]
  assert.deepEqual(L.prune(list, now).map((e) => e.task_title), ["recent"])
})

test("IgnoreLogStore: saves to ignore-log.json, adds a reason later, survives a corrupt file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cue-log-"))
  try {
    const file = path.join(dir, "ignore-log.json")
    const log = new IgnoreLogStore(file)
    const i = log.add({ taskTitle: "Gym", date: "2026-12-15", time: "18:00" })
    assert.equal(log.setReason(i, "bad_time"), true)
    const saved = JSON.parse(fs.readFileSync(file, "utf8"))
    assert.deepEqual(saved, [{ date: "2026-12-15", task_title: "Gym", reminder_type: "scheduled", reason: "bad_time", time: "18:00" }])
    assert.equal(new IgnoreLogStore(file).entries.length, 1)

    fs.writeFileSync(file, "{ not json")
    assert.deepEqual(new IgnoreLogStore(file).entries, [])
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith("ignore-log.json.corrupt-")), "broken file kept aside")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
