import { describe, expect, it } from 'vitest'
import { simplifySED } from '../src/playback/routeSimplify.js'
import { ROUTE_STRIDE, buildRoutes, buildVehicleRoute, countPointsUpTo, tileSegments } from '../src/playback/routeBuilder.js'
import { createSyntheticSource } from '../src/playback/syntheticSource.js'
import { mercatorWorld } from '../src/webgl/projection.js'

const T0 = Date.UTC(2026, 9, 22, 1, 0, 0)
const MIN = 60 * 1000
const kept = (mask, n) => Array.from(mask.subarray(0, n)).flatMap((k, i) => (k ? [i] : []))

describe('simplifySED', () => {
  it('collapses a straight line at constant speed to its endpoints', () => {
    const n = 50
    const xs = Float64Array.from({ length: n }, (_, i) => i * 10)
    const ys = new Float64Array(n)
    const ts = Float64Array.from({ length: n }, (_, i) => i)
    expect(kept(simplifySED(xs, ys, ts, n, 1), n)).toEqual([0, n - 1])
  })

  it('keeps a corner', () => {
    const xs = Float64Array.from([0, 10, 20, 20, 20])
    const ys = Float64Array.from([0, 0, 0, 10, 20])
    const ts = Float64Array.from([0, 1, 2, 3, 4])
    expect(kept(simplifySED(xs, ys, ts, 5, 1), 5)).toEqual([0, 2, 4])
  })

  it('keeps a stop on a straight line (plain Douglas–Peucker would drop it)', () => {
    // Drive 0 -> 100 m, stand still 20 s, drive on to 200 m: geometrically a line.
    const xs = []; const ts = []
    for (let t = 0; t <= 10; t++) { xs.push(t * 10); ts.push(t) }
    for (let t = 11; t <= 30; t++) { xs.push(100); ts.push(t) }
    for (let t = 31; t <= 40; t++) { xs.push(100 + (t - 30) * 10); ts.push(t) }
    const n = xs.length
    const mask = simplifySED(Float64Array.from(xs), new Float64Array(n), Float64Array.from(ts), n, 2)
    const times = kept(mask, n).map((i) => ts[i])
    expect(times).toContain(10) // arrival at the stop
    expect(times).toContain(30) // departure
  })

  it('never drops a point further than the tolerance from its time-synchronized position', () => {
    const n = 400
    const xs = new Float64Array(n); const ys = new Float64Array(n); const ts = new Float64Array(n)
    for (let i = 0; i < n; i++) { ts[i] = i; xs[i] = Math.cos(i / 30) * 500; ys[i] = Math.sin(i / 17) * 300 }
    const tol = 5
    const idx = kept(simplifySED(xs, ys, ts, n, tol), n)
    for (let s = 0; s + 1 < idx.length; s++) {
      const a = idx[s]; const b = idx[s + 1]
      for (let i = a + 1; i < b; i++) {
        const f = (ts[i] - ts[a]) / (ts[b] - ts[a])
        const d = Math.hypot(xs[a] + (xs[b] - xs[a]) * f - xs[i], ys[a] + (ys[b] - ys[a]) * f - ys[i])
        expect(d).toBeLessThanOrEqual(tol + 1e-9)
      }
    }
    expect(idx.length).toBeLessThan(n / 2) // and it actually simplifies
  })
})

