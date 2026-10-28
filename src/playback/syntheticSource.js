// Deterministic synthetic GPS history, standing in for a backend history API.
//
// Every vehicle's position is a closed-form function of time, so any time chunk
// can be generated independently (in any order) and chunks join seamlessly.
// Each vehicle loops along its own route on a shared street grid (straight
// blocks, 90° turns at intersections with a small turning radius, occasional
// U-turns) at its own speed, stops at a regular schedule, has periodic signal
// gaps (no points), and small GPS noise.
//
// Output is columnar (the format a binary history endpoint should return):
//   { start, end, vehicleCount, offsets: Uint32Array(n + 1),
//     ts: Float64Array, lat: Int32Array (deg * 1e7), lng: Int32Array,
//     heading: Uint16Array (deg * 100), speed: Uint16Array (km/h * 100),
//     prev: { ts, lat, lng, heading, speed }, next: { … } }
// Points of vehicle v are at indices offsets[v] .. offsets[v + 1] - 1, sorted by time.
// `prev` holds, per vehicle, the last point before `start` and `next` the first point
// at or after `end` (ts = NaN if none), so a chunk can be interpolated on its own
// even when a signal gap spans earlier or later chunks.

const METERS_PER_DEG = 111320
export const COORD_SCALE = 1e7
export const HEADING_SCALE = 100
export const SPEED_SCALE = 100

// Small integer hash -> [0, 1).
function hash01(a, b = 0, c = 0) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be59b, 0xc2b2ae35) ^ Math.imul(c + 0x27d4eb2f, 0x165667b1)
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d)
  h ^= h >>> 12
  h = Math.imul(h, 0x297a2d39)
  h ^= h >>> 15
  return (h >>> 0) / 4294967296
}

function vehicleParams(seed, v, center) {
  const r = (k) => hash01(seed, v, k)
  const spread = 0.12 // degrees around the center
  return {
    baseLat: center[0] + (r(1) - 0.5) * spread,
    baseLng: center[1] + (r(2) - 0.5) * spread * 1.2,
    speedMps: (15 + r(5) * 45) / 3.6, // 15-60 km/h
    startDir: Math.floor(r(6) * 4), // first street direction: N, E, S, W
    stopPeriodS: 360 + r(9) * 540, // a stop every 6-15 min
    stopDurationS: 30 + r(10) * 150, // lasting 30-180 s
    stopPhaseS: r(11) * 300,
    gapPeriodS: 1200 + r(12) * 1200, // a signal gap every 20-40 min
    gapDurationS: 60 + r(13) * 180, // lasting 1-4 min
    gapPhaseS: r(14) * 1200,
    sampleOffsetMs: Math.floor(r(15) * 1000), // points are not aligned across vehicles
  }
}

// Seconds spent moving in [t0, t0 + elapsedS), given periodic stops.
function movingSeconds(p, elapsedS) {
  const shifted = elapsedS + p.stopPhaseS
  const periods = Math.floor(shifted / p.stopPeriodS)
  const within = shifted - periods * p.stopPeriodS
  const movingPerPeriod = p.stopPeriodS - p.stopDurationS
  const movingWithin = Math.min(within, movingPerPeriod)
  const atPhase = Math.min(p.stopPhaseS, movingPerPeriod) // moving time "before" t0 to subtract
  return periods * movingPerPeriod + movingWithin - atPhase
}

function isStopped(p, elapsedS) {
  const within = (elapsedS + p.stopPhaseS) % p.stopPeriodS
  return within >= p.stopPeriodS - p.stopDurationS
}

function inGap(p, elapsedS) {
  const within = (elapsedS + p.gapPhaseS) % p.gapPeriodS
  return within >= p.gapPeriodS - p.gapDurationS
}

const DRIFT_PERIOD_S = 20 // GPS error drifts to a new random offset every ~20 s
const JITTER_SHARE = 0.15 // per-point jitter, as a share of the noise amplitude
const COURSE_NOISE_DEG = 0.8 // per-point noise of the reported heading

