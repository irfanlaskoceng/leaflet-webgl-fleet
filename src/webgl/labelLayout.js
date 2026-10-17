// Pure label placement geometry (screen space, CSS px, Y down, angles clockwise
// in degrees like the sprite heading).
//
// Modes:
// - 'none':            horizontal text, centered under the rotated sprite.
// - 'heading':         the label is attached to the vehicle like a decal: it sits
//                      behind the vehicle and rotates with it (may be upside down).
// - 'heading-upright': like 'heading', but text is flipped 180° when it would be
//                      upside down, so it always reads left to right.
import { spriteExtents } from './picking.js'

export const LABEL_ROTATION_MODES = ['none', 'heading', 'heading-upright']

// Maps an angle to [-90, 90): same line direction, never upside down.
export function uprightAngle(deg) {
  let r = ((deg % 360) + 540) % 360 - 180 // (-180, 180]
  if (r >= 90) r -= 180
  else if (r < -90) r += 180
  return r
}

// Returns the label center offset from the marker position and its rotation.
// w/h: label size in CSS px; offset: [x, y] option (y = gap below the sprite).
export function labelPlacement(m, w, h, mode, offset) {
  if (mode !== 'heading' && mode !== 'heading-upright') {
    return { dx: offset[0], dy: spriteExtents(m).bottom + offset[1] + h / 2, rotation: 0 }
  }
  // Sprite-local frame (unrotated, anchor at origin): center the label under the
  // sprite's bottom edge, then rotate that point with the vehicle.
  const lx = (0.5 - m.anchor[0]) * m.size[0] + offset[0]
  const ly = (1 - m.anchor[1]) * m.size[1] + offset[1] + h / 2
  const a = m.heading * Math.PI / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  return {
    dx: c * lx - s * ly,
    dy: s * lx + c * ly,
    rotation: mode === 'heading' ? m.heading : uprightAngle(m.heading),
  }
}

// Axis-aligned bounds of a w x h rect centered at (cx, cy) rotated by deg.
export function rotatedRectBounds(cx, cy, w, h, deg) {
  const a = deg * Math.PI / 180
  const c = Math.abs(Math.cos(a))
  const s = Math.abs(Math.sin(a))
  const bw = w * c + h * s
  const bh = w * s + h * c
  return { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh }
}

// True when (px, py) is inside the rotated rect, grown by `tolerance` px.
export function rotatedRectContains(px, py, cx, cy, w, h, deg, tolerance = 0) {
  const a = deg * Math.PI / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  const dx = px - cx
  const dy = py - cy
  // Inverse rotation back into the label's own frame.
  const lx = c * dx + s * dy
  const ly = -s * dx + c * dy
  return Math.abs(lx) <= w / 2 + tolerance && Math.abs(ly) <= h / 2 + tolerance
}
