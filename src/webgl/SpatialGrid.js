// Spatial hash in latitude/longitude space. Viewport queries touch only nearby
// cells instead of scanning every marker.
//
// Buckets hold the items themselves (objects with id/lat/lng), so a query needs
// no id -> object lookups. Items must keep their identity while indexed (callers
// mutate them in place and call move()).
//
// Cell keys are numeric (latCell * LNG_SPAN + lngCell) to avoid allocating a
// string per lookup. This requires |lngCell| < LNG_SPAN / 2.
const LNG_SPAN = 2 ** 21
const MIN_CELL_SIZE = 0.0002

export class SpatialGrid {
  constructor(cellSize = 0.01, maxCellsPerQuery = 20000) {
    if (!(cellSize >= MIN_CELL_SIZE)) throw new RangeError(`gridCellSize minimal ${MIN_CELL_SIZE} derajat.`)
    this.cellSize = cellSize
    this.maxCellsPerQuery = maxCellsPerQuery
    this._cells = new Map() // key -> Set<item>
    this._entries = new Map() // id -> { key, item }
  }

  get size() { return this._entries.size }

  keyFor(lat, lng) {
    const s = this.cellSize
    return Math.floor(lat / s) * LNG_SPAN + Math.floor(lng / s)
  }

  clear() {
    for (const { item } of this._entries.values()) if (item._gridOwner === this) item._gridOwner = null
    this._cells.clear()
    this._entries.clear()
  }

  insert(item) {
    const key = this.keyFor(item.lat, item.lng)
    let bucket = this._cells.get(key)
    if (!bucket) {
      bucket = new Set()
      this._cells.set(key, bucket)
    }
    bucket.add(item)
    this._entries.set(item.id, { key, item })
    item._gridKey = key
    item._gridOwner = this
  }

  remove(id) {
    const entry = this._entries.get(id)
    if (!entry) return false
    const bucket = this._cells.get(entry.key)
    bucket.delete(entry.item)
    if (bucket.size === 0) this._cells.delete(entry.key)
    this._entries.delete(id)
    if (entry.item._gridOwner === this) entry.item._gridOwner = null
    return true
  }

  // Re-indexes an item after its lat/lng changed. Cheap path for realtime
  // updates: the cell key is cached on the item, so staying in the same cell
  // costs no Map lookup.
  move(item) {
    const key = this.keyFor(item.lat, item.lng)
    if (item._gridKey === key && item._gridOwner === this) return
    if (this._entries.has(item.id)) this.remove(item.id)
    this.insert(item)
  }

  // Returns candidate items from cells intersecting the bounds (callers still
  // apply an exact bounds test), or null when the bounds span too many cells and
  // a full scan is cheaper.
  query(south, west, north, east) {
    const s = this.cellSize
    const minLat = Math.floor(south / s)
    const maxLat = Math.floor(north / s)
    const minLng = Math.floor(west / s)
    const maxLng = Math.floor(east / s)
    const cellCount = (maxLat - minLat + 1) * (maxLng - minLng + 1)
    if (!Number.isFinite(cellCount) || cellCount <= 0 || cellCount > this.maxCellsPerQuery) return null

    const items = []
    for (let latCell = minLat; latCell <= maxLat; latCell++) {
      const row = latCell * LNG_SPAN
      for (let lngCell = minLng; lngCell <= maxLng; lngCell++) {
        const bucket = this._cells.get(row + lngCell)
        if (bucket) for (const item of bucket) items.push(item)
      }
    }
    return items
  }
}
