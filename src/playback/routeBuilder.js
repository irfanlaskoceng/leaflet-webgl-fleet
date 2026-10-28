// Builds GPU-ready route segments for every vehicle over a time range.
//
// Per vehicle: sample its track (every `stride`-th point, so the whole fleet stays
// within a sample budget), break it at signal gaps, simplify each run with the
// time-aware SED Douglas–Peucker, and emit one segment per kept pair of points.
// A per-vehicle segment budget keeps the finest level bounded: when a vehicle
// exceeds its share, it is re-simplified with a doubled tolerance.
//
// Level of detail: the route is simplified at several tolerances (6, 24, 96, 384
// m by default). The renderer picks the coarsest level whose tolerance is still
// below a pixel at the current zoom, so a zoomed-out view of the whole fleet
// draws a fraction of the segments with no visible difference.
//
// Culling: within each level, segments are sorted into spatial tiles (400 m at
// the finest level, 4× larger per coarser level). A tile is a contiguous range
// with a bounding box, so the renderer draws only tiles intersecting the
// viewport, in a few draw calls. (Ordering by vehicle instead would make every
// block span a whole looping route and defeat culling.)
//
// Segment layout (Float32Array, ROUTE_STRIDE floats per segment):
//   0-1 start point, 2-3 end point: CRS world coordinates at scale 1, relative
//       to `origin` (tiny numbers, so float32 stays sub-pixel up to zoom 19)
//   4-5 start/end time in seconds since `start`
//   6-7 cumulative distance along the vehicle's route at start/end (world
//       units), so a dash pattern flows continuously across segments
//   8   vehicle index
// All levels are concatenated in `segments` (level 0 first). Each level lists
// its tiles: tiles.start[i] / tiles.count[i] (relative to the level's base) and
// tiles.bounds[4i..4i+3] = minX, minY, maxX, maxY (world, origin-relative).
import { mercatorWorld } from '../webgl/projection.js'
import { simplifySED } from './routeSimplify.js'
import { ROUTE_STRIDE } from '../webgl/InstanceBuffer.js'

export { ROUTE_STRIDE }
export const ROUTE_LEVEL_FACTORS = [1, 4, 16, 64]
export const ROUTE_TILE_METERS = 400 // finest level; ×4 per coarser level
const METERS_PER_DEG = 111320
const EARTH_CIRCUMFERENCE_M = 40075016.686

// Sorts a level's segments into square tiles of `cellWorld` (by segment
// midpoint) and returns the reordered data plus each tile's range and bounds.
export function tileSegments(data, count, cellWorld) {
  const INDEX_SPAN = 2 ** 22 // > max segments per level
  const tx = new Int32Array(count)
  const ty = new Int32Array(count)
  let minTx = Infinity; let minTy = Infinity; let maxTx = -Infinity
  for (let i = 0; i < count; i++) {
    const k = i * ROUTE_STRIDE
    tx[i] = Math.floor((data[k] + data[k + 2]) / 2 / cellWorld)
    ty[i] = Math.floor((data[k + 1] + data[k + 3]) / 2 / cellWorld)
    if (tx[i] < minTx) minTx = tx[i]
    if (tx[i] > maxTx) maxTx = tx[i]
    if (ty[i] < minTy) minTy = ty[i]
  }
  // Tile numbers relative to the smallest tile stay small, so
  // tile * INDEX_SPAN + index remains an exact integer (< 2^53).
  const columns = maxTx - minTx + 1
  const keys = new Float64Array(count)
  for (let i = 0; i < count; i++) {
    keys[i] = ((ty[i] - minTy) * columns + (tx[i] - minTx)) * INDEX_SPAN + i // row-major, stable within a tile
  }
  keys.sort()
  const sorted = new Float32Array(count * ROUTE_STRIDE)
  const starts = []
  const bounds = []
  let currentTile = -1
  for (let n = 0; n < count; n++) {
    const tile = Math.floor(keys[n] / INDEX_SPAN)
    const i = keys[n] - tile * INDEX_SPAN
    sorted.set(data.subarray(i * ROUTE_STRIDE, (i + 1) * ROUTE_STRIDE), n * ROUTE_STRIDE)
    if (tile !== currentTile) {
      currentTile = tile
      starts.push(n)
      bounds.push(Infinity, Infinity, -Infinity, -Infinity)
    }
    const b = bounds.length - 4
    const k = n * ROUTE_STRIDE
    for (const [x, y] of [[sorted[k], sorted[k + 1]], [sorted[k + 2], sorted[k + 3]]]) {
      if (x < bounds[b]) bounds[b] = x
      if (y < bounds[b + 1]) bounds[b + 1] = y
      if (x > bounds[b + 2]) bounds[b + 2] = x
      if (y > bounds[b + 3]) bounds[b + 3] = y
    }
  }
  const start = Uint32Array.from(starts)
  const tileCount = new Uint32Array(start.length)
  for (let t = 0; t < start.length; t++) tileCount[t] = (t + 1 < start.length ? start[t + 1] : count) - start[t]
  return { data: sorted, tiles: { start, count: tileCount, bounds: Float32Array.from(bounds) } }
}

