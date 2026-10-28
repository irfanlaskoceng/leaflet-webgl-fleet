import { describe, expect, it, vi } from 'vitest'
import { PlaybackClock } from '../src/playback/clock.js'
import { STATE, classifySegment, lerpAngle, seekIndex } from '../src/playback/interpolate.js'
import { COORD_SCALE, SPEED_SCALE, createSyntheticSource } from '../src/playback/syntheticSource.js'
import { HistoryStore } from '../src/playback/historyStore.js'

const T0 = Date.UTC(2026, 9, 22, 1, 0, 0) // 08:00 WIB
const MIN = 60 * 1000

describe('PlaybackClock', () => {
  it('advances by elapsed time × speed, independent of frame rate', () => {
    const run = (frameMs) => {
      const clock = new PlaybackClock({ start: 0, end: 1e9, speed: 10 })
      clock.play()
      for (let now = 0; now <= 1000; now += frameMs) clock.tick(now)
      return clock.time
    }
    // Exactly 1 s of wall time at 10× = 10 s of playback, whatever the FPS.
    for (const frameMs of [10, 20, 25, 50]) expect(run(frameMs)).toBe(10000)
  })

  it('does not jump when the speed changes mid-play', () => {
    const clock = new PlaybackClock({ start: 0, end: 1e9 })
    clock.play()
    clock.tick(0)
    clock.tick(100) // 100 ms at 1×
    clock.setSpeed(60)
    expect(clock.tick(100)).toBe(100) // same instant: no jump
    expect(clock.tick(200)).toBe(100 + 100 * 60)
  })

  it('pauses, seeks and clamps a long hidden-tab gap', () => {
    const clock = new PlaybackClock({ start: 0, end: 1e6, maxFrameMs: 250 })
    clock.play()
    clock.tick(0)
    clock.tick(10000) // tab was hidden for 10 s
    expect(clock.time).toBe(250)
    clock.pause()
    clock.tick(20000)
    expect(clock.time).toBe(250)
    clock.seek(5000)
    expect(clock.time).toBe(5000)
    clock.seek(-1)
    expect(clock.time).toBe(0)
  })

  it('keeps real-time pace at low FPS and skips time while suspended', () => {
    const clock = new PlaybackClock({ start: 0, end: 1e9, speed: 10 })
    clock.play()
    clock.tick(0)
    for (let now = 1000; now <= 5000; now += 1000) clock.tick(now) // 1 FPS
    expect(clock.time).toBe(50000) // 5 s × 10, not slowed down
    clock.suspend() // tab hidden for a minute
    clock.tick(65000)
    clock.tick(66000)
    expect(clock.time).toBe(60000)
  })

  it('stops at the end and replays from the start on play()', () => {
    const clock = new PlaybackClock({ start: 0, end: 1000, speed: 10 })
    clock.play()
    clock.tick(0)
    clock.tick(200)
    expect(clock.time).toBe(1000)
    expect(clock.playing).toBe(false)
    clock.play()
    expect(clock.time).toBe(0)
  })

  it('rejects invalid ranges and speeds', () => {
    expect(() => new PlaybackClock({ start: 5, end: 5 })).toThrow(RangeError)
    expect(() => new PlaybackClock({ start: 0, end: 1 }).setSpeed(0)).toThrow(RangeError)
  })
})

