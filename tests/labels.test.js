import { describe, expect, it } from 'vitest'
import { ShelfPacker } from '../src/webgl/ShelfPacker.js'
import { declutter } from '../src/webgl/declutter.js'
import { LabelAtlas } from '../src/webgl/LabelAtlas.js'

describe('ShelfPacker', () => {
  it('packs rects in rows with spacing and without overlap', () => {
    const packer = new ShelfPacker(100, 100, 1)
    const a = packer.pack(40, 10)
    const b = packer.pack(40, 10)
    const c = packer.pack(40, 10) // row full (3 * 42 > 100) -> next shelf
    expect(a).toEqual({ x: 1, y: 1 })
    expect(b).toEqual({ x: 43, y: 1 })
    expect(c).toEqual({ x: 1, y: 13 })
  })

  it('returns null when full or when a rect is larger than the page', () => {
    const packer = new ShelfPacker(20, 20, 0)
    expect(packer.pack(30, 5)).toBeNull()
    expect(packer.pack(20, 10)).not.toBeNull()
    expect(packer.pack(20, 10)).not.toBeNull()
    expect(packer.pack(1, 1)).toBeNull()
    packer.clear()
    expect(packer.pack(20, 20)).toEqual({ x: 0, y: 0 })
  })
})

describe('declutter', () => {
  it('keeps earlier (higher priority) rects and drops overlapping later ones', () => {
    const rects = [
      { x: 0, y: 0, w: 50, h: 12 },
      { x: 40, y: 5, w: 50, h: 12 }, // overlaps #0
      { x: 100, y: 0, w: 50, h: 12 },
      { x: 0, y: 12, w: 50, h: 12 }, // touches #0 edge only
    ]
    expect(declutter(rects)).toEqual([0, 2, 3])
  })

  it('detects overlaps across grid cells and with negative coordinates', () => {
    const rects = [
      { x: -70, y: -70, w: 200, h: 200 },
      { x: 60, y: 60, w: 10, h: 10 },
      { x: -500, y: -500, w: 10, h: 10 },
    ]
    expect(declutter(rects, 64)).toEqual([0, 2])
  })
})

// Minimal 2D canvas stand-in: each character is 6px wide.
function fakeCanvas(width, height) {
  const ctx = {
    font: '', calls: [],
    measureText: (text) => ({ width: text.length * 6, fontBoundingBoxAscent: 9, fontBoundingBoxDescent: 3 }),
    setTransform() {}, clearRect() { ctx.calls.push('clear') },
    strokeText(t) { ctx.calls.push(`stroke:${t}`) }, fillText(t) { ctx.calls.push(`fill:${t}`) },
  }
  return { width, height, getContext: () => ctx }
}

describe('LabelAtlas', () => {
  const atlas = (opts) => new LabelAtlas({ createCanvas: fakeCanvas, pageSize: 256, haloWidth: 2, padding: 2, ...opts })

  it('rasterizes each text once and reports CSS size and uv rect', () => {
    const a = atlas({ dpr: 2 })
    a.prepare(['VH-049', 'Truck 049', 'VH-049'])
    expect(a.size).toBe(2)
    const e = a.get('VH-049')
    // width: 6 chars * 6px + 2 * (padding + halo) = 44 css px -> 88 texels at dpr 2
    expect(e).toMatchObject({ w: 88, h: 40, cssW: 44, cssH: 20, page: 0 })
    expect(e.u1 - e.u0).toBeCloseTo(88 / 256)
    expect(a.pages[0].ctx.calls.filter((c) => c === 'fill:VH-049')).toHaveLength(1)
  })

  it('reports page uploads: full first, then only new regions', () => {
    const a = atlas()
    a.prepare(['A'])
    const uploads = []
    a.pages[0].texture = null
    a.flush((page, region) => { uploads.push(region); page.texture = {} })
    a.prepare(['A', 'B'])
    a.flush((page, region) => uploads.push(region))
    expect(uploads[0]).toBeNull()
    expect(uploads[1]).toMatchObject({ w: a.get('B').w, h: a.get('B').h })
    expect(uploads).toHaveLength(2)
  })

  it('compacts to the labels in use when pages are full', () => {
    // Each 4-char label is 32x20 (+1px spacing per side): a 70x70 page holds 2 x 3 = 6.
    const a = atlas({ maxPages: 1, pageSize: 70 })
    expect(a.prepare(['A001', 'A002', 'A003', 'A004', 'A005', 'A006'])).toBe(false)
    const versionBefore = a.version
    const inUse = ['A001', 'B001', 'B002', 'B003', 'B004', 'B005']
    expect(a.prepare(inUse)).toBe(true)
    expect(a.version).toBeGreaterThan(versionBefore)
    expect(a.get('A002')).toBeUndefined()
    for (const t of inUse) expect(a.get(t)).toBeDefined()
  })

  it('drops entries when DPR or style changes', () => {
    const a = atlas()
    a.prepare(['A'])
    a.setDpr(2)
    expect(a.get('A')).toBeUndefined()
    a.prepare(['A'])
    a.setStyle({ color: 'red' })
    expect(a.get('A')).toBeUndefined()
  })
})
