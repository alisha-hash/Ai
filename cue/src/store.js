// Local JSON storage, written atomically. Nothing leaves the machine.
//   Store:          cue.json (plans and settings)
//   IgnoreLogStore: ignore-log.json (snoozed/dismissed reminders), in the same folder
const fs = require("node:fs")
const path = require("node:path")
const ignorelog = require("./ignorelog")

const KEEP_DAYS = 30

const DEFAULT_DATA = {
  version: 1,
  settings: {
    name: "", // shown as "Hello <name>"; empty = just "Hello"
    checkinTime: "09:00", // when Cue asks "what are you doing today?"
    launchAtLogin: false,
  },
  days: {}, // "YYYY-MM-DD" -> { input, plan, createdAt, checkinPromptedAt, activeReminders }
}

class Store {
  constructor(file) {
    this.file = file
    this.data = this.#read()
  }

  #read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"))
      return {
        ...structuredClone(DEFAULT_DATA),
        ...parsed,
        settings: { ...DEFAULT_DATA.settings, ...parsed.settings },
        days: parsed.days && typeof parsed.days === "object" ? parsed.days : {},
      }
    } catch (err) {
      setAsideIfCorrupt(this.file, err)
      return structuredClone(DEFAULT_DATA)
    }
  }

  save() {
    this.#prune()
    writeAtomic(this.file, this.data)
  }

  #prune() {
    const keys = Object.keys(this.data.days).sort()
    for (const key of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete this.data.days[key]
  }

  day(key) {
    return this.data.days[key] ?? null
  }

  ensureDay(key) {
    return (this.data.days[key] ??= { input: "", plan: null, createdAt: null, checkinPromptedAt: null })
  }
}

/** The ignore log: a JSON array of entries (see ignorelog.js). Kept for 90 days. */
class IgnoreLogStore {
  constructor(file) {
    this.file = file
    this.entries = this.#read()
  }

  #read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"))
      if (!Array.isArray(parsed)) throw new Error("not a list")
      return ignorelog.prune(parsed) // drops invalid and >90-day-old entries; only on load, so indices stay stable
    } catch (err) {
      setAsideIfCorrupt(this.file, err)
      return []
    }
  }

  /** Log an ignored reminder; returns its index (for adding a reason afterwards). */
  add(entry) {
    this.entries.push(ignorelog.makeEntry(entry))
    this.save()
    return this.entries.length - 1
  }

  setReason(index, reason) {
    if (!ignorelog.setReason(this.entries, index, reason)) return false
    this.save()
    return true
  }

  save() {
    writeAtomic(this.file, this.entries)
  }
}

function writeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
  fs.renameSync(tmp, file)
}

/** Keep an unreadable file for inspection rather than silently losing it. */
function setAsideIfCorrupt(file, err) {
  if (err.code === "ENOENT") return
  try {
    fs.renameSync(file, `${file}.corrupt-${Date.now()}`)
  } catch {}
}

module.exports = { Store, IgnoreLogStore }