describe('interpolate helpers', () => {
  const ts = Float64Array.from([10, 20, 30, 40, 50])

  it('seekIndex finds the last point at or before t', () => {
    expect(seekIndex(ts, 5, 0, 5)).toBe(-1)
    expect(seekIndex(ts, 10, 0, 5)).toBe(0)
    expect(seekIndex(ts, 29.9, 0, 5)).toBe(1)
    expect(seekIndex(ts, 99, 0, 5)).toBe(4)
    expect(seekIndex(ts, 35, 2, 4)).toBe(2) // within a sub-range
    expect(seekIndex(ts, 25, 2, 4)).toBe(1) // before the sub-range -> lo - 1
  })

  it('seekIndex gives the same answer with any hint', () => {
    for (let t = 0; t < 60; t += 1.5) {
      const expected = seekIndex(ts, t, 0, 5)
      for (let hint = -1; hint < 5; hint++) expect(seekIndex(ts, t, 0, 5, hint)).toBe(expected)
    }
  })

  it('lerpAngle takes the shortest arc', () => {
    expect(lerpAngle(350, 10, 0.5)).toBeCloseTo(0)
    expect(lerpAngle(10, 350, 0.25)).toBeCloseTo(5)
    expect(lerpAngle(100, 270, 0.5)).toBeCloseTo(185) // 170° apart clockwise
    expect(lerpAngle(270, 100, 0.5)).toBeCloseTo(185)
    expect(lerpAngle(0, 0, 0.7)).toBe(0)
  })

  it('classifySegment flags gaps and stops', () => {
    const opts = { gapMs: 30000, stopKmh: 1 }
    expect(classifySegment(31000, 40, 40, opts)).toBe(STATE.GAP)
    expect(classifySegment(1000, 0, 0.5, opts)).toBe(STATE.STOPPED)
    expect(classifySegment(1000, 0, 20, opts)).toBe(STATE.MOVING)
  })
})

