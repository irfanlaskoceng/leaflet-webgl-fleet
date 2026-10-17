import { describe, expect, it } from 'vitest'
import { mercatorWorld } from '../src/webgl/projection.js'

describe('mercatorWorld', () => {
  it('maps known points to world coordinates at scale 1', () => {
    expect(mercatorWorld(0, 0, {})).toEqual({ wx: 0.5, wy: 0.5 })
    expect(mercatorWorld(0, 180, {}).wx).toBe(1)
    expect(mercatorWorld(0, -180, {}).wx).toBe(0)
    expect(mercatorWorld(85.0511287798, 0, {}).wy).toBeCloseTo(0, 9)
    expect(mercatorWorld(-85.0511287798, 0, {}).wy).toBeCloseTo(1, 9)
  })

  it('clamps latitudes beyond the Mercator limit', () => {
    expect(mercatorWorld(90, 0, {}).wy).toBeCloseTo(0, 9)
  })

  it('matches the spherical Mercator formula (Jakarta)', () => {
    const lat = -6.2146
    const expected = 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI / 180) / 2)) / (2 * Math.PI)
    expect(mercatorWorld(lat, 106.8451, {}).wy).toBeCloseTo(expected, 12)
  })
})
