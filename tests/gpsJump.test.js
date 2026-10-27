import { describe, expect, it } from 'vitest'
import { createGpsJumpSimulator, distanceMeters, offsetMeters } from '../src/sim/gpsJump.js'

const JKT = { lat: -6.2146, lng: 106.8451 }

describe('offsetMeters / distanceMeters', () => {
  it('round-trips an offset at Jakarta latitude', () => {
    const p = offsetMeters(JKT.lat, JKT.lng, 300, 400)
    expect(distanceMeters(JKT, p)).toBeCloseTo(500, 0)
  })
})

describe('createGpsJumpSimulator', () => {
  it('only adds bounded noise when no jump happens', () => {
    const sim = createGpsJumpSimulator({ jumpRate: 0, noiseM: 3 })
    for (let i = 0; i < 200; i++) {
      const point = sim.report('a', JKT.lat, JKT.lng)
      expect(point.event).toBeNull()
      expect(distanceMeters(JKT, point)).toBeLessThanOrEqual(3 * Math.SQRT2 + 1e-6)
    }
  })

  it('a spike affects exactly one point and then reports its end', () => {
    const sim = createGpsJumpSimulator({ jumpRate: 0, noiseM: 0 })
    sim.forceJump('a', 'spike', 250)
    const first = sim.report('a', JKT.lat, JKT.lng)
    expect(first.event).toMatchObject({ kind: 'start', type: 'spike' })
    expect(distanceMeters(JKT, first)).toBeCloseTo(250, 0)
    const second = sim.report('a', JKT.lat, JKT.lng)
    expect(second.event).toMatchObject({ kind: 'end', type: 'spike' })
    expect(distanceMeters(JKT, second)).toBeCloseTo(0, 6)
    expect(sim.report('a', JKT.lat, JKT.lng).event).toBeNull()
  })

  it('a hold keeps the same offset for its whole duration', () => {
    const sim = createGpsJumpSimulator({ jumpRate: 0, noiseM: 0, holdMinTicks: 4, holdMaxTicks: 4 })
    sim.forceJump('a', 'hold', 400)
    const points = Array.from({ length: 5 }, () => sim.report('a', JKT.lat, JKT.lng))
    expect(points[0].event?.kind).toBe('start')
    for (const f of points.slice(0, 4)) {
      expect(distanceMeters(JKT, f)).toBeCloseTo(400, 0)
      expect(f.lat).toBeCloseTo(points[0].lat, 12)
    }
    expect(points[4].event?.kind).toBe('end')
    expect(distanceMeters(JKT, points[4])).toBeCloseTo(0, 6)
  })

  it('jumps start at roughly the configured rate and are counted', () => {
    const sim = createGpsJumpSimulator({ seed: 7, jumpRate: 0.01, noiseM: 0 })
    let starts = 0
    for (let i = 0; i < 20000; i++) if (sim.report(`v${i % 50}`, JKT.lat, JKT.lng).event?.kind === 'start') starts++
    expect(starts).toBe(sim.stats.spikes + sim.stats.holds)
    expect(starts).toBeGreaterThan(80)
    expect(starts).toBeLessThan(250)
  })

  it('is deterministic for a given seed', () => {
    const run = () => {
      const sim = createGpsJumpSimulator({ seed: 3, jumpRate: 0.05 })
      return Array.from({ length: 100 }, (_, i) => sim.report('a', JKT.lat + i * 1e-5, JKT.lng).lat)
    }
    expect(run()).toEqual(run())
  })
})
