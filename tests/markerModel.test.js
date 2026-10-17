import { describe, expect, it } from 'vitest'
import { labelText, mergeMarkerChanges, normalizeMarker, toPublicMarker } from '../src/webgl/markerModel.js'

const defaults = { defaultIcon: '/icons/car.png', defaultSize: [26, 42] }

describe('normalizeMarker', () => {
  it('applies defaults and normalizes heading', () => {
    const m = normalizeMarker({ id: 'a', lat: -6.2, lng: 106.8, heading: -90 }, defaults)
    expect(m).toEqual({
      id: 'a', lat: -6.2, lng: 106.8, heading: 270, icon: '/icons/car.png',
      size: [26, 42], color: [1, 1, 1, 1], anchor: [0.5, 0.5],
      name: undefined, label: undefined, labelPriority: 0,
    })
  })

  it('accepts latlng object/array, rotation, iconUrl and numeric size', () => {
    const fromObject = normalizeMarker({ id: 'a', latlng: { lat: 1, lng: 2 }, rotation: 400, iconUrl: '/t.png', size: 30 })
    expect(fromObject).toMatchObject({ lat: 1, lng: 2, heading: 40, icon: '/t.png', size: [30, 30] })
    expect(normalizeMarker({ id: 'b', latlng: [3, 4] })).toMatchObject({ lat: 3, lng: 4 })
  })

  it('clamps color and anchor', () => {
    const m = normalizeMarker({ id: 'a', lat: 0, lng: 0, color: [2, -1, 0.5], anchor: [1.5, -0.2] })
    expect(m.color).toEqual([1, 0, 0.5, 1])
    expect(m.anchor).toEqual([1, 0])
  })

  it('generates an id when missing', () => {
    expect(normalizeMarker({ lat: 0, lng: 0 }).id).toMatch(/^vehicle-/)
  })

  it.each([
    [{ lat: 'x', lng: 0 }, TypeError],
    [{ lat: 91, lng: 0 }, RangeError],
    [{ lat: 0, lng: 0, size: [0, 10] }, TypeError],
    [{ lat: 0, lng: 0, heading: 'north' }, TypeError],
    [{ lat: 0, lng: 0, color: '#fff' }, TypeError],
    [{ lat: 0, lng: 0, anchor: [0.5] }, TypeError],
  ])('rejects invalid input %j', (input, ErrorType) => {
    expect(() => normalizeMarker({ id: 'bad', ...input })).toThrow(ErrorType)
  })
})

describe('mergeMarkerChanges', () => {
  const current = normalizeMarker({ id: 'a', lat: 1, lng: 2, heading: 10, icon: '/car.png' })

  it('lets aliases override stored canonical fields', () => {
    const merged = normalizeMarker(mergeMarkerChanges(current, { latlng: [5, 6], rotation: 90, iconUrl: '/truck.png' }, 'a'))
    expect(merged).toMatchObject({ lat: 5, lng: 6, heading: 90, icon: '/truck.png' })
  })

  it('prefers canonical fields when both are given', () => {
    const merged = normalizeMarker(mergeMarkerChanges(current, { lat: 7, lng: 8, latlng: [5, 6], heading: 1, rotation: 2 }, 'a'))
    expect(merged).toMatchObject({ lat: 7, lng: 8, heading: 1 })
  })

  it('keeps untouched fields and forces the id', () => {
    const merged = normalizeMarker(mergeMarkerChanges(current, { heading: 45, id: 'other' }, 'a'))
    expect(merged).toMatchObject({ id: 'a', lat: 1, lng: 2, heading: 45, icon: '/car.png' })
  })
})

describe('toPublicMarker', () => {
  it('drops internal fields and clones arrays', () => {
    const internal = { ...normalizeMarker({ id: 'a', lat: 1, lng: 2 }), wx: 0.5, wy: 0.5 }
    const pub = toPublicMarker(internal)
    expect(pub).not.toHaveProperty('wx')
    pub.size[0] = 999
    expect(internal.size[0]).not.toBe(999)
  })
})

describe('labelText', () => {
  const make = (input) => normalizeMarker({ id: 'VH-049', lat: 0, lng: 0, ...input })

  it('uses the name when present, else the id', () => {
    expect(labelText(make({ name: 'Truck 049' }))).toBe('Truck 049')
    expect(labelText(make({}))).toBe('VH-049')
    expect(labelText(make({ name: '' }))).toBe('VH-049')
  })

  it('lets an explicit label override the name, and false hides it', () => {
    expect(labelText(make({ name: 'Truck 049', label: 'B 1234 XY' }))).toBe('B 1234 XY')
    expect(labelText(make({ name: 'Truck 049', label: false }))).toBeNull()
  })

  it('follows name updates unless an explicit label was set', () => {
    const current = make({})
    const renamed = normalizeMarker(mergeMarkerChanges(current, { name: 'Truck 049' }, 'VH-049'))
    expect(labelText(renamed)).toBe('Truck 049')
    const hidden = normalizeMarker(mergeMarkerChanges(renamed, { label: false }, 'VH-049'))
    expect(labelText(hidden)).toBeNull()
    const restored = normalizeMarker(mergeMarkerChanges(hidden, { label: null }, 'VH-049'))
    expect(labelText(restored)).toBe('Truck 049')
  })

  it('rejects an invalid labelPriority', () => {
    expect(() => make({ labelPriority: 'high' })).toThrow(TypeError)
  })
})