describe('syntheticSource', () => {
  const source = createSyntheticSource({ vehicleCount: 20, seed: 7, startTime: T0, latencyMs: 0 })

  it('produces sorted 1 Hz points per vehicle with gaps and stops', () => {
    const d = source.generate(T0, T0 + 60 * MIN)
    let gaps = 0
    let stops = 0
    for (let v = 0; v < 20; v++) {
      for (let i = d.offsets[v] + 1; i < d.offsets[v + 1]; i++) {
        const dt = d.ts[i] - d.ts[i - 1]
        expect(dt).toBeGreaterThan(0)
        if (dt > 1000) gaps++
        if (d.speed[i] === 0) stops++
      }
    }
    expect(gaps).toBeGreaterThan(0)
    expect(stops).toBeGreaterThan(0)
  })

  it('chunks generated separately join seamlessly (deterministic)', () => {
    const whole = source.generate(T0, T0 + 20 * MIN)
    const a = source.generate(T0, T0 + 7 * MIN)
    const b = source.generate(T0 + 7 * MIN, T0 + 20 * MIN)
    for (let v = 0; v < 20; v++) {
      const joined = [
        ...a.ts.slice(a.offsets[v], a.offsets[v + 1]),
        ...b.ts.slice(b.offsets[v], b.offsets[v + 1]),
      ]
      expect(joined).toEqual([...whole.ts.slice(whole.offsets[v], whole.offsets[v + 1])])
      const lats = [...a.lat.slice(a.offsets[v], a.offsets[v + 1]), ...b.lat.slice(b.offsets[v], b.offsets[v + 1])]
      expect(lats).toEqual([...whole.lat.slice(whole.offsets[v], whole.offsets[v + 1])])
    }
  })

  it('moves at a plausible speed', () => {
    const d = source.generate(T0, T0 + 10 * MIN)
    for (let i = d.offsets[3] + 1; i < d.offsets[4]; i++) {
      if (d.ts[i] - d.ts[i - 1] !== 1000) continue
      const dLat = (d.lat[i] - d.lat[i - 1]) / COORD_SCALE * 111320
      const dLng = (d.lng[i] - d.lng[i - 1]) / COORD_SCALE * 111320 * Math.cos(-6.2 * Math.PI / 180)
      const kmh = Math.hypot(dLat, dLng) * 3.6
      expect(kmh).toBeLessThan(60 + 30) // max path speed + noise allowance
      expect(d.speed[i] / SPEED_SCALE).toBeLessThanOrEqual(60.01)
    }
  })

  it('drives a street grid: heading follows the movement and turns 90° at corners', () => {
    const quiet = createSyntheticSource({ vehicleCount: 20, seed: 7, startTime: T0, latencyMs: 0, noiseM: 0 })
    const d = quiet.generate(T0, T0 + 30 * MIN)
    const cosLat = Math.cos(-6.2146 * Math.PI / 180)
    let rightAngleTurns = 0
    let checked = 0
    for (let v = 0; v < 20; v++) {
      let straightHeading = null
      for (let i = d.offsets[v] + 1; i < d.offsets[v + 1]; i++) {
        if (d.ts[i] - d.ts[i - 1] !== 1000 || d.speed[i] === 0 || d.speed[i - 1] === 0) continue
        const dn = (d.lat[i] - d.lat[i - 1]) / COORD_SCALE * 111320
        const de = (d.lng[i] - d.lng[i - 1]) / COORD_SCALE * 111320 * cosLat
        if (Math.hypot(dn, de) < 3) continue
        const h = d.heading[i] / 100
        // Mostly on a straight block: the heading is a grid direction and matches the step.
        if ((h % 90 < 0.01 || h % 90 > 89.99) && d.heading[i - 1] === d.heading[i]) {
          const moved = (Math.atan2(de, dn) * 180 / Math.PI + 360) % 360
          const diff = Math.abs(((moved - h + 540) % 360) - 180)
          expect(diff).toBeLessThan(1)
          checked++
          const grid = Math.round(h / 90) % 4
          if (straightHeading != null && Math.abs(grid - straightHeading) % 2 === 1) rightAngleTurns++
          straightHeading = grid
        }
      }
    }
    expect(checked).toBeGreaterThan(1000)
    expect(rightAngleTurns).toBeGreaterThan(20)
  })

  it('reports a heading that follows the measured (noisy) motion, like a real GPS', () => {
    const d = source.generate(T0, T0 + 30 * MIN)
    const cosLat = Math.cos(-6.2146 * Math.PI / 180)
    const diffs = []
    let offGrid = 0
    for (let v = 0; v < 20; v++) {
      for (let i = d.offsets[v] + 1; i < d.offsets[v + 1] - 1; i++) {
        if (d.ts[i + 1] - d.ts[i - 1] !== 2000 || !d.speed[i - 1] || !d.speed[i] || !d.speed[i + 1]) continue
        const h = d.heading[i] / 100
        if (Math.abs(d.heading[i + 1] - d.heading[i - 1]) > 1000) continue // cornering
        // Direction of motion around point i (central difference).
        const dn = (d.lat[i + 1] - d.lat[i - 1]) / COORD_SCALE * 111320
        const de = (d.lng[i + 1] - d.lng[i - 1]) / COORD_SCALE * 111320 * cosLat
        if (Math.hypot(dn, de) < 10) continue
        const moved = (Math.atan2(de, dn) * 180 / Math.PI + 360) % 360
        diffs.push(Math.abs(((moved - h + 540) % 360) - 180))
        if (h % 90 > 0.05 && h % 90 < 89.95) offGrid++
      }
    }
    diffs.sort((a, b) => a - b)
    expect(diffs.length).toBeGreaterThan(5000)
    expect(diffs[Math.floor(diffs.length * 0.9)]).toBeLessThan(6) // heading agrees with the track
    expect(offGrid / diffs.length).toBeGreaterThan(0.9) // and varies a little, not stuck at 0/90/180/270
  })

  it('keeps driving continuously for hours (no jumps where the road is extended)', () => {
    const quiet = createSyntheticSource({ vehicleCount: 30, seed: 3, startTime: T0, latencyMs: 0, noiseM: 0 })
    const d = quiet.generate(T0 + 3 * 60 * MIN, T0 + 4 * 60 * MIN)
    const cosLat = Math.cos(-6.2146 * Math.PI / 180)
    for (let v = 0; v < 30; v++) {
      for (let i = d.offsets[v] + 1; i < d.offsets[v + 1]; i++) {
        if (d.ts[i] - d.ts[i - 1] !== 1000) continue
        const dn = (d.lat[i] - d.lat[i - 1]) / COORD_SCALE * 111320
        const de = (d.lng[i] - d.lng[i - 1]) / COORD_SCALE * 111320 * cosLat
        expect(Math.hypot(dn, de)).toBeLessThan(60 / 3.6 + 0.1) // never faster than 60 km/h
      }
    }
  })

  it('aborts a pending fetch', async () => {
    const slow = createSyntheticSource({ vehicleCount: 1, startTime: T0, latencyMs: 50 })
    const controller = new AbortController()
    const promise = slow.fetchChunk(T0, T0 + MIN, controller.signal)
    controller.abort()
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
  })
})

