// Local JSON storage. One file, written atomically. Nothing leaves the machine.
const fs = require("node:fs")
const path = require("node:path")

const KEEP_DAYS = 30

const DEFAULT_DATA = {
  version: 1,
  settings: {
    name: "", // shown as "Hello <name>"; empty = just "Hello"
    checkinTime: "09:00", // when Nudge asks "what are you doing today?"
    launchAtLogin: false,
  },
  days: {}, // "YYYY-MM-DD" -> { input, plan, createdAt, checkinPromptedAt }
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
      if (err.code !== "ENOENT") {
        // Keep the unreadable file for inspection rather than silently losing it.
        try {
          fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`)
        } catch {}
      }
      return structuredClone(DEFAULT_DATA)
    }
  }

  save() {
    this.#prune()
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    fs.renameSync(tmp, this.file)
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

module.exports = { Store }
