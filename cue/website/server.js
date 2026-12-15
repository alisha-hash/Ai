// Cue website: the landing page, the free in-browser version (/app/),
// POST /api/plan (makes plans with the same planner as the desktop app) and
// POST /api/shrink ("Shrink it": a smaller version of a put-off task).
// The LLM key stays here on the server; visitors never see it.
//
//   npm run site            -> http://localhost:4321
//
// Env (.env in the app folder, next to package.json): LLM_BASE_URL, LLM_API_KEY, LLM_MODEL
// Optional: PORT, PLANS_PER_IP (per 15 min, default 8), DAILY_PLAN_LIMIT (default 500),
//           TRUST_PROXY=1 when running behind a proxy that sets X-Forwarded-For.
const http = require("node:http")
const fs = require("node:fs")
const path = require("node:path")

const ROOT = path.join(__dirname, "..")
const PUBLIC = path.join(__dirname, "public")
const RENDERER = path.join(ROOT, "src", "renderer")
const FONTS = path.join(ROOT, "node_modules", "@fontsource-variable", "outfit", "files")

const MAX_BODY_BYTES = 8 * 1024
const MAX_TEXT_CHARS = 2000
const WINDOW_MS = 15 * 60 * 1000

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
}

const SITE_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; " +
  "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"

// ---------- the in-browser app page ----------
/**
 * The web version reuses the desktop panel's HTML, CSS and JS unchanged. Here
 * we only swap in the web pieces: the bridge (web.js instead of Electron's
 * preload), page framing (web.css) and permission to call /api/plan.
 */
function buildAppPage() {
  let html = fs.readFileSync(path.join(RENDERER, "index.html"), "utf8")
  const swaps = [
    ["connect-src 'none'", "connect-src 'self'"],
    ["<title>Cue</title>", "<title>Cue: try it free</title>\n    <link rel=\"icon\" href=\"/favicon.svg\" />"],
    [`<link rel="stylesheet" href="styles.css" />`, `<link rel="stylesheet" href="styles.css" />\n    <link rel="stylesheet" href="web.css" />`],
    [`<script src="app.js"></script>`, `<script src="/lib/scheduler.js"></script>\n    <script src="/lib/ignorelog.js"></script>\n    <script src="/lib/focus.js"></script>\n    <script src="web.js"></script>\n    <script src="app.js"></script>`],
  ]
  for (const [from, to] of swaps) {
    if (!html.includes(from)) throw new Error(`Can't build /app/: "${from}" is no longer in src/renderer/index.html`)
    html = html.replace(from, to)
  }
  return html
}

/** Serve a CommonJS module (pure, no requires) to the browser as a global. */
function wrapForBrowser(file, globalName) {
  const src = fs.readFileSync(file, "utf8")
  return `;(function () {\n  var module = { exports: {} };\n${src}\n  window.${globalName} = module.exports;\n})();\n`
}

// ---------- rate limiting (in memory) ----------
function createLimiter({ perIp, perDay, now = () => Date.now() }) {
  const hits = new Map() // ip -> [timestamps]
  let day = new Date(now()).toDateString()
  let today = 0
  return {
    /** Returns null if allowed (and counts it), or a message if not. */
    take(ip) {
      const t = now()
      const d = new Date(t).toDateString()
      if (d !== day) {
        day = d
        today = 0
      }
      if (today >= perDay) return "Cue's free version is very busy today. Please try again tomorrow."
      const recent = (hits.get(ip) ?? []).filter((x) => t - x < WINDOW_MS)
      if (recent.length >= perIp) {
        hits.set(ip, recent)
        return "That's a lot of plans in a short time. Try again in a few minutes."
      }
      recent.push(t)
      hits.set(ip, recent)
      today++
      if (hits.size > 10_000) for (const [k, v] of hits) if (t - v[v.length - 1] > WINDOW_MS) hits.delete(k)
      return null
    },
  }
}

// ---------- request helpers ----------
function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    ...headers,
  })
  res.end(body)
}

