// One-time move from the old "Nudge" name to "Cue". Never deletes user data.
//
// The app used to be called Nudge: its data was nudge-data.json in the "nudge"
// user data folder (%APPDATA%\nudge on Windows). Now the folder is "Cue" and the
// file is cue.json. On first launch:
//   - if cue.json doesn't exist yet, copy the old file's data into it, then
//     rename the old file to nudge-data.json.bak (kept, not deleted);
//   - copy an old per-user .env next to it, if there's one and no new one yet.
// If cue.json already exists, nothing happens.
const fs = require("node:fs")
const path = require("node:path")

const OLD_DATA_FILE = "nudge-data.json"
const OLD_FOLDER_NAMES = ["nudge", "Nudge"]

/** Where old data could be: the new folder (same name on some setups) or the old "nudge" folder. */
function legacyCandidates(userDataDir, appDataDir) {
  const dirs = [userDataDir, ...OLD_FOLDER_NAMES.map((n) => path.join(appDataDir, n))]
  const seen = new Set()
  return dirs
    .map((dir) => path.join(dir, OLD_DATA_FILE))
    .filter((file) => {
      const key = process.platform === "win32" || process.platform === "darwin" ? file.toLowerCase() : file
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

/**
 * @param {object} o
 * @param {string} o.userDataDir  the app's (new) user data folder
 * @param {string} o.appDataDir   the parent folder of all apps' data (Electron's "appData")
 * @param {string} o.dataFile     the new data file, e.g. <userData>/cue.json
 * @param {(level:string, msg:string, err?:any)=>void} [o.log]
 * @returns {{migrated:boolean, from?:string, backup?:string, envCopied?:boolean}}
 */
function migrateFromNudge({ userDataDir, appDataDir, dataFile, log = () => {} }) {
  if (fs.existsSync(dataFile)) return { migrated: false }

  const from = legacyCandidates(userDataDir, appDataDir).find((f) => fs.existsSync(f))
  if (!from) return { migrated: false }

  try {
    const raw = fs.readFileSync(from, "utf8")
    JSON.parse(raw) // only migrate data we can read; a broken file is left where it is
    fs.mkdirSync(path.dirname(dataFile), { recursive: true })
    const tmp = `${dataFile}.tmp`
    fs.writeFileSync(tmp, raw)
    fs.renameSync(tmp, dataFile)

    const backup = `${from}.bak`
    if (!fs.existsSync(backup)) fs.renameSync(from, backup)

    // The old folder may also hold a per-user .env with the LLM settings.
    let envCopied = false
    const oldEnv = path.join(path.dirname(from), ".env")
    const newEnv = path.join(userDataDir, ".env")
    if (path.resolve(oldEnv) !== path.resolve(newEnv) && fs.existsSync(oldEnv) && !fs.existsSync(newEnv)) {
      fs.copyFileSync(oldEnv, newEnv)
      envCopied = true
    }

    log("info", `Migrated data from ${from} to ${dataFile}; the old file is kept as ${backup}`)
    return { migrated: true, from, backup, envCopied }
  } catch (err) {
    log("error", `Couldn't migrate old data from ${from}; it was left untouched`, err)
    return { migrated: false, from }
  }
}

module.exports = { migrateFromNudge, legacyCandidates, OLD_DATA_FILE }