// Growable segment array for one level.
class SegmentWriter {
  constructor(initial) {
    this.data = new Float32Array(Math.max(1, initial) * ROUTE_STRIDE)
    this.count = 0
  }

  push(ax, ay, bx, by, t0, t1, d0, d1, v) {
    if ((this.count + 1) * ROUTE_STRIDE > this.data.length) {
      const next = new Float32Array(this.data.length * 2)
      next.set(this.data)
      this.data = next
    }
    const k = this.count * ROUTE_STRIDE
    const d = this.data
    d[k] = ax; d[k + 1] = ay; d[k + 2] = bx; d[k + 3] = by
    d[k + 4] = t0; d[k + 5] = t1; d[k + 6] = d0; d[k + 7] = d1; d[k + 8] = v
    this.count++
  }
}


export function buildRoutes(source, {
  start,
  end,
  origin, // { lat, lng }: also the frame for the relative coordinates
  toleranceM = 6, // above typical GPS noise, so noise is not kept as detail
  levelFactors = ROUTE_LEVEL_FACTORS,
  maxSegments = 2_000_000, // budget for the finest level
  maxSamples = 30_000_000,
} = {}) {
  const startedAt = Date.now()
  const n = source.vehicleCount
  const pointsPerVehicle = Math.ceil((end - start) / source.sampleMs)
  const stride = Math.max(1, Math.ceil((n * pointsPerVehicle) / maxSamples))
  const capacity = Math.ceil(pointsPerVehicle / stride) + 2
  const perVehicleBudget = Math.max(16, Math.floor(maxSegments / n))

  const lat = new Float64Array(capacity)
  const lng = new Float64Array(capacity)
  const ts = new Float64Array(capacity)
  const xs = new Float64Array(capacity)
  const ys = new Float64Array(capacity)
  const keep = new Uint8Array(capacity)
  const wx = new Float64Array(capacity)
  const wy = new Float64Array(capacity)
  const world = { wx: 0, wy: 0 }

  const o = mercatorWorld(origin.lat, origin.lng, { wx: 0, wy: 0 })
  const cosLat = Math.cos(origin.lat * Math.PI / 180)

  const writers = levelFactors.map((f, level) => new SegmentWriter(Math.min(maxSegments, n * 64) >> (level * 2)))
  let samples = 0
  let maxTolerance = toleranceM

  // Emits vehicle v's simplified route into `writer`; returns segments added.
  const emit = (writer, v, total, tolerance) => {
    const first = writer.count
    let distance = 0
    let runStart = 0
    for (let i = 0; i <= total; i++) {
      if (i < total && !Number.isNaN(ts[i])) continue
      const runLength = i - runStart
      if (runLength >= 2) {
        const sub = (a) => a.subarray(runStart, i)
        const mask = simplifySED(sub(xs), sub(ys), sub(ts), runLength, tolerance, keep.subarray(0, runLength))
        let prev = -1
        for (let j = 0; j < runLength; j++) {
          if (!mask[j]) continue
          if (prev >= 0) {
            const a = runStart + prev
            const b = runStart + j
            // Skip zero-length segments (e.g. while stopped): nothing to draw.
            if (Math.abs(xs[b] - xs[a]) > 0.01 || Math.abs(ys[b] - ys[a]) > 0.01) {
              const length = Math.hypot(wx[b] - wx[a], wy[b] - wy[a])
              writer.push(wx[a], wy[a], wx[b], wy[b], (ts[a] - start) / 1000, (ts[b] - start) / 1000,
                distance, distance + length, v)
              distance += length
            }
          }
          prev = j
        }
      }
      runStart = i + 1
    }
    return writer.count - first
  }

  for (let v = 0; v < n; v++) {
    const total = source.sampleTrack(v, start, end, stride, lat, lng, ts)
    samples += total
    for (let i = 0; i < total; i++) {
      if (Number.isNaN(ts[i])) continue
      xs[i] = (lng[i] - origin.lng) * METERS_PER_DEG * cosLat
      ys[i] = (lat[i] - origin.lat) * METERS_PER_DEG
      mercatorWorld(lat[i], lng[i], world)
      wx[i] = world.wx - o.wx
      wy[i] = world.wy - o.wy
    }

    // Finest level, within this vehicle's budget.
    let tolerance = toleranceM
    for (let attempt = 0; ; attempt++) {
      const before = writers[0].count
      const added = emit(writers[0], v, total, tolerance)
      if (added <= perVehicleBudget || attempt >= 6) break
      writers[0].count = before // too detailed for its share: retry coarser
      tolerance *= 2
    }
    if (tolerance > maxTolerance) maxTolerance = tolerance

    // Coarser levels: never finer than what the finest level had to use.
    for (let level = 1; level < levelFactors.length; level++) {
      emit(writers[level], v, total, Math.max(toleranceM * levelFactors[level], tolerance))
    }
  }

  const total = writers.reduce((sum, w) => sum + w.count, 0)
  const segments = new Float32Array(total * ROUTE_STRIDE)
  const metersPerWorld = EARTH_CIRCUMFERENCE_M * cosLat
  const levels = []
  let base = 0
  writers.forEach((w, level) => {
    const cellWorld = (ROUTE_TILE_METERS * levelFactors[level]) / metersPerWorld
    const { data, tiles } = tileSegments(w.data, w.count, cellWorld)
    segments.set(data, base * ROUTE_STRIDE)
    // Average segment length (world units): lets the renderer estimate how many
    // pixels a view will fill before drawing it.
    let length = 0
    for (let i = 0; i < w.count; i++) length += data[i * ROUTE_STRIDE + 7] - data[i * ROUTE_STRIDE + 6]
    const avgLength = w.count ? length / w.count : 0
    levels.push({ toleranceM: toleranceM * levelFactors[level], base, count: w.count, avgLength, tiles })
    base += w.count
  })

  return {
    segments,
    levels,
    origin,
    start,
    end,
    stats: {
      vehicles: n,
      samples,
      segments: levels[0].count,
      segmentsPerLevel: levels.map((l) => l.count),
      totalSegments: total,
      stride,
      sampleSeconds: (stride * source.sampleMs) / 1000,
      toleranceM,
      maxToleranceM: maxTolerance,
      bytes: segments.byteLength,
      buildMs: Date.now() - startedAt,
    },
  }
}