// Smooth GPS drift of vehicle v at time `s` (seconds): random offsets at knots
// every DRIFT_PERIOD_S, joined by cosine easing (continuous, with velocity).
// Returns { n, e } in m and their rates { vn, ve } in m/s.
function smoothNoise(seed, v, s, amplitude) {
  const i = Math.floor(s / DRIFT_PERIOD_S)
  const u = s / DRIFT_PERIOD_S - i
  const knot = (j, axis) => (hash01(seed, v + 104729, j * 2 + axis) - 0.5) * 2 * amplitude
  const f = (1 - Math.cos(Math.PI * u)) / 2
  const df = (Math.PI / 2) * Math.sin(Math.PI * u) / DRIFT_PERIOD_S
  const n0 = knot(i, 0)
  const n1 = knot(i + 1, 0)
  const e0 = knot(i, 1)
  const e1 = knot(i + 1, 1)
  return { n: n0 + (n1 - n0) * f, e: e0 + (e1 - e0) * f, vn: (n1 - n0) * df, ve: (e1 - e0) * df }
}

const BLOCK_M = 120 // street grid spacing
const TURN_RADIUS_M = 9 // turning radius at intersections
const EPOCH_LEGS = 24 // legs per lazily built stretch of road
const ROAM_BLOCKS = 25 // how far (in blocks) a vehicle roams from its base
const DIRS = [[0, 1], [1, 0], [0, -1], [-1, 0]] // N, E, S, W (east, north steps)

// A vehicle drives an endless, open random walk over the street grid. It is
// built lazily in "epochs" of EPOCH_LEGS legs: epoch k starts where epoch k - 1
// ended, heading the same way (so there is no corner at the seam). Only the
// epoch boundaries are kept for every epoch (found by walking, without
// geometry); pieces are rebuilt on demand (deterministically), last two cached.
function createRoad(seed, v, baseX, baseY, startDir) {
  return { seed, v, baseX, baseY, epochs: [{ cum: 0, x: 0, y: 0, dir: startDir }], cache: [] }
}

// Pieces of one epoch: { cum, len, x, y, dx, dy, arc: null } for straight road,
// { cum, len, arc: { cx, cy, r, a0, sweep } } for corner arcs; positions in m
// east/north of the center; `cum` is the distance from the road's start.
// Distance a 90° corner arc saves over the two straight halves it replaces.
const CORNER_SAVING_M = TURN_RADIUS_M * (2 - Math.PI / 2)

// The random walk of epoch k: visits intersections (grid units relative to the
// base). Calls visit(x, y) per node when given; returns where it ends and its
// driven length (legs are >= 1 block, so every corner has the full radius).
function walkEpoch(road, k, visit = null) {
  const start = road.epochs[k]
  const r = (i) => hash01(road.seed, road.v + 7919 * (k + 1), i)
  let x = start.x
  let y = start.y
  let dir = start.dir
  let length = 0
  visit?.(x, y)
  for (let leg = 0; leg < EPOCH_LEGS; leg++) {
    const previous = dir
    if (leg > 0) {
      // Turn right / left (mostly), sometimes straight on, rarely a U-turn;
      // never leave the roaming area (try the other choices in turn).
      const u = r(leg * 3 + 1)
      const order = u < 0.42 ? [1, 3, 0, 2] : u < 0.84 ? [3, 1, 0, 2] : u < 0.97 ? [0, 1, 3, 2] : [2, 1, 3, 0]
      const next = order.map((t) => (dir + t) % 4)
      dir = next.find((d) => Math.abs(x + DIRS[d][0] * 4) <= ROAM_BLOCKS && Math.abs(y + DIRS[d][1] * 4) <= ROAM_BLOCKS) ?? next[0]
    }
    if ((dir - previous + 4) % 2 === 1) length -= CORNER_SAVING_M
    const blocks = 1 + Math.floor(r(leg * 3 + 2) * 4)
    x += DIRS[dir][0] * blocks
    y += DIRS[dir][1] * blocks
    length += blocks * BLOCK_M
    visit?.(x, y)
  }
  return { x, y, dir, length }
}

// Records where epoch k + 1 starts (cheap: no geometry).
function extendEpochs(road) {
  const k = road.epochs.length - 1
  const end = walkEpoch(road, k)
  road.epochs.push({ cum: road.epochs[k].cum + end.length, x: end.x, y: end.y, dir: end.dir })
}

