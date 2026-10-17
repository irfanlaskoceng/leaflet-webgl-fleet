import { describe, expect, it } from 'vitest'
import { labelPlacement, rotatedRectBounds, rotatedRectContains, uprightAngle } from '../src/webgl/labelLayout.js'

// 20 x 40 sprite centered on its position; label 60 x 16; gap 2 px.
const sprite = (heading) => ({ size: [20, 40], anchor: [0.5, 0.5], heading })
const W = 60
const H = 16
const OFFSET = [0, 2]

describe('uprightAngle', () => {
  it.each([
    [0, 0], [45, 45], [89, 89], [90, -90], [135, -45], [180, 0],
    [269, 89], [270, 90 - 180], [300, -60], [360, 0], [-45, -45], [-90, -90], [-91, 89],
  ])('%d° -> %d°', (input, expected) => {
    expect(uprightAngle(input)).toBeCloseTo(expected, 9)
  })

  it('always returns an angle in [-90, 90)', () => {
    for (let a = -720; a <= 720; a += 7.5) {
      const r = uprightAngle(a)
      expect(r).toBeGreaterThanOrEqual(-90)
      expect(r).toBeLessThan(90)
      // Same line direction: differs from the input by a multiple of 180°.
      expect(Math.abs(((a - r) % 180 + 180) % 180)).toBeCloseTo(0, 9)
    }
  })
})

describe('labelPlacement', () => {
  it("'none' keeps the horizontal label under the rotated sprite", () => {
    expect(labelPlacement(sprite(0), W, H, 'none', OFFSET)).toEqual({ dx: 0, dy: 20 + 2 + 8, rotation: 0 })
    const east = labelPlacement(sprite(90), W, H, 'none', OFFSET)
    expect(east.rotation).toBe(0)
    expect(east.dy).toBeCloseTo(10 + 2 + 8) // sprite lies horizontally: bottom is 10 px down
  })

  it("'heading' attaches the label behind the vehicle and rotates with it", () => {
    const north = labelPlacement(sprite(0), W, H, 'heading', OFFSET)
    expect(north).toEqual({ dx: 0, dy: 30, rotation: 0 }) // same as 'none' when heading north
    const east = labelPlacement(sprite(90), W, H, 'heading', OFFSET)
    expect(east.dx).toBeCloseTo(-30) // behind an east-bound vehicle = to its left
    expect(east.dy).toBeCloseTo(0)
    expect(east.rotation).toBe(90)
    const south = labelPlacement(sprite(180), W, H, 'heading', OFFSET)
    expect(south.dy).toBeCloseTo(-30)
    expect(south.rotation).toBe(180) // upside down in pure 'heading' mode
  })

  it("'heading-upright' uses the same position but never upside-down text", () => {
    for (const heading of [0, 30, 90, 135, 180, 225, 270, 315]) {
      const pure = labelPlacement(sprite(heading), W, H, 'heading', OFFSET)
      const upright = labelPlacement(sprite(heading), W, H, 'heading-upright', OFFSET)
      expect(upright.dx).toBeCloseTo(pure.dx)
      expect(upright.dy).toBeCloseTo(pure.dy)
      expect(upright.rotation).toBeGreaterThanOrEqual(-90)
      expect(upright.rotation).toBeLessThan(90)
    }
    expect(labelPlacement(sprite(180), W, H, 'heading-upright', OFFSET).rotation).toBeCloseTo(0)
  })

  it('does not overlap the sprite for any heading (rotated modes)', () => {
    for (let heading = 0; heading < 360; heading += 15) {
      const g = labelPlacement(sprite(heading), W, H, 'heading-upright', OFFSET)
      // Distance from sprite center to label center along the vehicle axis is
      // half the sprite length + gap + half the label height.
      expect(Math.hypot(g.dx, g.dy)).toBeCloseTo(20 + 2 + 8)
    }
  })
})

describe('rotatedRectBounds / rotatedRectContains', () => {
  it('bounds match the rect when not rotated and swap sides at 90°', () => {
    expect(rotatedRectBounds(100, 50, 60, 16, 0)).toEqual({ x: 70, y: 42, w: 60, h: 16 })
    const b = rotatedRectBounds(100, 50, 60, 16, 90)
    expect(b.w).toBeCloseTo(16)
    expect(b.h).toBeCloseTo(60)
  })

  it('bounds contain every corner at any angle', () => {
    for (let deg = 0; deg < 360; deg += 20) {
      const b = rotatedRectBounds(0, 0, 60, 16, deg)
      const a = deg * Math.PI / 180
      for (const [x, y] of [[-30, -8], [30, -8], [30, 8], [-30, 8]]) {
        const px = Math.cos(a) * x - Math.sin(a) * y
        const py = Math.sin(a) * x + Math.cos(a) * y
        expect(px).toBeGreaterThanOrEqual(b.x - 1e-9)
        expect(px).toBeLessThanOrEqual(b.x + b.w + 1e-9)
        expect(py).toBeGreaterThanOrEqual(b.y - 1e-9)
        expect(py).toBeLessThanOrEqual(b.y + b.h + 1e-9)
      }
    }
  })

  it('hit-tests the rotated label, not its bounding box', () => {
    // 60 x 16 label rotated 90°: it is tall and thin.
    expect(rotatedRectContains(0, 25, 0, 0, 60, 16, 90)).toBe(true)
    expect(rotatedRectContains(25, 0, 0, 0, 60, 16, 90)).toBe(false)
    // 45°: a point in the bounding-box corner but outside the label.
    expect(rotatedRectContains(20, -20, 0, 0, 60, 16, 45)).toBe(false)
    expect(rotatedRectContains(15, 15, 0, 0, 60, 16, 45)).toBe(true)
    expect(rotatedRectContains(0, 9, 0, 0, 60, 16, 0, 2)).toBe(true) // tolerance
  })
})
