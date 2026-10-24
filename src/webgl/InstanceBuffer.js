// CPU-side instance data for the "resident" set (instances uploaded to the GPU).
//
// Instances are grouped contiguously by a key (texture) so each group is one draw
// call, and every item owns a fixed slot so realtime updates only rewrite (and
// re-upload) the slots that changed. Positions are stored relative to an origin,
// in pixels at the upload zoom, so float32 keeps sub-pixel precision at high zoom.
//
// Attributes are split into streams (one GPU buffer each). Sprites keep what
// changes every realtime tick (position, heading) apart from what rarely changes
// (size, tint, anchor), so a moving vehicle uploads 12 bytes instead of 44.

// Sprite dynamic stream (floats): 0-1 position, 2 heading (deg).
export const SPRITE_DYNAMIC_STRIDE = 3
// Sprite static stream (floats): 0-1 size (CSS px), 2-5 tint rgba, 6-7 anchor.
export const SPRITE_STATIC_STRIDE = 8

// Label layout (floats): 0-1 position, 2-3 label center offset from the position
// (CSS px), 4-5 size (CSS px), 6-9 atlas uv rect (u0, v0, u1, v1), 10 rotation (deg).
export const LABEL_STRIDE = 11

// Route segment layout (floats), produced by playback/routeBuilder.js:
// 0-3 start/end point (world, relative to an origin), 4-5 start/end time (s),
// 6-7 cumulative distance at start/end (world units), 8 vehicle index.
export const ROUTE_STRIDE = 9

// Dirty slots closer than this are uploaded as one range: one bigger
// bufferSubData is cheaper than many tiny calls.
const MERGE_GAP = 32
// Beyond this many ranges, upload a single covering range instead.
const MAX_RANGES = 64

export function writeSpriteDynamic(d, i, m, buf) {
  // Subtract in float64 before storing as float32.
  d[i] = (m.wx - buf.originX) * buf.scale
  d[i + 1] = (m.wy - buf.originY) * buf.scale
  d[i + 2] = m.heading
}

export function writeSpriteStatic(d, i, m) {
  d[i] = m.size[0]; d[i + 1] = m.size[1]
  d[i + 2] = m.color[0]; d[i + 3] = m.color[1]; d[i + 4] = m.color[2]; d[i + 5] = m.color[3]
  d[i + 6] = m.anchor[0]; d[i + 7] = m.anchor[1]
}

export function spriteStaticUnchanged(d, i, m) {
  const f = Math.fround
  return d[i] === f(m.size[0]) && d[i + 1] === f(m.size[1]) &&
    d[i + 2] === f(m.color[0]) && d[i + 3] === f(m.color[1]) &&
    d[i + 4] === f(m.color[2]) && d[i + 5] === f(m.color[3]) &&
    d[i + 6] === f(m.anchor[0]) && d[i + 7] === f(m.anchor[1])
}

export function spriteStreams(dynamicUnchanged = null) {
  return [
    { stride: SPRITE_DYNAMIC_STRIDE, write: writeSpriteDynamic, unchanged: dynamicUnchanged },
    { stride: SPRITE_STATIC_STRIDE, write: writeSpriteStatic, unchanged: spriteStaticUnchanged },
  ]
}

// Dirty slot tracking for one stream.
class DirtySet {
  constructor(capacity) {
    this.all = false
    this._slots = []
    this._flags = new Uint8Array(capacity)
  }

  mark(index) {
    if (!this.all && !this._flags[index]) {
      this._flags[index] = 1
      this._slots.push(index)
    }
  }

  // Sorted, coalesced [{ start, end }] ranges (end exclusive); resets the set.
  take(count) {
    let ranges
    if (this.all) {
      ranges = count ? [{ start: 0, end: count }] : []
    } else {
      const slots = this._slots.sort((a, b) => a - b)
      ranges = []
      for (const index of slots) {
        const last = ranges[ranges.length - 1]
        if (last && index - last.end <= MERGE_GAP) last.end = index + 1
        else ranges.push({ start: index, end: index + 1 })
      }
      if (ranges.length > MAX_RANGES) ranges = [{ start: ranges[0].start, end: ranges[ranges.length - 1].end }]
    }
    this.reset()
    return ranges
  }

