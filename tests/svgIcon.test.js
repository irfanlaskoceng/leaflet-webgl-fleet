import { describe, expect, it } from 'vitest'
import { isSvgUrl, loadSvgText, parseLength, parseViewBox, svgRasterSize } from '../src/webgl/svgIcon.js'

describe('isSvgUrl', () => {
  it.each([
    ['/icons/bus.svg', true],
    ['/icons/BUS.SVG?v=2', true],
    ['https://cdn.example.com/a.svg#icon', true],
    ['data:image/svg+xml;utf8,%3Csvg%3E', true],
    ['data:image/svg+xml;base64,PHN2Zz4=', true],
    ['/icons/car.png', false],
    ['/icons/svg/car.png', false],
    ['data:image/png;base64,AAAA', false],
    [undefined, false],
  ])('%s -> %s', (url, expected) => {
    expect(isSvgUrl(url)).toBe(expected)
  })
})

describe('parseLength / parseViewBox', () => {
  it('accepts unitless and px lengths only', () => {
    expect(parseLength('24')).toBe(24)
    expect(parseLength(' 40px ')).toBe(40)
    expect(parseLength('1.5e1')).toBe(15)
    expect(parseLength('100%')).toBeNull()
    expect(parseLength('2em')).toBeNull()
    expect(parseLength('0')).toBeNull()
    expect(parseLength(null)).toBeNull()
  })

  it('parses space or comma separated viewBox values', () => {
    expect(parseViewBox('0 0 24 40')).toEqual({ x: 0, y: 0, width: 24, height: 40 })
    expect(parseViewBox('-5,-5, 10,20')).toEqual({ x: -5, y: -5, width: 10, height: 20 })
    expect(parseViewBox('0 0 0 10')).toBeNull()
    expect(parseViewBox('0 0 10')).toBeNull()
  })
})

describe('svgRasterSize', () => {
  it('uses width/height when both are absolute', () => {
    expect(svgRasterSize({ width: '24', height: '40', viewBox: '0 0 100 100' }, 128)).toEqual({ width: 77, height: 128 })
  })

  it('falls back to the viewBox aspect when width/height are missing', () => {
    expect(svgRasterSize({ viewBox: '0 0 24 40' }, 128)).toEqual({ width: 77, height: 128 })
    expect(svgRasterSize({ viewBox: '0 0 40 20' }, 128)).toEqual({ width: 128, height: 64 })
    expect(svgRasterSize({ width: '100%', height: '100%', viewBox: '0 0 30 30' }, 64)).toEqual({ width: 64, height: 64 })
  })

  it('is square when nothing describes the size', () => {
    expect(svgRasterSize({}, 96)).toEqual({ width: 96, height: 96 })
  })

  it('never returns a zero dimension', () => {
    expect(svgRasterSize({ viewBox: '0 0 1000 1' }, 128)).toEqual({ width: 128, height: 1 })
  })
})

describe('loadSvgText', () => {
  it('decodes utf8 and base64 data URLs', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    expect(await loadSvgText(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`)).toBe(svg)
    expect(await loadSvgText(`data:image/svg+xml;base64,${btoa(svg)}`)).toBe(svg)
  })
})