function buildEpoch(road, k) {
  const start = road.epochs[k]
  // 1. Intersections visited, in m east/north of the center.
  const P = []
  walkEpoch(road, k, (nx, ny) => P.push([road.baseX + nx * BLOCK_M, road.baseY + ny * BLOCK_M]))
  // 2. Round each 90° corner with an arc (tangent length = radius); straight-on
  // nodes and U-turns stay as they are.
  const n = P.length
  const corners = P.map((b, i) => {
    if (i === 0 || i === n - 1) return { inPt: b, outPt: b, arc: null }
    const a = P[i - 1]
    const c = P[i + 1]
    const inLen = Math.hypot(b[0] - a[0], b[1] - a[1])
    const outLen = Math.hypot(c[0] - b[0], c[1] - b[1])
    const din = [(b[0] - a[0]) / inLen, (b[1] - a[1]) / inLen]
    const dout = [(c[0] - b[0]) / outLen, (c[1] - b[1]) / outLen]
    const cross = din[0] * dout[1] - din[1] * dout[0]
    if (cross === 0) return { inPt: b, outPt: b, arc: null }
    const rad = Math.min(TURN_RADIUS_M, 0.4 * inLen, 0.4 * outLen)
    const inPt = [b[0] - din[0] * rad, b[1] - din[1] * rad]
    const outPt = [b[0] + dout[0] * rad, b[1] + dout[1] * rad]
    const side = cross > 0 ? 1 : -1 // left (counterclockwise) turn: center on the left
    const cx = inPt[0] - din[1] * rad * side
    const cy = inPt[1] + din[0] * rad * side
    const a0 = Math.atan2(inPt[1] - cy, inPt[0] - cx)
    return { inPt, outPt, arc: { cx, cy, r: rad, a0, sweep: side * Math.PI / 2 } }
  })
  const pieces = []
  let cum = start.cum
  for (let i = 0; i < n - 1; i++) {
    const from = corners[i].outPt
    const to = corners[i + 1].inPt
    const len = Math.hypot(to[0] - from[0], to[1] - from[1])
    if (len > 0) {
      pieces.push({ cum, len, x: from[0], y: from[1], dx: (to[0] - from[0]) / len, dy: (to[1] - from[1]) / len, arc: null })
      cum += len
    }
    const arc = corners[i + 1].arc
    if (arc) {
      const arcLen = arc.r * Math.PI / 2
      pieces.push({ cum, len: arcLen, arc })
      cum += arcLen
    }
  }
  return pieces
}

function epochPieces(road, k) {
  const hit = road.cache.find((e) => e.k === k)
  if (hit) return hit.pieces
  const pieces = buildEpoch(road, k)
  road.cache.unshift({ k, pieces })
  if (road.cache.length > 2) road.cache.pop()
  return pieces
}

// True pose (no noise) at distance `dist` (>= 0) along a vehicle's road:
// out.x/out.y in m east/north of the center, out.heading in degrees.
function roadPose(road, dist, out) {
  const d = Math.max(0, dist)
  const epochs = road.epochs
  while (epochs.length < 2 || epochs[epochs.length - 1].cum <= d) extendEpochs(road)
  let k = 0
  let hi = epochs.length - 2
  while (k < hi) {
    const mid = (k + hi + 1) >> 1
    if (epochs[mid].cum <= d) k = mid
    else hi = mid - 1
  }
  const pieces = epochPieces(road, k)
  let lo = 0
  hi = pieces.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (pieces[mid].cum <= d) lo = mid
    else hi = mid - 1
  }
  const q = pieces[lo]
  const u = Math.min(d - q.cum, q.len)
  let dx
  let dy
  if (q.arc) {
    const { cx, cy, r, a0, sweep } = q.arc
    const a = a0 + sweep * (u / q.len)
    out.x = cx + Math.cos(a) * r
    out.y = cy + Math.sin(a) * r
    const side = Math.sign(sweep) // the tangent is the radius turned 90° toward the sweep
    dx = -Math.sin(a) * side
    dy = Math.cos(a) * side
  } else {
    out.x = q.x + q.dx * u
    out.y = q.y + q.dy * u
    dx = q.dx
    dy = q.dy
  }
  out.heading = ((Math.atan2(dx, dy) * 180 / Math.PI) + 360) % 360
  return out
}