describe('buildRoutes', () => {
  const source = createSyntheticSource({ vehicleCount: 25, seed: 11, startTime: T0, latencyMs: 0 })
  const origin = { lat: -6.2146, lng: 106.8451 }
  const routes = buildRoutes(source, { start: T0, end: T0 + 60 * MIN, origin })
  const level0 = routes.levels[0]
  const seg = (i) => Array.from(routes.segments.subarray(i * ROUTE_STRIDE, (i + 1) * ROUTE_STRIDE))
  // Level-0 segments of one vehicle, in time order.
  const vehicleSegments = (v) => {
    const list = []
    for (let i = 0; i < level0.count; i++) if (seg(i)[8] === v) list.push(seg(i))
    return list.sort((a, b) => a[4] - b[4])
  }

  it('gives every vehicle a chronological route within the range', () => {
    for (let v = 0; v < 25; v++) {
      const list = vehicleSegments(v)
      expect(list.length).toBeGreaterThan(10)
      for (let i = 0; i < list.length; i++) {
        const [, , , , t0, t1] = list[i]
        expect(t1).toBeGreaterThan(t0)
        expect(t0).toBeGreaterThanOrEqual(0)
        expect(t1).toBeLessThanOrEqual(3600)
        if (i > 0) expect(t0).toBeGreaterThanOrEqual(list[i - 1][5])
      }
    }
  })

  it('breaks routes at signal gaps and keeps distances cumulative', () => {
    let breaks = 0
    for (let v = 0; v < 25; v++) {
      const list = vehicleSegments(v)
      for (let i = 1; i < list.length; i++) {
        const prev = list[i - 1]; const cur = list[i]
        if (!(prev[2] === cur[0] && prev[3] === cur[1])) breaks++
        expect(cur[6]).toBeCloseTo(prev[7], 12) // distance continues across a break too
        expect(cur[7]).toBeGreaterThan(cur[6])
      }
    }
    expect(breaks).toBeGreaterThan(0) // the synthetic fleet has gaps within an hour
  })

  it('stores small origin-relative world coordinates (float32 precision)', () => {
    let max = 0
    for (let i = 0; i < level0.count; i++) max = Math.max(max, ...seg(i).slice(0, 4).map(Math.abs))
    expect(max).toBeLessThan(0.001) // ~±40 km around the origin in world units
  })

  it('respects the segment budget by simplifying more', () => {
    const tight = buildRoutes(source, { start: T0, end: T0 + 60 * MIN, origin, maxSegments: 25 * 40 })
    expect(tight.stats.segments).toBeLessThanOrEqual(25 * 40)
    expect(tight.stats.maxToleranceM).toBeGreaterThan(tight.stats.toleranceM)
    expect(routes.stats.segments).toBeGreaterThan(tight.stats.segments)
  })

  it('samples sparser when the fleet would exceed the sample budget', () => {
    const sparse = buildRoutes(source, { start: T0, end: T0 + 60 * MIN, origin, maxSamples: 25 * 600 })
    expect(sparse.stats.stride).toBeGreaterThanOrEqual(6) // 3600 points/vehicle -> <= 600 samples
    expect(sparse.stats.samples).toBeLessThanOrEqual(25 * 600 + 25 * 20)
  })
})

describe('route levels of detail and spatial tiles', () => {
  const source = createSyntheticSource({ vehicleCount: 40, seed: 5, startTime: T0, latencyMs: 0 })
  const origin = { lat: -6.2146, lng: 106.8451 }
  const routes = buildRoutes(source, { start: T0, end: T0 + 60 * MIN, origin })

  it('builds coarser levels with fewer segments, all in one buffer', () => {
    const counts = routes.levels.map((l) => l.count)
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeLessThan(counts[i - 1])
    expect(routes.levels.map((l) => l.toleranceM)).toEqual([6, 24, 96, 384])
    let base = 0
    for (const level of routes.levels) {
      expect(level.base).toBe(base)
      base += level.count
    }
    expect(routes.segments.length).toBe(base * ROUTE_STRIDE)
  })

  it('tiles cover each level exactly, and tile bounds contain their segments', () => {
    for (const level of routes.levels) {
      const { start, count, bounds } = level.tiles
      let expected = 0
      for (let t = 0; t < start.length; t++) {
        expect(start[t]).toBe(expected) // contiguous, no overlap, no hole
        expected += count[t]
        for (let i = start[t]; i < start[t] + count[t]; i++) {
          const k = (level.base + i) * ROUTE_STRIDE
          for (const [x, y] of [[routes.segments[k], routes.segments[k + 1]], [routes.segments[k + 2], routes.segments[k + 3]]]) {
            expect(x).toBeGreaterThanOrEqual(bounds[t * 4])
            expect(y).toBeGreaterThanOrEqual(bounds[t * 4 + 1])
            expect(x).toBeLessThanOrEqual(bounds[t * 4 + 2])
            expect(y).toBeLessThanOrEqual(bounds[t * 4 + 3])
          }
        }
      }
      expect(expected).toBe(level.count)
    }
  })

  it('makes tiles spatially compact (unlike per-vehicle order)', () => {
    const level = routes.levels[0]
    const cell = 400 / (40075016.686 * Math.cos(origin.lat * Math.PI / 180)) // 400 m in world units
    let maxSpan = 0
    for (let t = 0; t < level.tiles.start.length; t++) {
      const b = level.tiles.bounds.subarray(t * 4, t * 4 + 4)
      maxSpan = Math.max(maxSpan, b[2] - b[0], b[3] - b[1])
    }
    let maxSegment = 0
    for (let i = level.base; i < level.base + level.count; i++) {
      const k = i * ROUTE_STRIDE
      const s = routes.segments
      maxSegment = Math.max(maxSegment, Math.abs(s[k + 2] - s[k]), Math.abs(s[k + 3] - s[k + 1]))
    }
    // A tile only spills beyond its 400 m cell by the segments that leave it.
    expect(maxSpan).toBeLessThanOrEqual(cell + 2 * maxSegment + 1e-9)
    expect(maxSpan).toBeLessThan(cell * 10)
  })

  it('tileSegments keeps every segment exactly once', () => {
    const data = new Float32Array(4 * ROUTE_STRIDE)
    const pts = [[0, 0, 1, 1], [10, 10, 11, 11], [0.5, 0.5, 0.6, 0.6], [10.2, 10, 10.4, 10]]
    pts.forEach((p, i) => { data.set(p, i * ROUTE_STRIDE); data[i * ROUTE_STRIDE + 8] = i })
    const { data: sorted, tiles } = tileSegments(data, 4, 5)
    expect(Array.from(tiles.count)).toEqual([2, 2])
    const ids = Array.from({ length: 4 }, (_, i) => sorted[i * ROUTE_STRIDE + 8])
    expect(ids).toEqual([0, 2, 1, 3]) // grouped by tile, stable inside a tile
  })
})

