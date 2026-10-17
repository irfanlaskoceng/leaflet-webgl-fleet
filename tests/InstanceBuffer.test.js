import { describe, expect, it } from 'vitest'
import { InstanceBuffer, SPRITE_DYNAMIC_STRIDE, SPRITE_STATIC_STRIDE } from '../src/webgl/InstanceBuffer.js'

const marker = (id, icon, wx = 0.5, wy = 0.5) => ({
  id, icon, wx, wy, size: [20, 30], heading: 90, color: [1, 1, 1, 1], anchor: [0.5, 0.5],
})
const fleet = (n, icon = 'car') => Array.from({ length: n }, (_, i) => marker(`${icon}${i}`, icon))

describe('InstanceBuffer', () => {
  it('groups instances contiguously by key', () => {
    const buf = new InstanceBuffer()
    buf.rebuild([marker('a', 'car'), marker('b', 'truck'), marker('c', 'car')], 0, 0, 1)
    expect(buf.count).toBe(3)
    expect(buf.batches).toMatchObject([
      { key: 'car', start: 0, count: 2 },
      { key: 'truck', start: 2, count: 1 },
    ])
  })

  it('skips items whose group key is null', () => {
    const buf = new InstanceBuffer()
    const missing = marker('b', 'missing')
    buf.rebuild([marker('a', 'car'), missing], 0, 0, 1, (m) => (m.icon === 'car' ? m.icon : null))
    expect(buf.size).toBe(1)
    expect(buf.has(missing)).toBe(false)
  })

  it('tracks items by identity and ignores stale slot indices', () => {
    const buf = new InstanceBuffer()
    const a = marker('a', 'car')
    buf.rebuild([a], 0, 0, 1)
    expect(buf.slotOf(a)).toBe(0)
    expect(buf.has({ ...a })).toBe(false) // same id and slot index, different object
    buf.rebuild([marker('b', 'car')], 0, 0, 1)
    expect(buf.has(a)).toBe(false) // a's stored slot is stale now
    expect([...buf.items()].map((m) => m.id)).toEqual(['b'])
  })

  it('stores positions relative to the origin with sub-pixel precision at high zoom', () => {
    const buf = new InstanceBuffer()
    const scale = 256 * 2 ** 19 // zoom 19
    const origin = 0.8
    const target = origin + 100.25 / scale // 100.25 px away
    buf.rebuild([marker('a', 'car', target, origin)], origin, origin, scale)
    expect(buf.data[0]).toBeCloseTo(100.25, 2)
    expect(buf.data[1]).toBeCloseTo(0, 5)
  })

  it('updates a single slot and reports only that dirty range', () => {
    const buf = new InstanceBuffer()
    const [a, b, c] = fleet(3)
    buf.rebuild([a, b, c], 0, 0, 1)
    expect(buf.takeDirtyRanges()).toEqual([{ start: 0, end: 3 }])
    expect(buf.takeDirtyRanges()).toEqual([])

    b.heading = 180
    expect(buf.update(b)).toBe(true)
    b.heading = 181
    expect(buf.update(b)).toBe(true)
    expect(buf.data[1 * SPRITE_DYNAMIC_STRIDE + 2]).toBe(181)
    expect(buf.takeDirtyRanges()).toEqual([{ start: 1, end: 2 }])
    expect(buf.update(marker('unknown', 'car'))).toBe(false)
  })

  it('coalesces nearby dirty slots and keeps distant ones separate', () => {
    const buf = new InstanceBuffer()
    const items = fleet(500)
    buf.rebuild(items, 0, 0, 1)
    buf.takeDirtyRanges()
    for (const i of [400, 3, 10, 401]) buf.update(items[i])
    expect(buf.takeDirtyRanges()).toEqual([{ start: 3, end: 11 }, { start: 400, end: 402 }])
  })

  it('falls back to one covering range when there are too many ranges', () => {
    const buf = new InstanceBuffer()
    const items = fleet(10000)
    buf.rebuild(items, 0, 0, 1)
    buf.takeDirtyRanges()
    for (let i = 0; i < 100; i++) buf.update(items[i * 100])
    expect(buf.takeDirtyRanges()).toEqual([{ start: 0, end: 9901 }])
  })

  it('grows capacity geometrically', () => {
    const buf = new InstanceBuffer({ initialCapacity: 16 })
    buf.rebuild(fleet(40), 0, 0, 1)
    expect(buf.capacity).toBe(64)
    expect(buf.count).toBe(40)
  })

  it('supports a custom stride and writer', () => {
    const buf = new InstanceBuffer({ stride: 2, write: (d, i, m) => { d[i] = m.v; d[i + 1] = m.v * 2 } })
    buf.rebuild([{ id: 'a', v: 3 }], 0, 0, 1, () => 'k')
    expect(Array.from(buf.data.slice(0, 2))).toEqual([3, 6])
  })

  it('keeps separate slots per buffer via slotKey', () => {
    const a = marker('a', 'car')
    const sprites = new InstanceBuffer({ slotKey: '_s' })
    const labels = new InstanceBuffer({ slotKey: '_l', stride: 1, write: () => {} })
    sprites.rebuild([marker('x', 'car'), a], 0, 0, 1)
    labels.rebuild([a], 0, 0, 1, () => 'p')
    expect(sprites.slotOf(a)).toBe(1)
    expect(labels.slotOf(a)).toBe(0)
  })
})

