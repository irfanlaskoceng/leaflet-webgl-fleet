import { describe, expect, it } from 'vitest'
import { rectContains, spriteContains, spriteExtents, spriteRadius } from '../src/webgl/picking.js'

const sprite = (heading, anchor = [0.5, 0.5]) => ({ size: [20, 40], heading, anchor })

describe('spriteContains', () => {
  it('hits inside the unrotated sprite and misses outside', () => {
    const m = sprite(0)
    expect(spriteContains(100, 100, 100, 100, m)).toBe(true)
    expect(spriteContains(109, 119, 100, 100, m)).toBe(true)
    expect(spriteContains(111, 100, 100, 100, m)).toBe(false) // beyond half width (10)
    expect(spriteContains(100, 121, 100, 100, m)).toBe(false) // beyond half height (20)
  })

  it('follows the heading rotation (90 = east, sprite lies horizontally)', () => {
    const m = sprite(90)
    expect(spriteContains(118, 100, 100, 100, m)).toBe(true)
    expect(spriteContains(100, 118, 100, 100, m)).toBe(false)
  })

  it('respects a non-centered anchor', () => {
    const m = sprite(0, [0.5, 1]) // anchor at bottom center: sprite is above the point
    expect(spriteContains(100, 70, 100, 100, m)).toBe(true)
    expect(spriteContains(100, 110, 100, 100, m)).toBe(false)
  })

  it('applies the tolerance', () => {
    const m = sprite(0)
    expect(spriteContains(112, 100, 100, 100, m, 3)).toBe(true)
    expect(spriteContains(114, 100, 100, 100, m, 3)).toBe(false)
  })
})

describe('spriteExtents / spriteRadius', () => {
  it('reports the rotated extents around the anchor', () => {
    expect(spriteExtents(sprite(0))).toEqual({ top: 20, bottom: 20, left: 10, right: 10 })
    const rotated = spriteExtents(sprite(90))
    expect(rotated.bottom).toBeCloseTo(10)
    expect(rotated.right).toBeCloseTo(20)
  })

  it('radius bounds every heading', () => {
    const m = sprite(0)
    const r = spriteRadius(m)
    for (let h = 0; h < 360; h += 15) {
      const e = spriteExtents({ ...m, heading: h })
      expect(Math.max(e.top, e.bottom, e.left, e.right)).toBeLessThanOrEqual(r + 1e-9)
    }
  })
})

describe('rectContains', () => {
  it('checks bounds with tolerance', () => {
    const r = { x: 10, y: 10, w: 20, h: 10 }
    expect(rectContains(15, 15, r)).toBe(true)
    expect(rectContains(31, 15, r)).toBe(false)
    expect(rectContains(31, 15, r, 2)).toBe(true)
  })
})
