import { ShelfPacker } from './ShelfPacker.js'

function defaultCreateCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

// Rasterizes label strings once into 2D canvas pages and packs them, so each
// label is drawn as one textured quad. Each page canvas is the source of truth;
// GPU textures are (re)built from it, which also makes context restore trivial.
//
// Entries are only appended. When the pages are full, the atlas is compacted:
// cleared and refilled with just the labels currently in use.
export class LabelAtlas {
  constructor(options = {}) {
    this.pageSize = options.pageSize ?? 2048
    this.maxPages = options.maxPages ?? 4
    this.padding = options.padding ?? 2
    this._createCanvas = options.createCanvas ?? defaultCreateCanvas
    this.setStyle(options)
    this.dpr = options.dpr ?? 1
    this.pages = [] // [{ canvas, ctx, packer, texture, fullUpload, pending: [] }]
    this._entries = new Map() // text -> entry
    this._measureCtx = null
    this.version = 0 // bumped whenever existing entries become invalid
  }

  get size() { return this._entries.size }

  setStyle({ font, color, haloColor, haloWidth } = {}) {
    this.font = font ?? this.font ?? '600 11px system-ui, -apple-system, "Segoe UI", sans-serif'
    this.color = color ?? this.color ?? '#0f172a'
    this.haloColor = haloColor ?? this.haloColor ?? 'rgba(255, 255, 255, 0.95)'
    this.haloWidth = haloWidth ?? this.haloWidth ?? 2.5
    this._fontMetrics = null
    if (this._entries) this.reset()
  }

  setDpr(dpr) {
    if (dpr === this.dpr) return
    this.dpr = dpr
    this.reset()
  }

  // Drops every entry (style/DPR/font change). Page canvases are kept and reused.
  reset() {
    this._entries.clear()
    this._fontMetrics = null
    for (const page of this.pages) this._clearPage(page)
    this.version++
  }

  get(text) { return this._entries.get(text) }

  // Makes sure every text in `texts` (iterable) has an entry, compacting the atlas
  // if needed. Texts that still do not fit are left without an entry.
  // Returns true when existing entries were invalidated (compaction).
  prepare(texts) {
    const wanted = texts instanceof Set ? texts : new Set(texts)
    let failed = false
    for (const text of wanted) {
      if (this._entries.has(text)) continue
      if (!this._add(text)) { failed = true; break }
    }
    if (!failed) return false

    // Compact: keep only labels in use. If they still overflow, the rest is skipped.
    this.reset()
    for (const text of wanted) if (!this._add(text)) break
    return true
  }

  // Calls upload(page, region|null) for every pending change; region null means the
  // whole page. Used by the WebGL side to sync textures.
  flush(upload) {
    for (const page of this.pages) {
      if (page.fullUpload || !page.texture) {
        upload(page, null)
        page.fullUpload = false
        page.pending.length = 0
        continue
      }
      for (const region of page.pending) upload(page, region)
      page.pending.length = 0
    }
  }

  // GPU textures are gone after a context loss; the next flush re-uploads pages.
  dropTextures() {
    for (const page of this.pages) {
      page.texture = null
      page.fullUpload = true
    }
  }

  _metrics() {
    if (this._fontMetrics) return this._fontMetrics
    if (!this._measureCtx) this._measureCtx = this._createCanvas(1, 1).getContext('2d')
    const ctx = this._measureCtx
    ctx.font = this.font
    // Font-level metrics keep the baseline identical for every label.
    const m = ctx.measureText('Mg')
    const ascent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent ?? 9
    const descent = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent ?? 3
    this._fontMetrics = { ascent, descent }
    return this._fontMetrics
  }

  _add(text) {
    const { ascent, descent } = this._metrics()
    const ctx = this._measureCtx
    ctx.font = this.font
    const inset = this.padding + this.haloWidth
    const cssW = Math.ceil(ctx.measureText(text).width + inset * 2)
    const cssH = Math.ceil(ascent + descent + inset * 2)
    const w = Math.ceil(cssW * this.dpr)
    const h = Math.ceil(cssH * this.dpr)

    let page = null
    let pos = null
    for (const p of this.pages) {
      pos = p.packer.pack(w, h)
      if (pos) { page = p; break }
    }
    if (!pos) {
      if (this.pages.length >= this.maxPages) return false
      page = this._createPage()
      pos = page.packer.pack(w, h)
      if (!pos) return false // single label larger than a page
    }

    const pctx = page.ctx
    pctx.setTransform(this.dpr, 0, 0, this.dpr, pos.x, pos.y)
    pctx.font = this.font
    pctx.textBaseline = 'alphabetic'
    pctx.textAlign = 'left'
    pctx.lineJoin = 'round'
    if (this.haloWidth > 0) {
      pctx.strokeStyle = this.haloColor
      pctx.lineWidth = this.haloWidth * 2
      pctx.strokeText(text, inset, inset + ascent)
    }
    pctx.fillStyle = this.color
    pctx.fillText(text, inset, inset + ascent)
    pctx.setTransform(1, 0, 0, 1, 0, 0)

    const entry = {
      text, page: this.pages.indexOf(page),
      x: pos.x, y: pos.y, w, h,
      // Quad size matches the texel size so labels sample 1:1.
      cssW: w / this.dpr, cssH: h / this.dpr,
      u0: pos.x / this.pageSize, v0: pos.y / this.pageSize,
      u1: (pos.x + w) / this.pageSize, v1: (pos.y + h) / this.pageSize,
    }
    this._entries.set(text, entry)
    if (!page.fullUpload) page.pending.push({ x: pos.x, y: pos.y, w, h })
    return true
  }

  _createPage() {
    const canvas = this._createCanvas(this.pageSize, this.pageSize)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const page = {
      canvas, ctx,
      packer: new ShelfPacker(this.pageSize, this.pageSize),
      texture: null, fullUpload: true, pending: [],
    }
    this.pages.push(page)
    return page
  }

  _clearPage(page) {
    page.ctx.setTransform(1, 0, 0, 1, 0, 0)
    page.ctx.clearRect(0, 0, this.pageSize, this.pageSize)
    page.packer.clear()
    page.pending.length = 0
    page.fullUpload = true
  }
}
