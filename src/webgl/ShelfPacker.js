// Shelf (row) rectangle packer for the label atlas. Labels share a font so their
// heights are nearly equal, which is the case shelf packing handles well.
export class ShelfPacker {
  constructor(width, height, spacing = 1) {
    this.width = width
    this.height = height
    this.spacing = spacing // empty texels around each rect to avoid filtering bleed
    this.clear()
  }

  clear() {
    this._shelves = [] // [{ y, height, x }]
    this._nextY = 0
  }

  // Returns the top-left of the packed (w x h) rect, or null when it does not fit.
  pack(w, h) {
    const pw = w + this.spacing * 2
    const ph = h + this.spacing * 2
    if (pw > this.width || ph > this.height) return null

    // Best fit: the lowest shelf that is tall enough and has room left.
    let best = null
    for (const shelf of this._shelves) {
      if (shelf.height >= ph && this.width - shelf.x >= pw && (!best || shelf.height < best.height)) best = shelf
    }
    if (!best) {
      if (this._nextY + ph > this.height) return null
      best = { y: this._nextY, height: ph, x: 0 }
      this._shelves.push(best)
      this._nextY += ph
    }
    const x = best.x + this.spacing
    const y = best.y + this.spacing
    best.x += pw
    return { x, y }
  }
}
