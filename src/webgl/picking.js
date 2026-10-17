// Pure geometry for CPU picking. Uses the same conventions as the vertex shader:
// screen Y points down, heading 0 = north (sprite top faces up), clockwise.

// Rotates a sprite-local offset (relative to the anchor) to screen space.
function rotate(x, y, c, s) {
  return [c * x - s * y, s * x + c * y]
}

// Extents of the rotated sprite around its anchor point, in CSS px (all >= 0):
// how far it reaches up, down, left and right of the marker position.
export function spriteExtents(m) {
  const angle = m.heading * Math.PI / 180
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  let minX = 0; let maxX = 0; let minY = 0; let maxY = 0
  for (const cx of [0, 1]) {
    for (const cy of [0, 1]) {
      const [x, y] = rotate((cx - m.anchor[0]) * m.size[0], (cy - m.anchor[1]) * m.size[1], c, s)
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  return { top: -minY, bottom: maxY, left: -minX, right: maxX }
}

// Largest distance from the anchor to any sprite corner, at any heading.
export function spriteRadius(m) {
  const w = Math.max(m.anchor[0], 1 - m.anchor[0]) * m.size[0]
  const h = Math.max(m.anchor[1], 1 - m.anchor[1]) * m.size[1]
  return Math.hypot(w, h)
}

// True when screen point (px, py) is inside the rotated sprite drawn at (x, y),
// grown by `tolerance` px on every side.
export function spriteContains(px, py, x, y, m, tolerance = 0) {
  const angle = m.heading * Math.PI / 180
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  // Inverse rotation (transpose) back to sprite-local space.
  const dx = px - x
  const dy = py - y
  const lx = c * dx + s * dy
  const ly = -s * dx + c * dy
  const left = -m.anchor[0] * m.size[0] - tolerance
  const top = -m.anchor[1] * m.size[1] - tolerance
  return lx >= left && lx <= left + m.size[0] + tolerance * 2 &&
    ly >= top && ly <= top + m.size[1] + tolerance * 2
}

export function rectContains(px, py, r, tolerance = 0) {
  return px >= r.x - tolerance && px <= r.x + r.w + tolerance &&
    py >= r.y - tolerance && py <= r.y + r.h + tolerance
}