const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj), { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (c) => {
      size += c.length
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request too large."), { status: 413 }))
        req.destroy()
      } else chunks.push(c)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

/** Turn the visitor's local date and time into a Date whose getHours() etc. read as their local time. */
function visitorNow(localDate, localTime) {
  const d = typeof localDate === "string" && localDate.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const t = typeof localTime === "string" && localTime.match(/^(\d{2}):(\d{2})$/)
  if (!d || !t) return null
  const date = new Date(+d[1], +d[2] - 1, +d[3], +t[1], +t[2])
  return Number.isNaN(date.getTime()) || +t[1] > 23 || +t[2] > 59 ? null : date
}

/** Inside `root`, or null (blocks ../ tricks). */
function safeJoin(root, urlPath) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  if (decoded.includes("\0")) return null
  const full = path.join(root, decoded)
  const rel = path.relative(root, full)
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? full : null
}

function serveFile(res, file, { method, cache = "public, max-age=300", headers = {} } = {}) {
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" })
    const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream"
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Cache-Control": cache,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      ...(type.startsWith("text/html") ? { "Content-Security-Policy": SITE_CSP } : {}),
      ...headers,
    })
    if (method === "HEAD") return res.end()
    fs.createReadStream(file).pipe(res)
  })
}

// ---------- server ----------
/**
 * @param {object} o
 * @param {(args:{text:string, now:Date}) => Promise<object>} o.makePlan
 * @param {(args:{task:{title:string, first_step:string, estimate_min:number}}) => Promise<object>} [o.shrinkTask]
 * @param {{perIp:number, perDay:number}} [o.limits]
 * @param {boolean} [o.trustProxy]
 */
function createSiteServer({ makePlan, shrinkTask, limits = { perIp: 8, perDay: 500 }, trustProxy = false, log = console }) {
  const limiter = createLimiter(limits)
  const appPage = buildAppPage()
  // Pure modules shared with the desktop app, served to the browser as globals.
  const libs = {
    "/lib/scheduler.js": wrapForBrowser(path.join(ROOT, "src", "scheduler.js"), "CueScheduler"),
    "/lib/ignorelog.js": wrapForBrowser(path.join(ROOT, "src", "ignorelog.js"), "CueIgnoreLog"),
    "/lib/focus.js": wrapForBrowser(path.join(ROOT, "src", "focus.js"), "CueFocus"),
  }

  const clientIp = (req) => (trustProxy && String(req.headers["x-forwarded-for"] || "").split(",")[0].trim()) || req.socket.remoteAddress || "?"

  /** POST /api/shrink: { task: { title, first_step, estimate_min } } -> { proposal }. Same limits as plans. */
  async function handleShrink(req, res) {
    let body
    try {
      body = JSON.parse(await readBody(req))
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.status ? err.message : "Send JSON." })
    }
    const t = body?.task
    const title = typeof t?.title === "string" ? t.title.trim() : ""
    if (!title || title.length > 200) return sendJson(res, 400, { error: "Send the task to shrink." })
    const task = {
      title,
      first_step: typeof t.first_step === "string" ? t.first_step.slice(0, 300) : "",
      estimate_min: Number.isFinite(Number(t.estimate_min)) ? Number(t.estimate_min) : 15,
    }
    const limited = limiter.take(clientIp(req))
    if (limited) return sendJson(res, 429, { error: limited })
    try {
      // Like plans: the task text is used for this one request and never stored or logged.
      return sendJson(res, 200, { proposal: await shrinkTask({ task }) })
    } catch (err) {
      if (err?.name === "PlannerError") return sendJson(res, 422, { error: err.message })
      log.error(`[api/shrink] ${err?.message || err}`)
      return sendJson(res, 500, { error: "Couldn't shrink it. Please try again." })
    }
  }

  async function handlePlan(req, res) {
    const ip = clientIp(req)
    let body
    try {
      body = JSON.parse(await readBody(req))
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.status ? err.message : "Send JSON." })
    }
    const text = typeof body?.text === "string" ? body.text.trim() : ""
    if (!text) return sendJson(res, 400, { error: "Tell me a little about your day first." })
    if (text.length > MAX_TEXT_CHARS) return sendJson(res, 400, { error: `That's a lot! Keep it under ${MAX_TEXT_CHARS} characters.` })
    const now = visitorNow(body.localDate, body.localTime)
    if (!now) return sendJson(res, 400, { error: "Missing your local date and time." })

    const limited = limiter.take(ip)
    if (limited) return sendJson(res, 429, { error: limited })

    try {
      // What visitors type is used for this one request and never stored or logged.
      const plan = await makePlan({ text, now })
      return sendJson(res, 200, { plan })
    } catch (err) {
      if (err?.name === "PlannerError") return sendJson(res, 422, { error: err.message })
      log.error(`[api/plan] ${err?.message || err}`)
      return sendJson(res, 500, { error: "Something went wrong making your plan. Please try again." })
    }
  }

  return http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost")
    const p = url.pathname
    const method = req.method

    if (p === "/api/plan") {
      if (method !== "POST") return sendJson(res, 405, { error: "Use POST." })
      return handlePlan(req, res).catch((err) => {
        log.error(`[api/plan] ${err?.message || err}`)
        if (!res.headersSent) sendJson(res, 500, { error: "Something went wrong." })
      })
    }
    if (p === "/api/shrink") {
      if (method !== "POST") return sendJson(res, 405, { error: "Use POST." })
      if (!shrinkTask) return sendJson(res, 404, { error: "Not available." })
      return handleShrink(req, res).catch((err) => {
        log.error(`[api/shrink] ${err?.message || err}`)
        if (!res.headersSent) sendJson(res, 500, { error: "Something went wrong." })
      })
    }
    if (method !== "GET" && method !== "HEAD") return send(res, 405, "Method not allowed")

    // The free in-browser version
    if (p === "/app") return send(res, 301, "", { Location: "/app/" })
    if (p === "/app/" || p === "/app/index.html")
      return send(res, 200, method === "HEAD" ? "" : appPage, { "Content-Type": TYPES[".html"], "Cache-Control": "no-cache" })
    if (p === "/app/styles.css" || p === "/app/app.js") return serveFile(res, path.join(RENDERER, path.basename(p)), { method, cache: "no-cache" })
    if (p === "/app/web.js" || p === "/app/web.css" || p === "/app/popout.css") return serveFile(res, path.join(PUBLIC, "app", path.basename(p)), { method, cache: "no-cache" })
    if (Object.hasOwn(libs, p)) return send(res, 200, method === "HEAD" ? "" : libs[p], { "Content-Type": TYPES[".js"], "Cache-Control": "no-cache" })

    // Self-hosted font
    if (p.startsWith("/fonts/")) {
      const file = safeJoin(FONTS, p.slice("/fonts/".length))
      return file ? serveFile(res, file, { method, cache: "public, max-age=31536000, immutable" }) : send(res, 404, "Not found")
    }

    // Landing page and its assets
    const file = safeJoin(PUBLIC, p === "/" ? "index.html" : p.slice(1))
    if (!file || file.startsWith(path.join(PUBLIC, "app"))) return send(res, 404, "Not found")
    return serveFile(res, file, { method })
  })
}

