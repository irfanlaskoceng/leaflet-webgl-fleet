// History store: points for all playback vehicles, split into fixed time chunks.
//
// - Columnar typed arrays (see syntheticSource.js): ~24 bytes per point instead of
//   100+ for a JS object, no parsing, and transferable to workers later.
// - Chunks around the playback time are loaded on demand (nearest first, ahead
//   before behind); requests that fall out of the window are aborted.
// - A memory budget evicts the least recently used chunks outside the window.
// - sample() finds the points around a time (cursor + binary search) and
//   interpolates, including across chunk boundaries. Each chunk carries the
//   last point before its start per vehicle, so it never needs the chunk before.
import { COORD_SCALE, HEADING_SCALE, SPEED_SCALE } from './syntheticSource.js'
import { STATE, classifySegment, lerpAngle, seekIndex } from './interpolate.js'

const RETRY_AFTER_MS = 2000

// How far ahead (in chunks) sample() looks for a vehicle's next point.
const MAX_CHUNKS_AHEAD = 16

export class HistoryStore {
  constructor({
    source, // { vehicleCount, fetchChunk(start, end, signal) }
    start,
    end,
    chunkMs = 5 * 60 * 1000,
    budgetBytes = 256 * 1024 * 1024,
    maxConcurrent = 2,
    gapMs = Infinity, // optional: longer than this between points = "no signal" (off by default)
    stopKmh = 1,
  }) {
    this.source = source
    this.vehicleCount = source.vehicleCount
    this.start = start
    this.end = end
    this.chunkMs = chunkMs
    this.chunkCount = Math.ceil((end - start) / chunkMs)
    this.budgetBytes = budgetBytes
    this.maxConcurrent = maxConcurrent
    this.options = { gapMs, stopKmh }

    this._chunks = new Map() // k -> { k, data, bytes, points, lastUsed }
    this._pending = new Map() // k -> AbortController
    this._failedAt = new Map() // k -> time of last failure (retry later)
    this._bytes = 0
    this._points = 0

    // Per-vehicle sampling state.
    const n = this.vehicleCount
    this._cursorChunk = new Int32Array(n).fill(-1)
    this._cursorIndex = new Int32Array(n).fill(-1)
    this._anchorLat = new Float64Array(n) // held position while stopped
    this._anchorLng = new Float64Array(n)
    this._anchored = new Uint8Array(n)

    this.stats = { loads: 0, aborts: 0, evictions: 0, failures: 0, lastError: null }
  }

  get bytes() { return this._bytes }
  get points() { return this._points }
  get loadedChunks() { return this._chunks.size }
  get pendingChunks() { return this._pending.size }

  chunkIndex(t) {
    return Math.min(this.chunkCount - 1, Math.max(0, Math.floor((t - this.start) / this.chunkMs)))
  }

  isLoaded(k) { return this._chunks.has(k) }

  // Makes sure chunks covering [t - behindMs, t + aheadMs] are loaded or loading.
  require(t, { aheadMs = this.chunkMs, behindMs = 0 } = {}) {
    const current = this.chunkIndex(t)
    const first = this.chunkIndex(t - behindMs)
    let last = this.chunkIndex(t + aheadMs)
    // The protected window must fit in half the budget, or eviction could never
    // bring memory back under it (e.g. 300× look-ahead over a huge fleet).
    // Until a chunk size is known, stay at the current chunk and the next one.
    const maxWindow = this._chunks.size
      ? Math.max(1, Math.floor((this.budgetBytes * 0.5) / (this._bytes / this._chunks.size)))
      : 2
    last = Math.min(last, Math.max(current, first) + maxWindow - 1)
    const wanted = new Set()
    for (let k = first; k <= last; k++) wanted.add(k)

    for (const [k, controller] of this._pending) {
      if (!wanted.has(k)) {
        controller.abort()
        this._pending.delete(k)
        this.stats.aborts++
      }
    }

    const now = performance.now()
    for (const k of wanted) {
      const chunk = this._chunks.get(k)
      if (chunk) chunk.lastUsed = now
    }

    // Nearest first; ahead before behind at equal distance.
    const order = [...wanted].sort((a, b) => {
      const da = Math.abs(a - current) * 2 - (a >= current ? 1 : 0)
      const db = Math.abs(b - current) * 2 - (b >= current ? 1 : 0)
      return da - db
    })
    for (const k of order) {
      if (this._pending.size >= this.maxConcurrent) break
      if (this._chunks.has(k) || this._pending.has(k)) continue
      const failedAt = this._failedAt.get(k)
      if (failedAt !== undefined && now - failedAt < RETRY_AFTER_MS) continue
      this._load(k)
    }
    this._wanted = wanted
    this._evict(wanted)
    return wanted
  }

  _load(k) {
    const controller = new AbortController()
    this._pending.set(k, controller)
    const start = this.start + k * this.chunkMs
    const end = Math.min(this.end, start + this.chunkMs)
    this.source.fetchChunk(start, end, controller.signal).then(
      (data) => {
        if (this._pending.get(k) !== controller) return // aborted or superseded
        this._pending.delete(k)
        this._failedAt.delete(k)
        const columns = (c) => c.ts.byteLength + c.lat.byteLength + c.lng.byteLength + c.heading.byteLength + c.speed.byteLength
        const bytes = columns(data) + columns(data.prev) + data.offsets.byteLength
        const points = data.ts.length
        this._chunks.set(k, { k, data, bytes, points, lastUsed: performance.now() })
        this._bytes += bytes
        this._points += points
        this.stats.loads++
        // Keep the peak bounded too, not just the next require().
        this._evict(this._wanted ?? new Set([k]))
      },
      (error) => {
        if (this._pending.get(k) === controller) this._pending.delete(k)
        if (error?.name === 'AbortError') return
        this._failedAt.set(k, performance.now())
        this.stats.failures++
        this.stats.lastError = error
      },
    )
  }

