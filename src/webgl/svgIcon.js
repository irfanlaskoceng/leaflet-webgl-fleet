// SVG icons for WebGL: an SVG must be rasterized before it can be a texture.
//
// Loading an SVG straight into <img> and uploading it is unreliable: without
// width/height attributes browsers pick an arbitrary intrinsic size (or 0x0),
// which can upload garbage or fail texImage2D, and a small intrinsic size gives
// a blurry texture. Instead we read the SVG source, set explicit width/height at
// the target raster size (keeping the aspect ratio from viewBox/attributes),
// and draw it onto a canvas that becomes the texture.

const DEFAULT_RASTER_SIZE = 128

export function isSvgUrl(url) {
  if (typeof url !== 'string') return false
  if (/^data:image\/svg\+xml[;,]/i.test(url)) return true
  const path = url.split(/[?#]/)[0]
  return /\.svg$/i.test(path)
}

// Parses an SVG length attribute into px. Only unitless and "px" values are
// absolute; percentages and font-relative units return null.
export function parseLength(value) {
  if (value == null) return null
  const match = /^\s*([0-9]*\.?[0-9]+(?:e[-+]?[0-9]+)?)\s*(px)?\s*$/i.exec(String(value))
  if (!match) return null
  const n = Number(match[1])
  return n > 0 ? n : null
}

export function parseViewBox(value) {
  if (value == null) return null
  const parts = String(value).trim().split(/[\s,]+/).map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)) || parts[2] <= 0 || parts[3] <= 0) return null
  return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] }
}

// Raster size whose longer side is `target` px, keeping the SVG's aspect ratio
// (explicit width+height first, then viewBox, otherwise square).
export function svgRasterSize({ width, height, viewBox } = {}, target = DEFAULT_RASTER_SIZE) {
  const w = parseLength(width)
  const h = parseLength(height)
  const vb = parseViewBox(viewBox)
  let aspect = 1 // width / height
  if (w && h) aspect = w / h
  else if (vb) aspect = vb.width / vb.height
  const longSide = Math.max(1, Math.round(target))
  return aspect >= 1
    ? { width: longSide, height: Math.max(1, Math.round(longSide / aspect)) }
    : { width: Math.max(1, Math.round(longSide * aspect)), height: longSide }
}

export async function loadSvgText(url) {
  if (/^data:/i.test(url)) {
    const comma = url.indexOf(',')
    if (comma < 0) throw new Error('Data URL SVG tidak valid.')
    const meta = url.slice(5, comma)
    const data = url.slice(comma + 1)
    return /;base64/i.test(meta) ? atob(data) : decodeURIComponent(data)
  }
  const response = await fetch(url, { mode: 'cors', credentials: 'same-origin' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.text()
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('SVG gagal dirender oleh browser.'))
    image.src = src
  })
}

// Returns a canvas with the SVG drawn at `target` px on its longer side.
export async function rasterizeSvg(url, target = DEFAULT_RASTER_SIZE) {
  const text = await loadSvgText(url)
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
  const svg = doc.documentElement
  if (!svg || svg.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) {
    throw new Error('File SVG tidak valid.')
  }

  const width = svg.getAttribute('width')
  const height = svg.getAttribute('height')
  const size = svgRasterSize({ width, height, viewBox: svg.getAttribute('viewBox') }, target)
  // Without a viewBox, changing width/height would crop instead of scale.
  if (!svg.hasAttribute('viewBox')) {
    const w = parseLength(width)
    const h = parseLength(height)
    if (w && h) svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  }
  svg.setAttribute('width', String(size.width))
  svg.setAttribute('height', String(size.height))

  const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' })
  const blobUrl = URL.createObjectURL(blob)
  try {
    const image = await loadImage(blobUrl)
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    canvas.getContext('2d').drawImage(image, 0, 0, size.width, size.height)
    return canvas
  } finally {
    URL.revokeObjectURL(blobUrl)
  }
}