  reset() {
    for (const index of this._slots) this._flags[index] = 0
    this._slots.length = 0
    this.all = false
  }

  resize(capacity) {
    this.reset()
    this._flags = new Uint8Array(capacity)
  }
}


// Each batch reserves `slack` extra slots so items entering the resident set can
// be inserted without a rebuild. Removed items leave a zeroed hole (a zero-size
// quad draws nothing) that the next insert into that batch reuses.
//
// streams: [{ stride, write(data, offset, item, buf), unchanged?(data, offset, item, buf) }].
// `unchanged` lets update() skip a stream whose stored (= last uploaded) values
// are still visually identical. A single-stream buffer can pass stride/write/
// unchanged directly. The default is the sprite layout.
//
// Items are tracked by object identity, not by id: the slot index is stored on
// the item itself under `slotKey` (one key per buffer, so an item can live in
// several buffers) and `_items[slot]` maps back. This keeps rebuilds free of
// id-keyed Map operations. Items must therefore keep their identity while
// resident (the layer updates markers in place).
export class InstanceBuffer {
  constructor({
    streams, stride, write, unchanged = null, initialCapacity = 16, slack = 0, slotKey = '_slot',
  } = {}) {
    const defs = streams ?? (write ? [{ stride, write, unchanged }] : spriteStreams(unchanged))
    this.slack = slack
    this.slotKey = slotKey
    this.streams = defs.map((s) => ({
      stride: s.stride,
      write: s.write,
      unchanged: s.unchanged ?? null,
      data: new Float32Array(initialCapacity * s.stride),
      dirty: new DirtySet(initialCapacity),
    }))
    this._capacity = initialCapacity
    this.count = 0 // instances spanned by all batches (what has to be uploaded)
    // [{ key, start, count, capacity, free }]: `count` slots are drawn (holes
    // included), `capacity` are reserved, `free` lists holes to reuse.
    this.batches = []
    this.originX = 0
    this.originY = 0
    this.scale = 1
    this._items = [] // slot -> item (null for holes)
    this._live = 0
    this._batchByKey = new Map()
    this._holes = 0
  }

  // Stream 0 shortcuts.
  get data() { return this.streams[0].data }
  get stride() { return this.streams[0].stride }

  get capacity() { return this._capacity }

  // Live items (excluding holes).
  get size() { return this._live }

  // Fraction of drawn slots that are holes; high values call for a rebuild.
  get holeRatio() {
    const drawn = this._live + this._holes
    return drawn ? this._holes / drawn : 0
  }

  // Instance index (= draw order) of an item, or undefined when not resident.
  // The stored index is validated, so stale indices from older rebuilds are harmless.
  slotOf(item) {
    const index = item?.[this.slotKey]
    return index !== undefined && this._items[index] === item ? index : undefined
  }

  has(item) { return this.slotOf(item) !== undefined }

  * items() {
    for (const batch of this.batches) {
      for (let i = batch.start, end = batch.start + batch.count; i < end; i++) {
        const item = this._items[i]
        if (item) yield item
      }
    }
  }