// Hand-made source for exact HistoryStore assertions.
function tableSource(rows, vehicleCount = 1) {
  // rows: [{ v, t, lat, lng, heading, speed }]
  return {
    vehicleCount,
    calls: [],
    fetchChunk(start, end) {
      this.calls.push(start)
      const sel = rows.filter((r) => r.t >= start && r.t < end).sort((a, b) => a.v - b.v || a.t - b.t)
      const offsets = new Uint32Array(vehicleCount + 1)
      for (const r of sel) offsets[r.v + 1]++
      for (let v = 0; v < vehicleCount; v++) offsets[v + 1] += offsets[v]
      const columns = (list) => ({
        ts: Float64Array.from(list, (r) => (r ? r.t : NaN)),
        lat: Int32Array.from(list, (r) => (r ? Math.round(r.lat * COORD_SCALE) : 0)),
        lng: Int32Array.from(list, (r) => (r ? Math.round(r.lng * COORD_SCALE) : 0)),
        heading: Uint16Array.from(list, (r) => (r ? Math.round(r.heading * 100) : 0)),
        speed: Uint16Array.from(list, (r) => (r ? Math.round(r.speed * 100) : 0)),
      })
      // Last point before `start` and first point at or after `end` per vehicle,
      // like a history API should return.
      const prev = Array.from({ length: vehicleCount }, (_, v) =>
        rows.filter((r) => r.v === v && r.t < start).sort((a, b) => b.t - a.t)[0] ?? null)
      const next = Array.from({ length: vehicleCount }, (_, v) =>
        rows.filter((r) => r.v === v && r.t >= end).sort((a, b) => a.t - b.t)[0] ?? null)
      return Promise.resolve({ start, end, vehicleCount, offsets, ...columns(sel), prev: columns(prev), next: columns(next) })
    },
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('HistoryStore', () => {
  it('interpolates within a chunk and across a chunk boundary', async () => {
    const rows = [
      { v: 0, t: 0, lat: 0, lng: 0, heading: 350, speed: 40 },
      { v: 0, t: 1000, lat: 0.001, lng: 0.002, heading: 10, speed: 40 },
      { v: 0, t: 9500, lat: 0.01, lng: 0, heading: 90, speed: 40 },
      { v: 0, t: 10500, lat: 0.02, lng: 0, heading: 90, speed: 40 }, // next chunk
    ]
    const store = new HistoryStore({ source: tableSource(rows), start: 0, end: 20000, chunkMs: 10000, gapMs: 30000 })
    store.require(0, { aheadMs: 10000 })
    await flush()
    const out = {}
    expect(store.sample(0, 500, out)).toBe(STATE.MOVING)
    expect(out.lat).toBeCloseTo(0.0005, 9)
    expect(out.lng).toBeCloseTo(0.001, 9)
    expect(out.heading).toBeCloseTo(0) // 350 -> 10 through 0
    // 10000 lies between t=9500 (chunk 0) and t=10500 (chunk 1).
    expect(store.sample(0, 10000, out)).toBe(STATE.MOVING)
    expect(out.lat).toBeCloseTo(0.015, 9)
  })

  it('reports LOADING, HIDDEN, GAP, ENDED and holds still while STOPPED', async () => {
    const rows = [
      { v: 0, t: 2000, lat: 1, lng: 1, heading: 0, speed: 30 },
      { v: 0, t: 3000, lat: 1.0001, lng: 1, heading: 0, speed: 0 },
      { v: 0, t: 4000, lat: 1.00011, lng: 1.00001, heading: 0, speed: 0 }, // GPS noise while stopped
      { v: 0, t: 5000, lat: 1.00009, lng: 0.99999, heading: 0, speed: 0 },
      { v: 0, t: 60000, lat: 1.01, lng: 1, heading: 0, speed: 30 }, // after a long gap
    ]
    const store = new HistoryStore({ source: tableSource(rows), start: 0, end: 100000, chunkMs: 100000, gapMs: 30000 })
    const out = {}
    expect(store.sample(0, 2500, out)).toBe(STATE.LOADING)
    store.require(0)
    await flush()
    expect(store.sample(0, 1000, out)).toBe(STATE.HIDDEN)
    expect(store.sample(0, 3200, out)).toBe(STATE.STOPPED)
    const held = { lat: out.lat, lng: out.lng }
    expect(store.sample(0, 4600, out)).toBe(STATE.STOPPED)
    expect(out).toMatchObject(held) // anchored: no jitter
    expect(store.sample(0, 30000, out)).toBe(STATE.GAP)
    expect(out.lat).toBeCloseTo(1.00009, 6) // last known point, not a straight-line guess
    expect(store.sample(0, 90000, out)).toBe(STATE.ENDED)
    expect(out.lat).toBeCloseTo(1.01, 6)
  })

  it('loads nearest chunks first, aborts out-of-window requests and respects concurrency', () => {
    const source = { vehicleCount: 1, started: [], aborted: [],
      fetchChunk(start, end, signal) {
        this.started.push(start)
        signal.addEventListener('abort', () => this.aborted.push(start))
        return new Promise(() => {}) // never resolves
      } }
    const store = new HistoryStore({ source, start: 0, end: 100, chunkMs: 10, maxConcurrent: 2 })
    store.require(55, { aheadMs: 30 })
    expect(source.started).toEqual([50, 60]) // current chunk, then ahead
    store.require(5, { aheadMs: 10 }) // seek far back
    expect(source.aborted.sort()).toEqual([50, 60])
    expect(source.started.slice(2)).toEqual([0, 10])
  })

  it('evicts least recently used chunks outside the window over budget', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ v: 0, t: i * 10, lat: 0, lng: 0, heading: 0, speed: 10 }))
    const store = new HistoryStore({ source: tableSource(rows), start: 0, end: 1000, chunkMs: 100, maxConcurrent: 10, budgetBytes: 1 })
    for (const t of [0, 300, 600]) {
      store.require(t, { aheadMs: 0 })
      await flush()
    }
    store.require(600, { aheadMs: 0 })
    // Only the protected window around t=600 (chunk 6) may stay.
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((k) => store.isLoaded(k))).toEqual([6])
    expect(store.stats.evictions).toBeGreaterThan(0)
  })

  it('retries a failed chunk only after a delay', async () => {
    let attempts = 0
    const source = { vehicleCount: 1, fetchChunk: () => { attempts++; return Promise.reject(new Error('500')) } }
    const store = new HistoryStore({ source, start: 0, end: 10, chunkMs: 10 })
    store.require(0)
    await flush()
    store.require(0)
    expect(attempts).toBe(1)
    expect(store.stats.failures).toBe(1)
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 5000)
    store.require(0)
    expect(attempts).toBe(2)
    vi.restoreAllMocks()
  })
})