export function createSyntheticSource({
  vehicleCount,
  seed = 1,
  center = [-6.2146, 106.8451],
  startTime,
  sampleMs = 1000,
  noiseM = 3,
  latencyMs = 120,
} = {}) {
  const params = Array.from({ length: vehicleCount }, (_, v) => vehicleParams(seed, v, center))
  const cosLat = Math.cos(center[0] * Math.PI / 180)
  // Each vehicle's road starts at the grid intersection nearest its base point.
  const roads = params.map((p, v) => createRoad(
    seed, v,
    Math.round(((p.baseLng - center[1]) * METERS_PER_DEG * cosLat) / BLOCK_M) * BLOCK_M,
    Math.round(((p.baseLat - center[0]) * METERS_PER_DEG) / BLOCK_M) * BLOCK_M,
    p.startDir,
  ))
  const pose = { x: 0, y: 0, heading: 0 }

  // The point of vehicle v with sample number k (or null when it falls in a gap).
  function pointAt(v, k) {
    const p = params[v]
    const t = startTime + p.sampleOffsetMs + k * sampleMs
    const elapsedS = (t - startTime) / 1000
    if (inGap(p, elapsedS)) return null
    const s = movingSeconds(p, elapsedS)
    roadPose(roads[v], s * p.speedMps, pose)
    const stopped = isStopped(p, elapsedS)
    // GPS error like a real receiver: mostly a slow drift (correlated over tens
    // of seconds) plus a little per-point jitter.
    const drift = smoothNoise(seed, v, elapsedS, noiseM)
    const jn = (hash01(seed, v, k * 2 + 100) - 0.5) * 2 * noiseM * JITTER_SHARE
    const je = (hash01(seed, v, k * 2 + 101) - 0.5) * 2 * noiseM * JITTER_SHARE
    // Reported course = direction of the measured motion (road direction plus
    // the drift's velocity) with a little noise, like a Doppler GPS course. A
    // stopped vehicle keeps the road direction (receivers freeze the course).
    let heading = pose.heading
    if (!stopped && noiseM > 0) {
      const rad = pose.heading * Math.PI / 180
      const ve = Math.sin(rad) * p.speedMps + drift.ve
      const vn = Math.cos(rad) * p.speedMps + drift.vn
      heading = Math.atan2(ve, vn) * 180 / Math.PI + (hash01(seed, v, k * 2 + 102) - 0.5) * 2 * COURSE_NOISE_DEG
      heading = ((heading % 360) + 360) % 360
    }
    return {
      t,
      lat: Math.round((center[0] + (pose.y + drift.n + jn) / METERS_PER_DEG) * COORD_SCALE),
      lng: Math.round((center[1] + (pose.x + drift.e + je) / (METERS_PER_DEG * cosLat)) * COORD_SCALE),
      heading: Math.round(heading * HEADING_SCALE) % (360 * HEADING_SCALE),
      speed: stopped ? 0 : Math.round(p.speedMps * 3.6 * SPEED_SCALE),
    }
  }

  // Last point of vehicle v strictly before time t (walks back over a gap).
  function lastPointBefore(v, t) {
    const p = params[v]
    const maxSteps = Math.ceil((p.gapDurationS * 1000) / sampleMs) + 2
    let k = Math.ceil((t - startTime - p.sampleOffsetMs) / sampleMs) - 1
    for (let step = 0; step < maxSteps && k >= 0; step++, k--) {
      const f = pointAt(v, k)
      if (f) return f
    }
    return null
  }

  // First point of vehicle v at or after time t (walks forward over a gap).
  function firstPointAtOrAfter(v, t) {
    const p = params[v]
    const maxSteps = Math.ceil((p.gapDurationS * 1000) / sampleMs) + 2
    let k = Math.max(0, Math.ceil((t - startTime - p.sampleOffsetMs) / sampleMs))
    for (let step = 0; step < maxSteps; step++, k++) {
      const f = pointAt(v, k)
      if (f) return f
    }
    return null
  }

  // Every `stride`-th point of vehicle v in [start, end), for building routes.
  // Writes lat/lng (degrees) and ts; a signal gap is marked by ts = NaN so the
  // route can be broken there. Returns the number of entries written.
  function sampleTrack(v, start, end, stride, outLat, outLng, outTs) {
    const p = params[v]
    let n = 0
    let first = Math.max(0, Math.ceil((start - startTime - p.sampleOffsetMs) / sampleMs))
    first = Math.ceil(first / stride) * stride
    let lastWasGap = true
    for (let k = first; ; k += stride) {
      const t = startTime + p.sampleOffsetMs + k * sampleMs
      if (t >= end || n >= outTs.length) break
      const f = pointAt(v, k)
      if (!f) {
        if (!lastWasGap) { outTs[n] = NaN; n++ }
        lastWasGap = true
        continue
      }
      outLat[n] = f.lat / COORD_SCALE
      outLng[n] = f.lng / COORD_SCALE
      outTs[n] = f.t
      n++
      lastWasGap = false
    }
    return n
  }

  // Generates all points in [start, end) for every vehicle (synchronously), or
  // for the vehicles listed in `only` (indices), in that order.
  function generate(start, end, only = null) {
    const list = only ?? Array.from({ length: vehicleCount }, (_, v) => v)
    const n = list.length
    const counts = new Uint32Array(n)
    // First pass: count points so arrays are allocated exactly once.
    for (let slot = 0; slot < n; slot++) {
      const v = list[slot]
      const p = params[v]
      let count = 0
      const first = Math.ceil((start - startTime - p.sampleOffsetMs) / sampleMs)
      for (let k = Math.max(0, first); ; k++) {
        const t = startTime + p.sampleOffsetMs + k * sampleMs
        if (t >= end) break
        if (!inGap(p, (t - startTime) / 1000)) count++
      }
      counts[slot] = count
    }
    const offsets = new Uint32Array(n + 1)
    for (let slot = 0; slot < n; slot++) offsets[slot + 1] = offsets[slot] + counts[slot]
    const total = offsets[n]
    const ts = new Float64Array(total)
    const lat = new Int32Array(total)
    const lng = new Int32Array(total)
    const heading = new Uint16Array(total)
    const speed = new Uint16Array(total)

    const single = () => ({
      ts: new Float64Array(n).fill(NaN),
      lat: new Int32Array(n),
      lng: new Int32Array(n),
      heading: new Uint16Array(n),
      speed: new Uint16Array(n),
    })
    const prev = single()
    const next = single()
    const put = (target, slot, f) => {
      target.ts[slot] = f.t
      target.lat[slot] = f.lat
      target.lng[slot] = f.lng
      target.heading[slot] = f.heading
      target.speed[slot] = f.speed
    }

    for (let slot = 0; slot < n; slot++) {
      const v = list[slot]
      const p = params[v]
      let i = offsets[slot]
      const first = Math.ceil((start - startTime - p.sampleOffsetMs) / sampleMs)
      for (let k = Math.max(0, first); ; k++) {
        const t = startTime + p.sampleOffsetMs + k * sampleMs
        if (t >= end) break
        const f = pointAt(v, k)
        if (!f) continue
        ts[i] = f.t
        lat[i] = f.lat
        lng[i] = f.lng
        heading[i] = f.heading
        speed[i] = f.speed
        i++
      }
      const before = lastPointBefore(v, start)
      if (before) put(prev, slot, before)
      const after = firstPointAtOrAfter(v, end)
      if (after) put(next, slot, after)
    }
    return { start, end, vehicleCount: n, offsets, ts, lat, lng, heading, speed, prev, next }
  }

  return {
    vehicleCount,
    startTime,
    sampleMs,
    generate,
    sampleTrack,
    // Async, abortable fetch with simulated network latency (like a batch history API).
    fetchChunk(start, end, signal) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'))
        const timer = setTimeout(() => {
          try { resolve(generate(start, end)) } catch (error) { reject(error) }
        }, latencyMs)
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
      })
    },
  }
}