  _evict(protectedChunks) {
    if (this._bytes <= this.budgetBytes) return
    const candidates = [...this._chunks.values()]
      .filter((c) => !protectedChunks.has(c.k))
      .sort((a, b) => a.lastUsed - b.lastUsed)
    for (const chunk of candidates) {
      if (this._bytes <= this.budgetBytes) break
      this._drop(chunk.k)
    }
  }

  _drop(k) {
    const chunk = this._chunks.get(k)
    if (!chunk) return
    this._chunks.delete(k)
    this._bytes -= chunk.bytes
    this._points -= chunk.points
    this.stats.evictions++
  }

  // After a seek, cached cursors and stop anchors no longer apply.
  resetCursors() {
    this._cursorChunk.fill(-1)
    this._cursorIndex.fill(-1)
    this._anchored.fill(0)
  }

  // Samples vehicle v at time t into `out` ({ lat, lng, heading, speed }).
  // Returns a STATE. For LOADING and HIDDEN, `out` is left untouched.
  sample(v, t, out) {
    const k = this.chunkIndex(t)
    const chunk = this._chunks.get(k)
    if (!chunk) return STATE.LOADING
    const d = chunk.data
    const a = d.offsets[v]
    const b = d.offsets[v + 1]
    const hint = this._cursorChunk[v] === k ? this._cursorIndex[v] : -1
    const i = seekIndex(d.ts, t, a, b, hint)
    this._cursorChunk[v] = k
    this._cursorIndex[v] = i >= a ? i : -1

    // Point at or before t: in this chunk, or the chunk's "last point before start"
    // (which may be several chunks back when a signal gap spans them).
    let d0 = d
    let i0 = i
    const fromPrevChunk = i < a
    if (fromPrevChunk) {
      if (Number.isNaN(d.prev.ts[v])) return STATE.HIDDEN // no point yet
      d0 = d.prev
      i0 = v
    }

    const t0 = d0.ts[i0]
    const lat0 = d0.lat[i0] / COORD_SCALE
    const lng0 = d0.lng[i0] / COORD_SCALE
    const heading0 = d0.heading[i0] / HEADING_SCALE
    const speed0 = d0.speed[i0] / SPEED_SCALE

    // Point after t (possibly the first one of the next chunk).
    let d1 = null
    let i1 = -1
    let searchedTo = k // last chunk known to hold no next point
    let waiting = false // the next point may be in a chunk that is not loaded yet
    if (i + 1 < b) {
      d1 = d
      i1 = i + 1
    } else {
      // Nothing more in this chunk. The next point may be several chunks ahead
      // (long signal loss): look through the following chunks already loaded.
      for (let kk = k + 1; kk < this.chunkCount && kk <= k + MAX_CHUNKS_AHEAD; kk++) {
        const next = this._chunks.get(kk)
        if (!next) { waiting = true; break }
        const na = next.data.offsets[v]
        if (next.data.offsets[v + 1] > na) { d1 = next.data; i1 = na; break }
        searchedTo = kk
      }
    }

    const hold = (state) => {
      out.lat = lat0
      out.lng = lng0
      out.heading = heading0
      out.speed = state === STATE.MOVING ? speed0 : 0
      this._anchored[v] = 0
      return state
    }

    if (!d1) {
      // No following point in the range at all: the data has ended.
      if (searchedTo === this.chunkCount - 1 || t >= this.end) return hold(STATE.ENDED)
      // Silent for longer than the (optional) gap threshold.
      if (t - t0 > this.options.gapMs) return hold(STATE.GAP)
      if (waiting) return hold(STATE.MOVING) // the next point's chunk is still loading
      return hold(STATE.GAP) // no point within MAX_CHUNKS_AHEAD chunks
    }

    const t1 = d1.ts[i1]
    const speed1 = d1.speed[i1] / SPEED_SCALE
    const state = classifySegment(t1 - t0, speed0, speed1, this.options)
    if (state === STATE.GAP) return hold(STATE.GAP)

    if (state === STATE.STOPPED) {
      // Hold the first stopped position so GPS noise does not make it jitter.
      if (!this._anchored[v]) {
        this._anchorLat[v] = lat0
        this._anchorLng[v] = lng0
        this._anchored[v] = 1
      }
      out.lat = this._anchorLat[v]
      out.lng = this._anchorLng[v]
      out.heading = heading0
      out.speed = 0
      return STATE.STOPPED
    }

    this._anchored[v] = 0
    const f = (t - t0) / (t1 - t0)
    out.lat = lat0 + (d1.lat[i1] / COORD_SCALE - lat0) * f
    out.lng = lng0 + (d1.lng[i1] / COORD_SCALE - lng0) * f
    out.heading = lerpAngle(heading0, d1.heading[i1] / HEADING_SCALE, f)
    out.speed = speed0 + (speed1 - speed0) * f
    return STATE.MOVING
  }

  destroy() {
    for (const controller of this._pending.values()) controller.abort()
    this._pending.clear()
    this._chunks.clear()
    this._bytes = 0
    this._points = 0
  }
}