describe('gaps spanning several chunks', () => {
  it('shows the last known point (GAP), not HIDDEN, when earlier chunks have no points', async () => {
    const rows = [
      { v: 0, t: 500, lat: 2, lng: 2, heading: 0, speed: 30 },
      // no points for chunks 1-3 (signal lost)
      { v: 0, t: 45000, lat: 2.01, lng: 2, heading: 0, speed: 30 },
    ]
    const store = new HistoryStore({ source: tableSource(rows), start: 0, end: 60000, chunkMs: 10000, gapMs: 30000 })
    store.require(35000, { aheadMs: 0 }) // only chunk 3 is loaded
    await flush()
    const out = {}
    expect(store.sample(0, 35000, out)).toBe(STATE.GAP) // 34.5 s since the last point > 30 s
    expect(out.lat).toBeCloseTo(2, 6)
  })

  it('by default (no gapMs) moves smoothly to the next point, with only the current chunk loaded', async () => {
    const rows = [
      { v: 0, t: 500, lat: 2, lng: 2, heading: 0, speed: 30 },
      // no points for chunks 1-3 (signal lost)
      { v: 0, t: 45000, lat: 2.01, lng: 2, heading: 0, speed: 30 },
    ]
    const source = tableSource(rows)
    const store = new HistoryStore({ source, start: 0, end: 60000, chunkMs: 10000 })
    const out = {}
    // At every time in the gap, only that time's chunk is loaded: its prev/next
    // carry both ends of the gap, so the vehicle never freezes and never jumps.
    let lastLat = 2
    for (const t of [1000, 9999, 10000, 15000, 22750, 30000, 39999, 40000, 44000]) {
      store.require(t, { aheadMs: 0 })
      await flush()
      expect(store.sample(0, t, out)).toBe(STATE.MOVING)
      expect(out.lat).toBeCloseTo(2 + 0.01 * (t - 500) / 44500, 9) // straight line, linear in time
      expect(out.lat).toBeGreaterThanOrEqual(lastLat)
      lastLat = out.lat
    }
    expect(source.calls).toEqual([0, 10000, 20000, 30000, 40000]) // never had to look ahead
  })

  it('ends at the last point when no later point exists, even with chunks still ahead', async () => {
    const rows = [{ v: 0, t: 500, lat: 2, lng: 2, heading: 0, speed: 30 }]
    const store = new HistoryStore({ source: tableSource(rows), start: 0, end: 60000, chunkMs: 10000 })
    store.require(15000, { aheadMs: 0 })
    await flush()
    const out = {}
    expect(store.sample(0, 15000, out)).toBe(STATE.ENDED)
    expect(out.lat).toBeCloseTo(2, 6)
  })

  it('rejects chunks without prev/next instead of freezing vehicles', async () => {
    const source = { vehicleCount: 1, fetchChunk: () => Promise.resolve({ start: 0, end: 10, vehicleCount: 1, offsets: new Uint32Array(2) }) }
    const store = new HistoryStore({ source, start: 0, end: 10, chunkMs: 10 })
    store.require(0)
    await flush()
    expect(store.isLoaded(0)).toBe(false)
    expect(store.stats.lastError.message).toMatch(/prev\/next/)
  })

  it('synthetic chunks carry the last point before their start and the first one after their end', () => {
    const source = createSyntheticSource({ vehicleCount: 30, seed: 3, startTime: T0, latencyMs: 0 })
    const a = source.generate(T0, T0 + 10 * MIN)
    const b = source.generate(T0 + 10 * MIN, T0 + 20 * MIN)
    let checked = 0
    for (let v = 0; v < 30; v++) {
      const lastOfA = a.offsets[v + 1] - 1
      const firstOfB = b.offsets[v]
      if (lastOfA < a.offsets[v] || firstOfB >= b.offsets[v + 1]) continue
      expect(b.prev.ts[v]).toBe(a.ts[lastOfA])
      expect(b.prev.lat[v]).toBe(a.lat[lastOfA])
      expect(a.next.ts[v]).toBe(b.ts[firstOfB])
      expect(a.next.lng[v]).toBe(b.lng[firstOfB])
      checked++
    }
    expect(checked).toBeGreaterThan(20)
    expect(Number.isNaN(a.prev.ts[0])).toBe(true) // nothing before the very first point
  })

  it('synthetic next skips over a signal gap after the chunk end', () => {
    const source = createSyntheticSource({ vehicleCount: 30, seed: 3, startTime: T0, latencyMs: 0 })
    let found = 0
    for (let m = 1; m < 120 && found < 3; m++) {
      const end = T0 + m * MIN
      const c = source.generate(end - MIN, end)
      for (let v = 0; v < 30; v++) {
        if (c.next.ts[v] - end <= 2000) continue // the usual case: the very next second
        // A gap starts at the chunk end: next is the first point after it.
        const after = source.generate(end, c.next.ts[v] + 1, [v])
        expect(after.offsets[1]).toBe(1)
        expect(after.ts[0]).toBe(c.next.ts[v])
        found++
      }
    }
    expect(found).toBeGreaterThan(0)
  })
})

describe('memory budget vs look-ahead', () => {
  it('limits the protected window to half the budget even with a huge look-ahead', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ v: 0, t: i * 10, lat: 0, lng: 0, heading: 0, speed: 10 }))
    const source = tableSource(rows)
    const probe = new HistoryStore({ source, start: 0, end: 10000, chunkMs: 100 })
    probe.require(0, { aheadMs: 0 })
    await flush()
    const chunkBytes = probe.bytes
    const store = new HistoryStore({ source, start: 0, end: 10000, chunkMs: 100, maxConcurrent: 100, budgetBytes: chunkBytes * 10 })
    let peak = 0
    for (let round = 0; round < 5; round++) {
      const wanted = store.require(0, { aheadMs: 10000 }) // asks for all 100 chunks
      expect(wanted.size).toBeLessThanOrEqual(5) // never more than half of a 10-chunk budget
      await flush()
      peak = Math.max(peak, store.bytes)
    }
    expect(peak).toBeLessThanOrEqual(store.budgetBytes)
    expect(store.loadedChunks).toBe(5)
  })
})
