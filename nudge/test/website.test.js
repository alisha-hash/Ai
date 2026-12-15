const test = require("node:test")
const assert = require("node:assert/strict")
const { createSiteServer, createLimiter, visitorNow, safeJoin } = require("../website/server")
const { PlannerError } = require("../src/planner")

const plan = { tasks: [{ title: "Reply to Ada", estimate_min: 15, first_step: "Open the thread", priority: 1, suggested_time: "09:30" }], deferred: [] }

/** Start a site server on a free port with a fake planner; returns helpers. */
async function startSite(makePlan, limits = { perIp: 3, perDay: 100 }) {
  const calls = []
  const server = createSiteServer({
    makePlan: async (args) => {
      calls.push(args)
      return makePlan(args)
    },
    limits,
    log: { error() {} },
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${server.address().port}`
  const post = (body) =>
    fetch(`${base}/api/plan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  return { base, post, calls, close: () => new Promise((r) => server.close(r)) }
}

const ok = { text: "reply to Ada", localDate: "2026-12-14", localTime: "08:40" }

test("POST /api/plan returns the plan and passes the visitor's local time", async () => {
  const site = await startSite(async () => plan)
  try {
    const res = await site.post(ok)
    assert.equal(res.status, 200)
    assert.deepEqual((await res.json()).plan, plan)
    assert.equal(site.calls[0].now.getHours(), 8)
    assert.equal(site.calls[0].now.getMinutes(), 40)
  } finally {
    await site.close()
  }
})

test("POST /api/plan validates input before calling the model", async () => {
  const site = await startSite(async () => plan)
  try {
    assert.equal((await site.post({ ...ok, text: "  " })).status, 400)
    assert.equal((await site.post({ ...ok, text: "x".repeat(2001) })).status, 400)
    assert.equal((await site.post({ ...ok, localTime: "25:00" })).status, 400)
    const big = await fetch(`${site.base}/api/plan`, { method: "POST", body: "x".repeat(20_000) }).catch(() => null)
    assert.ok(!big || big.status === 413 || big.status === 400)
    assert.equal(site.calls.length, 0)
  } finally {
    await site.close()
  }
})

test("POST /api/plan rate-limits each visitor", async () => {
  const site = await startSite(async () => plan, { perIp: 2, perDay: 100 })
  try {
    assert.equal((await site.post(ok)).status, 200)
    assert.equal((await site.post(ok)).status, 200)
    const third = await site.post(ok)
    assert.equal(third.status, 429)
    assert.match((await third.json()).error, /few minutes/)
    assert.equal(site.calls.length, 2)
  } finally {
    await site.close()
  }
})

test("planner errors are shown to the visitor; other errors are not", async () => {
  const friendly = await startSite(async () => {
    throw new PlannerError("The LLM account is out of credits.")
  })
  try {
    const res = await friendly.post(ok)
    assert.equal(res.status, 422)
    assert.equal((await res.json()).error, "The LLM account is out of credits.")
  } finally {
    await friendly.close()
  }
  const internal = await startSite(async () => {
    throw new Error("secret internal detail")
  })
  try {
    const res = await internal.post(ok)
    assert.equal(res.status, 500)
    assert.doesNotMatch((await res.json()).error, /secret/)
  } finally {
    await internal.close()
  }
})

test("pages: landing, the free app (with the web bridge), and no path tricks", async () => {
  const site = await startSite(async () => plan)
  try {
    const home = await fetch(`${site.base}/`)
    assert.equal(home.status, 200)
    assert.match(home.headers.get("content-security-policy"), /default-src 'self'/)
    const homeHtml = await home.text()
    assert.match(homeHtml, /Make today/)
    assert.doesNotMatch(homeHtml, /Nudge/, "renamed to Cue")

    assert.equal((await fetch(`${site.base}/app`, { redirect: "manual" })).status, 301)
    const app = await (await fetch(`${site.base}/app/`)).text()
    assert.match(app, /connect-src 'self'/)
    assert.ok(app.indexOf("web.js") < app.indexOf('src="app.js"'), "web bridge loads before the panel script")

    const sched = await (await fetch(`${site.base}/lib/scheduler.js`)).text()
    assert.match(sched, /window\.CueScheduler/)
    const ignoreLib = await (await fetch(`${site.base}/lib/ignorelog.js`)).text()
    assert.match(ignoreLib, /window\.CueIgnoreLog/)
    assert.ok(app.indexOf("/lib/ignorelog.js") < app.indexOf("web.js"), "the ignore-log library loads before the web bridge")
    assert.match(await (await fetch(`${site.base}/lib/focus.js`)).text(), /window\.CueFocus/)
    assert.ok(app.indexOf("/lib/focus.js") < app.indexOf("web.js"), "the focus library loads before the web bridge")
    assert.match(app, /<title>Cue: try it free<\/title>/)
    assert.equal((await fetch(`${site.base}/app/popout.css`)).status, 200, "the pinned window's styles")
    assert.equal((await fetch(`${site.base}/fonts/outfit-latin-wght-normal.woff2`)).status, 200)

    for (const p of ["/..%2f..%2f.env", "/%2e%2e/%2e%2e/.env", "/app/../../.env", "/fonts/..%2f..%2f..%2fpackage.json"]) {
      const res = await fetch(`${site.base}${p}`)
      assert.equal(res.status, 404, p)
    }
    assert.equal((await fetch(`${site.base}/api/plan`)).status, 405)
  } finally {
    await site.close()
  }
})

test("limiter: per-day cap and the 15-minute window", () => {
  let t = new Date(2026, 11, 14, 9, 0).getTime()
  const limiter = createLimiter({ perIp: 1, perDay: 2, now: () => t })
  assert.equal(limiter.take("a"), null)
  assert.match(limiter.take("a"), /few minutes/)
  t += 16 * 60 * 1000
  assert.equal(limiter.take("a"), null)
  assert.match(limiter.take("b"), /busy today/)
  t += 24 * 60 * 60 * 1000
  assert.equal(limiter.take("b"), null)
})

test("visitorNow and safeJoin", () => {
  assert.equal(visitorNow("2026-12-14", "21:05").getHours(), 21)
  assert.equal(visitorNow("2026-12-14", "9:05"), null)
  assert.equal(visitorNow("nope", "09:05"), null)
  assert.equal(safeJoin("/srv/public", "../secret"), null)
  assert.equal(safeJoin("/srv/public", "%2e%2e/secret"), null)
  assert.ok(safeJoin("/srv/public", "styles.css"))
})

test("POST /api/shrink: validates, returns the proposal, shares the rate limit, explains planner errors", async () => {
  const calls = []
  const server = createSiteServer({
    makePlan: async () => plan,
    shrinkTask: async ({ task }) => {
      calls.push(task)
      if (task.title === "boom") throw new Error("secret upstream detail")
      if (task.title === "empty") throw new PlannerError("There's no task to shrink.")
      return { title: "Slide 4 title", first_step: "Open slide 4", estimate_min: 5 }
    },
    limits: { perIp: 3, perDay: 100 },
    log: { error() {} },
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${server.address().port}`
  const shrink = (body) => fetch(`${base}/api/shrink`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  try {
    assert.equal((await shrink({ task: { title: " " } })).status, 400)
    assert.equal((await shrink({ task: { title: "x".repeat(201) } })).status, 400)
    assert.equal(calls.length, 0)

    const res = await shrink({ task: { title: "Finish the deck", first_step: "Open it", estimate_min: 90 } })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).proposal.title, "Slide 4 title")
    assert.deepEqual(calls[0], { title: "Finish the deck", first_step: "Open it", estimate_min: 90 })

    const planned = await shrink({ task: { title: "empty" } })
    assert.equal(planned.status, 422)
    const boom = await shrink({ task: { title: "boom" } })
    assert.equal(boom.status, 500)
    assert.doesNotMatch(await boom.text(), /secret/)

    assert.equal((await shrink({ task: { title: "one more" } })).status, 429)
  } finally {
    await new Promise((r) => server.close(r))
  }
})
