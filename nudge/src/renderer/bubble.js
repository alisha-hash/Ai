// Bubble interactions: drag to move, click to open, double-click to open and
// type, right-click for the menu.
const el = document.getElementById("bubble")
const DRAG_THRESHOLD = 4 // px of movement before a press becomes a drag

let press = null // { x, y, dragging }
let movePending = false
let ignoreClicksUntil = 0 // a drag ends with a mouse-up that must not count as a click

el.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return
  el.setPointerCapture(e.pointerId) // keep getting moves when the cursor leaves the 56x56 window
  press = { x: e.screenX, y: e.screenY, dragging: false }
})

el.addEventListener("pointermove", (e) => {
  if (!press) return
  if (!press.dragging) {
    if (Math.hypot(e.screenX - press.x, e.screenY - press.y) < DRAG_THRESHOLD) return
    press.dragging = true
    el.classList.add("dragging")
    window.cueBubble.dragStart()
  }
  // One move message per frame is plenty.
  if (!movePending) {
    movePending = true
    requestAnimationFrame(() => {
      movePending = false
      window.cueBubble.dragMove()
    })
  }
})

function endPress(e) {
  if (!press) return
  if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId)
  if (press.dragging) {
    window.cueBubble.dragEnd()
    el.classList.remove("dragging")
    ignoreClicksUntil = Date.now() + 250
  }
  press = null
}
el.addEventListener("pointerup", endPress)
el.addEventListener("pointercancel", endPress)

el.addEventListener("click", (e) => {
  if (Date.now() < ignoreClicksUntil) return
  if (e.detail <= 1) window.cueBubble.open(false) // the 2nd click of a double-click is handled below
})
el.addEventListener("dblclick", () => {
  if (Date.now() >= ignoreClicksUntil) window.cueBubble.open(true)
})
el.addEventListener("contextmenu", (e) => {
  e.preventDefault()
  window.cueBubble.menu()
})
// Keyboard users (if the bubble is ever focused): Enter/Space open it.
el.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") window.cueBubble.open(true)
})

// ---------- focus timer ("Start with me") ----------
const progress = document.getElementById("ring-progress")
const mins = document.getElementById("mins")
const RING = 163.4
const DEFAULT_TITLE = el.title
let focus = null
let focusTimer = null

function drawFocus() {
  document.body.classList.toggle("focusing", !!focus)
  document.body.classList.toggle("checkin", focus?.phase === "checkin")
  if (!focus) {
    el.title = DEFAULT_TITLE
    return
  }
  const start = Date.parse(focus.roundStartedAt)
  const end = Date.parse(focus.endsAt)
  const left = Math.max(0, end - Date.now())
  const done = focus.phase === "checkin" ? 1 : Math.min(1, (Date.now() - start) / Math.max(1, end - start))
  progress.style.strokeDashoffset = String(RING * (1 - done))
  if (focus.phase === "checkin") {
    mins.textContent = "?"
    el.title = `Cue: time's up on "${focus.title}". Keep going?`
  } else {
    mins.textContent = left >= 60_000 ? `${Math.ceil(left / 60_000)}m` : `${Math.ceil(left / 1000)}s`
    el.title = `Cue: ${Math.ceil(left / 60_000)} min left on "${focus.title}"`
  }
}

window.cueBubble.onFocus((next) => {
  focus = next
  clearInterval(focusTimer)
  if (focus) focusTimer = setInterval(drawFocus, 1000)
  drawFocus()
})