module.exports = { createSiteServer, createLimiter, visitorNow, safeJoin }

// ---------- run ----------
if (require.main === module) {
  const OpenAI = require("openai")
  const { loadConfig } = require("../src/config")
  const { createPlan, shrinkTask } = require("../src/planner")

  const config = loadConfig()
  if (config.missing.length) {
    console.error(`Missing ${config.missing.join(", ")} in ${config.envFiles[0]}. The site will run, but /api/plan will fail.`)
  }
  const client = config.missing.length ? null : new OpenAI({ baseURL: config.baseURL, apiKey: config.apiKey, timeout: 45_000, maxRetries: 1 })
  const intEnv = (name, fallback) => (Number.parseInt(process.env[name], 10) > 0 ? Number.parseInt(process.env[name], 10) : fallback)

  const server = createSiteServer({
    makePlan: async ({ text, now }) => {
      if (!client) throw new Error("LLM is not configured")
      return createPlan({ client, model: config.model, text, now })
    },
    shrinkTask: async ({ task }) => {
      if (!client) throw new Error("LLM is not configured")
      return shrinkTask({ client, model: config.model, task })
    },
    limits: { perIp: intEnv("PLANS_PER_IP", 8), perDay: intEnv("DAILY_PLAN_LIMIT", 500) },
    trustProxy: process.env.TRUST_PROXY === "1",
  })
  const port = intEnv("PORT", 4321)
  server.listen(port, () => console.log(`Cue website: http://localhost:${port}`))
}
