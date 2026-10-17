import { describe, expect, it } from 'vitest'
import { SpatialGrid } from '../src/webgl/SpatialGrid.js'

const item = (id, lat, lng) => ({ id, lat, lng })
const ids = (items) => items.map((m) => m.id)

describe('SpatialGrid', () => {
  it('returns only items from cells intersecting the bounds', () => {
    const grid = new SpatialGrid(0.01)
    grid.insert(item('near', -6.2001, 106.8001))
    grid.insert(item('far', -7.5, 110.1))
    expect(ids(grid.query(-6.21, 106.79, -6.19, 106.81))).toEqual(['near'])
  })

  it('handles negative coordinates and cell edges', () => {
    const grid = new SpatialGrid(1)
    grid.insert(item('a', -0.5, -0.5))
    grid.insert(item('b', 0, 0))
    expect(ids(grid.query(-0.9, -0.9, -0.1, -0.1))).toEqual(['a'])
    expect(ids(grid.query(0, 0, 0.5, 0.5))).toEqual(['b'])
  })

  it('moves mutated items and removes them', () => {
    const grid = new SpatialGrid(0.01)
    const a = item('a', 0.001, 0.001)
    grid.insert(a)
    a.lat = 0.5
    a.lng = 0.5
    grid.move(a)
    expect(grid.query(0, 0, 0.005, 0.005)).toEqual([])
    expect(grid.query(0.49, 0.49, 0.51, 0.51)).toEqual([a])
    expect(grid.remove('a')).toBe(true)
    expect(grid.remove('a')).toBe(false)
    expect(grid.size).toBe(0)
  })

  it('replaces the stored object when an id is moved with a new object', () => {
    const grid = new SpatialGrid(0.01)
    grid.insert(item('a', 0, 0))
    const replacement = item('a', 0, 0)
    grid.move(replacement)
    expect(grid.query(-0.001, -0.001, 0.001, 0.001)).toEqual([replacement])
    expect(grid.size).toBe(1)
  })

  it('returns null when the bounds span too many cells', () => {
    const grid = new SpatialGrid(0.01, 100)
    expect(grid.query(-10, -10, 10, 10)).toBeNull()
  })

  it('gives distinct keys for cells that would collide in a naive encoding', () => {
    const grid = new SpatialGrid(0.0002)
    const keys = new Set([
      grid.keyFor(0, 179.9999), grid.keyFor(0, -180), grid.keyFor(0.0002, -180), grid.keyFor(-89.9, 179.9),
    ])
    expect(keys.size).toBe(4)
  })

  it('rejects cell sizes that break the numeric key encoding', () => {
    expect(() => new SpatialGrid(0.00001)).toThrow(RangeError)
  })
})
