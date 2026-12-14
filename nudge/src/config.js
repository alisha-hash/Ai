// Loads LLM settings from a .env file. Keys are never hardcoded.
//
// Looked up in order (first value found wins):
//   1. <app folder>/.env      (development: next to package.json)
//   2. <user data>/.env       (installed app: e.g. %APPDATA%/nudge/.env)
const path = require("node:path")
const dotenv = require("dotenv")

function loadConfig(userDataDir) {
  const candidates = [path.join(__dirname, "..", ".env")]
  if (userDataDir) candidates.push(path.join(userDataDir, ".env"))
  for (const file of candidates) dotenv.config({ path: file, quiet: true })

  const config = {
    baseURL: (process.env.LLM_BASE_URL || "").trim(),
    apiKey: (process.env.LLM_API_KEY || "").trim(),
    model: (process.env.LLM_MODEL || "").trim(),
  }
  const missing = Object.entries({
    LLM_BASE_URL: config.baseURL,
    LLM_API_KEY: config.apiKey,
    LLM_MODEL: config.model,
  })
    .filter(([, value]) => !value)
    .map(([name]) => name)

  return { ...config, missing, envFiles: candidates }
}

module.exports = { loadConfig }