describe('InstanceBuffer slots with slack', () => {
  it('reserves slack per batch and inserts without a rebuild', () => {
    const buf = new InstanceBuffer({ slack: 0.25 })
    buf.rebuild([...fleet(8, 'car'), ...fleet(4, 'truck')], 0, 0, 1)
    const [car, truck] = buf.batches
    expect(car).toMatchObject({ start: 0, count: 8, capacity: 8 + 2 + 8 })
    expect(truck.start).toBe(car.capacity)
    expect(buf.count).toBe(car.capacity + truck.capacity)
    buf.takeDirtyRanges()

    const added = marker('new', 'truck')
    expect(buf.insert(added, 'truck')).toBe(true)
    expect(buf.slotOf(added)).toBe(truck.start + 4)
    expect(truck.count).toBe(5)
    expect(buf.takeDirtyRanges()).toEqual([{ start: truck.start + 4, end: truck.start + 5 }])
  })

  it('refuses inserts for unknown keys or full batches', () => {
    const buf = new InstanceBuffer({ slack: 0 })
    buf.rebuild(fleet(2), 0, 0, 1)
    expect(buf.insert(marker('x', 'car'), 'car')).toBe(false)
    expect(buf.insert(marker('y', 'bus'), 'bus')).toBe(false)
  })

  it('zeroes removed slots and reuses the hole', () => {
    const buf = new InstanceBuffer({ slack: 0 })
    const items = fleet(3)
    buf.rebuild(items, 0, 0, 1)
    const slot = buf.slotOf(items[1])
    expect(buf.remove(items[1])).toBe(true)
    expect(buf.has(items[1])).toBe(false)
    const stat = buf.streams[1].data
    expect(Array.from(stat.slice(slot * SPRITE_STATIC_STRIDE, (slot + 1) * SPRITE_STATIC_STRIDE)).every((v) => v === 0)).toBe(true)
    expect(buf.holeRatio).toBeCloseTo(1 / 3)
    expect([...buf.items()]).toEqual([items[0], items[2]])
    const again = marker('again', 'car')
    expect(buf.insert(again, 'car')).toBe(true)
    expect(buf.slotOf(again)).toBe(slot)
    expect(buf.holeRatio).toBe(0)
    expect(buf.remove(marker('missing', 'car'))).toBe(false)
  })
})

describe('InstanceBuffer visual epsilon', () => {
  // Skip when x moved < 0.5 px (data is compared with what was last written).
  const unchanged = (d, i, m, buf) => Math.abs(d[i] - (m.wx - buf.originX) * buf.scale) < 0.5

  it('skips sub-threshold changes without accumulating error', () => {
    const buf = new InstanceBuffer({ unchanged })
    const a = marker('a', 'car', 0)
    buf.rebuild([a], 0, 0, 1)
    buf.takeDirtyRanges()
    a.wx = 0.3
    buf.update(a)
    expect(buf.takeDirtyRanges()).toEqual([])
    expect(buf.data[0]).toBe(0)
    a.wx = 0.6 // 0.6 px from the stored value -> written
    buf.update(a)
    expect(buf.takeDirtyRanges()).toEqual([{ start: 0, end: 1 }])
    expect(buf.data[0]).toBeCloseTo(0.6)
  })
})

describe('InstanceBuffer sprite streams', () => {
  it('marks only the dynamic stream for moves and only the static one for style changes', () => {
    const buf = new InstanceBuffer()
    const a = marker('a', 'car')
    buf.rebuild([a], 0, 0, 1)
    buf.takeDirtyRanges(0)
    buf.takeDirtyRanges(1)
    a.wx = 0.6
    a.heading = 120
    buf.update(a)
    expect(buf.takeDirtyRanges(0)).toEqual([{ start: 0, end: 1 }])
    expect(buf.takeDirtyRanges(1)).toEqual([])
    a.color = [1, 0, 0, 1]
    buf.update(a)
    expect(buf.takeDirtyRanges(0)).toEqual([{ start: 0, end: 1 }]) // no epsilon configured
    expect(buf.takeDirtyRanges(1)).toEqual([{ start: 0, end: 1 }])
    expect(buf.streams[1].data[3]).toBe(0) // green channel
  })
})
