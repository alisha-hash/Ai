const test = require("node:test")
const assert = require("node:assert/strict")
const { parsePlanJson, normalizePlan, createPlan, buildMessages, PlannerError } = require("../src/planner")

const morning = new Date(2026, 11, 14, 8, 0)

const good = {
  tasks: [
    { title: "Reply to Ada's email", estimate_min: 10, first_step: "Open the thread and write one line", priority: 1, suggested_time: "09:30" },
  ],
  deferred: ["fix portfolio"],
}

/** A fake OpenAI client that returns the given replies in order and records requests. */
function fakeClient(...replies) {
  const calls = []
  return {
    calls,
    chat: {
      completions: {
        create: async (body) => {
          calls.push(body)
          const next = replies.shift()
          if (next instanceof Error) throw next
          return { choices: [{ message: { content: next } }] }
        },
      },
    },
  }
}

test("parsePlanJson accepts plain JSON, fenced JSON and JSON wrapped in prose", () => {
  assert.deepEqual(parsePlanJson(JSON.stringify(good)), good)
  assert.deepEqual(parsePlanJson("```json\n" + JSON.stringify(good) + "\n```"), good)
  assert.deepEqual(parsePlanJson("Here you go:\n" + JSON.stringify(good) + "\nGood luck!"), good)
  assert.throws(() => parsePlanJson("no json here"))
  assert.throws(() => parsePlanJson(""))
})

test("normalizePlan enforces max 3 tasks and max 2 deferred, ordered by priority", () => {
  const raw = {
    tasks: [4, 2, 1, 3].map((p) => ({ title: `T${p}`, first_step: "Open the doc", priority: p, estimate_min: 15 })),
    deferred: ["a", "b", "c"],
  }
  const { plan, issues } = normalizePlan(raw)
  assert.deepEqual(plan.tasks.map((t) => t.title), ["T1", "T2", "T3"])
  assert.deepEqual(plan.tasks.map((t) => t.priority), [1, 2, 3])
  assert.deepEqual(plan.deferred, ["a", "b"])
  assert.ok(issues.some((i) => /at most 3/.test(i)))
})

test("normalizePlan defaults bad estimates to 15 and drops invalid times", () => {
  const { plan } = normalizePlan({
    tasks: [
      { title: "A", first_step: "Open it", estimate_min: "soon", suggested_time: "25:00" },
      { title: "B", first_step: "Open it", estimate_min: 0, suggested_time: "9:05" },
    ],
  })
  assert.equal(plan.tasks[0].estimate_min, 15)
  assert.equal(plan.tasks[0].suggested_time, null)
  assert.equal(plan.tasks[1].estimate_min, 15)
  assert.equal(plan.tasks[1].suggested_time, "09:05")
  assert.deepEqual(plan.deferred, [])
})

test("normalizePlan flags missing and planning-style first steps", () => {
  const { issues } = normalizePlan({
    tasks: [
      { title: "A", first_step: "" },
      { title: "B", first_step: "Plan the slides" },
      { title: "C", first_step: "Open the slides file" },
    ],
  })
  assert.equal(issues.length, 2)
  assert.match(issues[0], /"A" has no first_step/)
  assert.match(issues[1], /"B".*planning/)
})

test("normalizePlan removes times already past and flags them for a retry", () => {
  const raw = { tasks: [{ title: "Dentist", first_step: "Grab keys", suggested_time: "13:30" }, { title: "Deck", first_step: "Open file", suggested_time: "21:30" }] }
  const { plan, issues } = normalizePlan(raw, new Date(2026, 11, 14, 21, 5))
  assert.equal(plan.tasks[0].suggested_time, null)
  assert.equal(plan.tasks[1].suggested_time, "21:30")
  assert.match(issues[0], /13:30 is already past/)
})

test("createPlan retries when a time is in the past, then keeps the corrected time", async () => {
  const now = new Date(2026, 11, 14, 21, 5)
  const past = { tasks: [{ ...good.tasks[0], suggested_time: "09:30" }], deferred: [] }
  const fixed = { tasks: [{ ...good.tasks[0], suggested_time: "21:15" }], deferred: [] }
  const client = fakeClient(JSON.stringify(past), JSON.stringify(fixed))
  const plan = await createPlan({ client, model: "m", text: "reply to Ada", now })
  assert.equal(client.calls.length, 2)
  assert.equal(plan.tasks[0].suggested_time, "21:15")
})

test("createPlan uses JSON mode and returns the cleaned plan", async () => {
  const client = fakeClient(JSON.stringify(good))
  const plan = await createPlan({ client, model: "m", text: "reply to Ada, fix portfolio sometime", now: morning })
  assert.deepEqual(plan, good)
  assert.deepEqual(client.calls[0].response_format, { type: "json_object" })
  assert.equal(client.calls[0].model, "m")
})

test("createPlan retries once when a first step is vague, and keeps the fixed reply", async () => {
  const vague = { tasks: [{ ...good.tasks[0], first_step: "Think about what to say" }], deferred: [] }
  const client = fakeClient(JSON.stringify(vague), JSON.stringify(good))
  const plan = await createPlan({ client, model: "m", text: "reply to Ada", now: morning })
  assert.equal(client.calls.length, 2)
  assert.match(client.calls[1].messages.at(-1).content, /not a physical action/)
  assert.equal(plan.tasks[0].first_step, good.tasks[0].first_step)
})

