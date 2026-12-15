const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { migrateFromNudge } = require("../src/migrate")

/** A fake AppData folder with the old "nudge" data folder and the new "Cue" one. */
function setup() {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), "cue-migrate-"))
  const oldDir = path.join(appData, "nudge")
  const newDir = path.join(appData, "Cue")
  fs.mkdirSync(oldDir)
  return { appData, oldDir, newDir, dataFile: path.join(newDir, "cue.json"), cleanup: () => fs.rmSync(appData, { recursive: true, force: true }) }
}

const oldData = { version: 1, settings: { name: "Robin", checkinTime: "08:30", launchAtLogin: true }, days: { "2026-12-14": { input: "gym", plan: null } } }

test("copies nudge-data.json to cue.json and keeps the old file as .bak", () => {
  const t = setup()
  try {
    fs.writeFileSync(path.join(t.oldDir, "nudge-data.json"), JSON.stringify(oldData))
    fs.writeFileSync(path.join(t.oldDir, ".env"), "LLM_MODEL=x\n")
    const r = migrateFromNudge({ userDataDir: t.newDir, appDataDir: t.appData, dataFile: t.dataFile })
    assert.equal(r.migrated, true)
    assert.deepEqual(JSON.parse(fs.readFileSync(t.dataFile, "utf8")), oldData)
    assert.ok(fs.existsSync(path.join(t.oldDir, "nudge-data.json.bak")), "old data kept as a backup")
    assert.ok(!fs.existsSync(path.join(t.oldDir, "nudge-data.json")))
    assert.equal(r.envCopied, true)
    assert.equal(fs.readFileSync(path.join(t.newDir, ".env"), "utf8"), "LLM_MODEL=x\n")
  } finally {
    t.cleanup()
  }
})

test("never overwrites existing cue.json, and runs only once", () => {
  const t = setup()
  try {
    fs.mkdirSync(t.newDir)
    fs.writeFileSync(t.dataFile, '{"version":1,"settings":{"name":"New"},"days":{}}')
    fs.writeFileSync(path.join(t.oldDir, "nudge-data.json"), JSON.stringify(oldData))
    assert.equal(migrateFromNudge({ userDataDir: t.newDir, appDataDir: t.appData, dataFile: t.dataFile }).migrated, false)
    assert.match(fs.readFileSync(t.dataFile, "utf8"), /"New"/)
    assert.ok(fs.existsSync(path.join(t.oldDir, "nudge-data.json")), "old file left alone")
  } finally {
    t.cleanup()
  }
})

test("no old data: nothing happens; unreadable old data: left untouched", () => {
  const t = setup()
  try {
    assert.equal(migrateFromNudge({ userDataDir: t.newDir, appDataDir: t.appData, dataFile: t.dataFile }).migrated, false)
    assert.ok(!fs.existsSync(t.dataFile))

    fs.writeFileSync(path.join(t.oldDir, "nudge-data.json"), "{ broken")
    const logs = []
    const r = migrateFromNudge({ userDataDir: t.newDir, appDataDir: t.appData, dataFile: t.dataFile, log: (...a) => logs.push(a) })
    assert.equal(r.migrated, false)
    assert.equal(fs.readFileSync(path.join(t.oldDir, "nudge-data.json"), "utf8"), "{ broken")
    assert.ok(!fs.existsSync(t.dataFile))
    assert.equal(logs[0][0], "error")
  } finally {
    t.cleanup()
  }
})
