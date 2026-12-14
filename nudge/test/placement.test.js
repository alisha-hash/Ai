const test = require("node:test")
const assert = require("node:assert/strict")
const { placePanel } = require("../src/placement")

const work = { x: 0, y: 0, width: 1920, height: 1040 } // 1080p with a 40px taskbar at the bottom
const panel = { width: 390, height: 640 }
const inside = (p) =>
  p.x >= work.x && p.y >= work.y && p.x + panel.width <= work.x + work.width && p.y + panel.height <= work.y + work.height

test("bubble in the bottom-right corner: panel opens above it, right edges lined up", () => {
  const bubble = { x: 1840, y: 960, width: 56, height: 56 }
  const p = placePanel(bubble, work, panel)
  assert.equal(p.x, 1840 + 56 - 390)
  assert.equal(p.y, 960 - 640 - 10)
  assert.ok(inside(p))
})

test("bubble near the top: panel opens below it", () => {
  const p = placePanel({ x: 900, y: 40, width: 56, height: 56 }, work, panel)
  assert.equal(p.y, 40 + 56 + 10)
  assert.ok(inside(p))
})

test("bubble near the left edge: panel lines up with its left edge", () => {
  const p = placePanel({ x: 20, y: 900, width: 56, height: 56 }, work, panel)
  assert.equal(p.x, 20)
  assert.ok(inside(p))
})

test("bubble in the middle of a short screen: panel goes beside it", () => {
  const short = { x: 0, y: 0, width: 1920, height: 700 }
  const p = placePanel({ x: 1000, y: 320, width: 56, height: 56 }, short, panel)
  assert.equal(p.x, 1000 - 390 - 10)
})

test("tray icon in the taskbar (outside the work area): panel stays on screen", () => {
  const tray = { x: 1700, y: 1048, width: 24, height: 24 }
  const p = placePanel(tray, work, panel)
  assert.ok(inside(p))
})

test("no anchor: bottom-right of the screen", () => {
  const p = placePanel(null, work, panel)
  assert.ok(inside(p))
  assert.equal(p.x, 1920 - 390 - 10)
})

test("second monitor to the left (negative coordinates)", () => {
  const left = { x: -1920, y: 0, width: 1920, height: 1040 }
  const p = placePanel({ x: -80, y: 960, width: 56, height: 56 }, left, panel)
  assert.ok(p.x >= -1920 && p.x + panel.width <= 0)
})