describe('countPointsUpTo', () => {
  it('counts points at or before a time', () => {
    const times = new Float64Array([1000, 2000, 3000, 6000])
    expect(countPointsUpTo(times, 0)).toBe(0)
    expect(countPointsUpTo(times, 1000)).toBe(1)
    expect(countPointsUpTo(times, 2500)).toBe(2)
    expect(countPointsUpTo(times, 6000)).toBe(4)
    expect(countPointsUpTo(times, 9e9)).toBe(4)
  })
})

describe('buildVehicleRoute (full resolution, one vehicle)', () => {
  const source = createSyntheticSource({ vehicleCount: 10, seed: 9, startTime: T0, latencyMs: 0 })
  const origin = { lat: -6.2146, lng: 106.8451 }
  const start = T0
  const end = T0 + 60 * MIN
  const v = 4
  const route = buildVehicleRoute(source, v, { start, end, origin, gapMs: 30000 })
  const chunk = source.generate(start, end) // the same points the playback uses
  const a = chunk.offsets[v]
  const b = chunk.offsets[v + 1]
  const segs = Array.from({ length: route.stats.segments }, (_, i) => Array.from(route.segments.subarray(i * ROUTE_STRIDE, (i + 1) * ROUTE_STRIDE)))
    .sort((x, y) => x[4] - y[4])

  it('lists every point time, so the points passed at any playback time can be counted', () => {
    expect(Array.from(route.pointTimes)).toEqual(Array.from(chunk.ts.subarray(a, b)))
    const mid = chunk.ts[a + 100]
    expect(countPointsUpTo(route.pointTimes, mid)).toBe(101)
  })

  it('keeps every recorded point: no sampling, no simplification', () => {
    expect(route.stats.points).toBe(b - a)
    // Without gaps, n points give n - 1 segments; each gap removes one.
    expect(route.stats.segments).toBe(route.stats.points - 1 - route.stats.gaps)
    expect(segs.every((s) => s[8] === v)).toBe(true)
  })

  it('segment endpoints are exactly the recorded points (time and position)', () => {
    const o = mercatorWorld(origin.lat, origin.lng, {})
    const points = Array.from({ length: b - a }, (_, j) => {
      const w = mercatorWorld(chunk.lat[a + j] / 1e7, chunk.lng[a + j] / 1e7, {})
      return { t: (chunk.ts[a + j] - start) / 1000, x: w.wx - o.wx, y: w.wy - o.wy }
    })
    let j = 0
    for (const s of segs) {
      while (j < points.length && points[j].t < s[4] - 1e-3) j++
      const f = points[j]
      expect(Math.abs(f.t - s[4])).toBeLessThan(1e-3) // float32 seconds
      expect(s[0]).toBe(Math.fround(f.x)) // the point itself, not an approximation
      expect(s[1]).toBe(Math.fround(f.y))
      const next = points[j + 1]
      expect(Math.abs(next.t - s[5])).toBeLessThan(1e-3) // ends at the very next point
      expect(s[2]).toBe(Math.fround(next.x))
    }
  })

  it('breaks the line at signal gaps instead of drawing across them', () => {
    let breaks = 0
    for (let i = 1; i < segs.length; i++) if (segs[i][4] - segs[i - 1][5] > 0.5) breaks++
    expect(breaks).toBe(route.stats.gaps)
    expect(route.stats.gaps).toBeGreaterThan(0)
  })

  it('has a single level, tiled like the fleet routes', () => {
    expect(route.levels).toHaveLength(1)
    expect(route.levels[0].toleranceM).toBe(0)
    const total = Array.from(route.levels[0].tiles.count).reduce((s, c) => s + c, 0)
    expect(total).toBe(route.stats.segments)
  })
})
