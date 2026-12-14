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
    window.nudgeBubble.dragStart()
  }
  // One move message per frame is plenty.
  if (!movePending) {
    movePending = true
    requestAnimationFrame(() => {
      movePending = false
      window.nudgeBubble.dragMove()
    })
  }
})

function endPress(e) {
  if (!press) return
  if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId)
  if (press.dragging) {
    window.nudgeBubble.dragEnd()
    el.classList.remove("dragging")
    ignoreClicksUntil = Date.now() + 250
  }
  press = null
}
el.addEventListener("pointerup", endPress)
el.addEventListener("pointercancel", endPress)

el.addEventListener("click", (e) => {
  if (Date.now() < ignoreClicksUntil) return
  if (e.detail <= 1) window.nudgeBubble.open(false) // the 2nd click of a double-click is handled below
})
el.addEventListener("dblclick", () => {
  if (Date.now() >= ignoreClicksUntil) window.nudgeBubble.open(true)
})
el.addEventListener("contextmenu", (e) => {
  e.preventDefault()
  window.nudgeBubble.menu()
})
// Keyboard users (if the bubble is ever focused): Enter/Space open it.
el.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") window.nudgeBubble.open(true)
})
