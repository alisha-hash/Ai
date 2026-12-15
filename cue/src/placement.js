// Where to put the panel next to whatever opened it (bubble or tray icon).
// Pure function, so it can be tested without screens.

/**
 * @param {{x:number,y:number,width:number,height:number}|null} anchor  bubble or tray bounds
 * @param {{x:number,y:number,width:number,height:number}} workArea  usable screen area (no taskbar)
 * @param {{width:number,height:number}} size  panel size
 * @returns {{x:number,y:number}}
 */
function placePanel(anchor, workArea, size, gap = 10) {
  const w = workArea
  const clampX = (x) => Math.min(Math.max(x, w.x + gap), w.x + w.width - size.width - gap)
  const clampY = (y) => Math.min(Math.max(y, w.y + gap), w.y + w.height - size.height - gap)

  if (!anchor) return { x: clampX(w.x + w.width - size.width), y: clampY(w.y + w.height - size.height) }

  // Horizontally: line the panel's right edge up with the anchor's, unless that
  // runs off the left of the screen; then line up the left edges.
  let x = anchor.x + anchor.width - size.width
  if (x < w.x + gap) x = anchor.x

  // Vertically: above the anchor if it fits, else below, else beside it.
  const above = anchor.y - size.height - gap
  const below = anchor.y + anchor.height + gap
  let y
  if (above >= w.y + gap) y = above
  else if (below + size.height <= w.y + w.height - gap) y = below
  else {
    y = anchor.y + anchor.height / 2 - size.height / 2
    // No room above or below: put it beside the anchor instead.
    x = anchor.x - size.width - gap >= w.x + gap ? anchor.x - size.width - gap : anchor.x + anchor.width + gap
  }
  return { x: Math.round(clampX(x)), y: Math.round(clampY(y)) }
}

module.exports = { placePanel }