// Number of points recorded at or before `time` (ms), from a route's ascending
// pointTimes (binary search).
export function countPointsUpTo(pointTimes, time) {
  let lo = 0
  let hi = pointTimes.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (pointTimes[mid] <= time) lo = mid + 1
    else hi = mid
  }
  return lo
}

// Full-resolution route of ONE vehicle: every point in [start, end), no sampling
// and no simplification, so the line shows exactly the data that was recorded
// (and exactly the points the playback interpolates between). One segment per
// pair of consecutive points, joined across signal loss (unless a finite gapMs
// is given). Same output shape as buildRoutes(), with a single level.
export function buildVehicleRoute(source, vehicle, { start, end, origin, gapMs = Infinity } = {}) {
  const startedAt = Date.now()
  const capacity = Math.ceil((end - start) / source.sampleMs) + 2
  const lat = new Float64Array(capacity)
  const lng = new Float64Array(capacity)
  const ts = new Float64Array(capacity)
  const total = source.sampleTrack(vehicle, start, end, 1, lat, lng, ts)
  return buildRouteFromTrack(vehicle, { lat, lng, ts, count: total }, { start, end, origin, gapMs, startedAt })
}

// Same as buildVehicleRoute(), from a track already in hand (e.g. fetched from
// a backend): lat/lng in degrees and ts in ms, ascending, `count` entries. A ts
// of NaN marks a gap in the source. With a finite gapMs the line is broken at
// those and wherever points are more than gapMs apart; by default (Infinity)
// consecutive points are always joined.
export function buildRouteFromTrack(vehicle, { lat, lng, ts, count }, {
  start, end, origin, gapMs = Infinity, startedAt = Date.now(),
} = {}) {
  const total = count
  const o = mercatorWorld(origin.lat, origin.lng, { wx: 0, wy: 0 })
  const world = { wx: 0, wy: 0 }
  const writer = new SegmentWriter(total)
  const pointTimes = new Float64Array(total) // every point's time (ms), ascending
  let points = 0
  let gaps = 0
  let distance = 0
  let prevX = 0
  let prevY = 0
  let prevT = NaN // NaN: no previous point in the current run
  for (let i = 0; i < total; i++) {
    if (Number.isNaN(ts[i])) { // gap marker from the source
      if (gapMs === Infinity) continue // gaps are not broken: join across
      if (!Number.isNaN(prevT)) gaps++
      prevT = NaN
      continue
    }
    pointTimes[points++] = ts[i]
    mercatorWorld(lat[i], lng[i], world)
    const x = world.wx - o.wx
    const y = world.wy - o.wy
    if (!Number.isNaN(prevT)) {
      if (ts[i] - prevT > gapMs) {
        gaps++ // too long without a point: do not draw a straight line across it
      } else {
        const length = Math.hypot(x - prevX, y - prevY)
        writer.push(prevX, prevY, x, y, (prevT - start) / 1000, (ts[i] - start) / 1000, distance, distance + length, vehicle)
        distance += length
      }
    }
    prevX = x
    prevY = y
    prevT = ts[i]
  }

  const metersPerWorld = EARTH_CIRCUMFERENCE_M * Math.cos(origin.lat * Math.PI / 180)
  const { data, tiles } = tileSegments(writer.data, writer.count, ROUTE_TILE_METERS / metersPerWorld)
  const avgLength = writer.count ? distance / writer.count : 0
  return {
    segments: data,
    levels: [{ toleranceM: 0, base: 0, count: writer.count, avgLength, tiles }],
    origin,
    start,
    end,
    vehicle,
    pointTimes: pointTimes.slice(0, points), // for "points passed so far" (countPointsUpTo)
    stats: {
      raw: true,
      vehicle,
      points,
      segments: writer.count,
      gaps,
      bytes: data.byteLength,
      buildMs: Date.now() - startedAt,
    },
  }
}