test("createPlan fills a concrete first step if the retry is still vague", async () => {
  const vague = { tasks: [{ title: "Write report", first_step: "Plan it", priority: 1 }], deferred: [] }
  const client = fakeClient(JSON.stringify(vague), JSON.stringify(vague))
  const plan = await createPlan({ client, model: "m", text: "write report", now: morning })
  assert.equal(plan.tasks[0].first_step, "Set a 5-minute timer and start: Write report")
})

test("createPlan retries when the reply is not JSON", async () => {
  const client = fakeClient("Sure! Here's your plan: do stuff", JSON.stringify(good))
  const plan = await createPlan({ client, model: "m", text: "reply to Ada", now: morning })
  assert.deepEqual(plan, good)
})

test("createPlan falls back to prompt-only JSON when the endpoint rejects response_format", async () => {
  const unsupported = Object.assign(new Error("response_format is not supported by this model"), { status: 400 })
  const client = fakeClient(unsupported, JSON.stringify(good))
  const plan = await createPlan({ client, model: "m", text: "reply to Ada", now: morning })
  assert.deepEqual(plan, good)
  assert.equal(client.calls[1].response_format, undefined)
})

test("createPlan explains auth and credit errors in plain words", async () => {
  const auth = Object.assign(new Error("Invalid API key"), { status: 401 })
  await assert.rejects(createPlan({ client: fakeClient(auth), model: "m", text: "x", now: morning }), (e) => e instanceof PlannerError && /LLM_API_KEY/.test(e.message))
  const credits = Object.assign(new Error("Credit balance exhausted"), { status: 403 })
  await assert.rejects(createPlan({ client: fakeClient(credits), model: "m", text: "x", now: morning }), /out of credits/)
})

test("createPlan refuses empty input without calling the model", async () => {
  const client = fakeClient()
  await assert.rejects(createPlan({ client, model: "m", text: "   ", now: morning }), PlannerError)
  assert.equal(client.calls.length, 0)
})

test("buildMessages includes the current time and the rules", () => {
  const [system, user] = buildMessages("stuff", new Date(2026, 11, 14, 8, 5))
  assert.match(system.content, /JSON only/)
  assert.match(system.content, /at most 3/)
  assert.match(system.content, /Never invent tasks/)
  assert.match(user.content, /08:05/)
})

// ---------- "Shrink it" ----------
const { normalizeShrink, shrinkTask, buildShrinkMessages } = require("../src/planner")
const big = { title: "Finish the investor deck", first_step: "Open the deck", estimate_min: 120 }

test("normalizeShrink keeps a small concrete piece and flags a big or vague one", () => {
  const ok = normalizeShrink({ title: "Write slide 4's title", first_step: "Open slide 4 and type the title", estimate_min: 5 })
  assert.deepEqual(ok.issues, [])
  assert.equal(ok.task.estimate_min, 5)
  const tooBig = normalizeShrink({ title: "x", first_step: "Open the file", estimate_min: 45 })
  assert.equal(tooBig.task.estimate_min, 10)
  assert.ok(tooBig.issues.some((i) => /10 or less/.test(i)))
  const vague = normalizeShrink({ title: "x", first_step: "Plan the deck", estimate_min: 5 })
  assert.ok(vague.issues.some((i) => /planning/.test(i)))
  assert.equal(normalizeShrink({ title: "x", first_step: "Open it", estimate_min: "nope" }).task.estimate_min, 5)
})

test("shrinkTask returns the model's small piece in JSON mode", async () => {
  const client = fakeClient(JSON.stringify({ title: "Title and one bullet for slide 4", first_step: "Open slide 4", estimate_min: 7 }))
  const out = await shrinkTask({ client, model: "m", task: big })
  assert.deepEqual(out, { title: "Title and one bullet for slide 4", first_step: "Open slide 4", estimate_min: 7 })
  assert.equal(client.calls[0].response_format?.type, "json_object")
  assert.match(JSON.stringify(buildShrinkMessages(big)), /investor deck/)
})

test("shrinkTask retries once on a bad reply, then falls back to the first 5 minutes", async () => {
  const fixed = fakeClient("not json", JSON.stringify({ title: "Slide 4 title", first_step: "Open slide 4", estimate_min: 5 }))
  assert.equal((await shrinkTask({ client: fixed, model: "m", task: big })).title, "Slide 4 title")
  assert.equal(fixed.calls.length, 2)

  const stuck = fakeClient("nope", "still nope")
  const out = await shrinkTask({ client: stuck, model: "m", task: big })
  assert.equal(stuck.calls.length, 2)
  assert.equal(out.title, "First 5 minutes of: Finish the investor deck")
  assert.equal(out.first_step, "Open the deck")
  assert.equal(out.estimate_min, 5)
})

test("shrinkTask refuses an empty task without calling the model", async () => {
  const client = fakeClient()
  await assert.rejects(shrinkTask({ client, model: "m", task: { title: " " } }), PlannerError)
  assert.equal(client.calls.length, 0)
})

test("normalizeShrink drops a '(~5 min)' the model tacks onto the title", () => {
  assert.equal(normalizeShrink({ title: "Write slide 1 headline (~5 min)", first_step: "Open it", estimate_min: 5 }).task.title, "Write slide 1 headline")
  assert.equal(normalizeShrink({ title: "Walk 10 min", first_step: "Put shoes on", estimate_min: 10 }).task.title, "Walk 10 min")
})