  // items: iterable of objects with `wx`, `wy` (CRS world coordinates at scale 1)
  // plus whatever the writers read. groupOf(item) returns the batch key, or
  // null/undefined to skip the item (e.g. texture not ready).
  rebuild(items, originX, originY, scale, groupOf = (m) => m.icon) {
    // There are only a few keys (icons / atlas pages), so a tiny array with
    // identity comparison beats a Map lookup per item.
    const keyList = []
    const counts = []
    const drawable = []
    const keyIndex = []
    let lastKey
    let lastIndex = -1
    for (const m of items) {
      const key = groupOf(m)
      if (key == null) continue
      if (key !== lastKey) {
        lastIndex = keyList.indexOf(key)
        if (lastIndex < 0) {
          lastIndex = keyList.length
          keyList.push(key)
          counts.push(0)
        }
        lastKey = key
      }
      counts[lastIndex]++
      drawable.push(m)
      keyIndex.push(lastIndex)
    }

    this.originX = originX
    this.originY = originY
    this.scale = scale

    this.batches = []
    this._batchByKey.clear()
    const cursors = []
    let offset = 0
    for (let k = 0; k < keyList.length; k++) {
      const count = counts[k]
      const capacity = this.slack > 0 ? count + Math.ceil(count * this.slack) + 8 : count
      const batch = { key: keyList[k], start: offset, count, capacity, free: [] }
      this.batches.push(batch)
      this._batchByKey.set(batch.key, batch)
      cursors.push(offset)
      offset += capacity
    }
    this._ensureCapacity(offset)
    this._items = new Array(offset).fill(null)

    const slotKey = this.slotKey
    const streams = this.streams
    const items_ = this._items
    for (let n = 0; n < drawable.length; n++) {
      const m = drawable[n]
      const index = cursors[keyIndex[n]]++
      for (let s = 0; s < streams.length; s++) {
        const stream = streams[s]
        stream.write(stream.data, index * stream.stride, m, this)
      }
      m[slotKey] = index
      items_[index] = m
    }

    this.count = offset
    this._live = drawable.length
    this._holes = 0
    this.markAllDirty()
  }

  // Adds an item to the batch for `key` without a rebuild. Returns false when
  // there is no such batch or it has no room (the caller should rebuild).
  insert(item, key) {
    if (this.has(item)) return this.update(item)
    const batch = this._batchByKey.get(key)
    if (!batch) return false
    let index
    if (batch.free.length) {
      index = batch.free.pop()
      this._holes--
    } else if (batch.count < batch.capacity) {
      index = batch.start + batch.count++
    } else {
      return false
    }
    for (const s of this.streams) {
      s.write(s.data, index * s.stride, item, this)
      s.dirty.mark(index)
    }
    item[this.slotKey] = index
    this._items[index] = item
    this._live++
    return true
  }

  // Removes an item, leaving a zeroed (invisible) hole for reuse.
  remove(item) {
    const index = this.slotOf(item)
    if (index === undefined) return false
    for (const s of this.streams) {
      s.data.fill(0, index * s.stride, (index + 1) * s.stride)
      s.dirty.mark(index)
    }
    this._batchAt(index).free.push(index)
    this._items[index] = null
    this._live--
    this._holes++
    return true
  }

  // Rewrites an item's slot, per stream only when that stream changed. The caller
  // must ensure its group key did not change (slots are grouped by key).
  // `streamCount` limits the work to the first N streams (e.g. 1 = only the
  // dynamic sprite stream when just position/heading changed).
  update(item, streamCount = this.streams.length) {
    const index = this.slotOf(item)
    if (index === undefined) return false
    for (let n = 0; n < streamCount; n++) {
      const s = this.streams[n]
      const offset = index * s.stride
      // Comparing against the stored values (not the previous item) keeps the
      // error bounded: small moves accumulate until they cross the threshold.
      if (s.unchanged?.(s.data, offset, item, this)) continue
      s.write(s.data, offset, item, this)
      s.dirty.mark(index)
    }
    return true
  }

  // Dirty instance ranges of one stream [{ start, end }] (end exclusive), sorted
  // and coalesced; resets that stream's dirty state.
  takeDirtyRanges(stream = 0) {
    return this.streams[stream].dirty.take(this.count)
  }

  // Marks everything for re-upload (e.g. after the GPU buffers were recreated).
  markAllDirty() {
    for (const s of this.streams) {
      s.dirty.reset()
      s.dirty.all = true
    }
  }

  clear() {
    this.count = 0
    this.batches = []
    this._items.length = 0
    this._live = 0
    this._batchByKey.clear()
    this._holes = 0
    // An empty set still has to reach the GPU side (count 0 = nothing drawn).
    this.markAllDirty()
  }

  _batchAt(index) {
    for (const batch of this.batches) {
      if (index >= batch.start && index < batch.start + batch.capacity) return batch
    }
    return null
  }

  _ensureCapacity(count) {
    if (count <= this._capacity) return
    let next = Math.max(16, this._capacity)
    while (next < count) next *= 2
    this._capacity = next
    for (const s of this.streams) {
      s.data = new Float32Array(next * s.stride)
      s.dirty.resize(next)
    }
  }
}
