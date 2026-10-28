// Binary wire format for history responses ("FLH1"), shared by the backend
// contract (docs/history-api.md), the HTTP source and the dev mock server.
//
// One response = the columnar chunk the playback uses (see syntheticSource.js):
// GPS points of `vehicleCount` vehicles in [from, to), grouped by vehicle and
// sorted by time, plus each vehicle's last point before `from` ("prev") and
// first point at or after `to` ("next"), so a chunk can be interpolated on its
// own across a signal gap in either direction.
//
// Layout (little-endian). Arrays are ordered by element size so every array
// starts aligned and can be read as a typed-array view without copying:
//   header (32 bytes):
//     0  magic 'FLH1'      4  u16 version (2)   6 u16 flags (0)
//     8  u32 vehicleCount  12 u32 pointCount
//     16 f64 from (ms)     24 f64 to (ms)
//   f64 ts[pointCount]   f64 prevTs[vehicleCount] (NaN = no earlier point)
//                        f64 nextTs[vehicleCount] (NaN = no later point)
//   u32 offsets[vehicleCount+1]
//   i32 lat[pointCount]  i32 lng[pointCount]      (degrees × 1e7)
//   i32 prevLat, prevLng, nextLat, nextLng        [vehicleCount] each
//   u16 heading[pointCount] u16 speed[pointCount] (deg × 100, km/h × 100)
//   u16 prevHeading, prevSpeed, nextHeading, nextSpeed  [vehicleCount] each
// UNKNOWN (0xFFFF) in heading/speed = not reported by the device; the decoder
// derives it from the movement (fillUnknown).

export const MAGIC = 'FLH1'
export const VERSION = 2
export const HEADER_BYTES = 32
export const UNKNOWN = 0xffff
export const COORD_SCALE = 1e7
export const HEADING_SCALE = 100
export const SPEED_SCALE = 100

// Sanity limits: a response beyond these is rejected rather than allocated.
const MAX_VEHICLES = 1_000_000
const MAX_POINTS = 100_000_000

function layout(n, N) {
  const sections = [
    ['ts', Float64Array, N], ['prevTs', Float64Array, n], ['nextTs', Float64Array, n],
    ['offsets', Uint32Array, n + 1],
    ['lat', Int32Array, N], ['lng', Int32Array, N],
    ['prevLat', Int32Array, n], ['prevLng', Int32Array, n], ['nextLat', Int32Array, n], ['nextLng', Int32Array, n],
    ['heading', Uint16Array, N], ['speed', Uint16Array, N],
    ['prevHeading', Uint16Array, n], ['prevSpeed', Uint16Array, n], ['nextHeading', Uint16Array, n], ['nextSpeed', Uint16Array, n],
  ]
  let offset = HEADER_BYTES
  const out = []
  for (const [name, Type, length] of sections) {
    // Pad so each array starts aligned to its element size.
    offset = Math.ceil(offset / Type.BYTES_PER_ELEMENT) * Type.BYTES_PER_ELEMENT
    out.push({ name, Type, length, offset })
    offset += length * Type.BYTES_PER_ELEMENT
  }
  return { sections: out, byteLength: offset }
}

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

// chunk: { start, end, vehicleCount, offsets, ts, lat, lng, heading, speed,
//          prev: { ts, lat, lng, heading, speed }, next: { ts, lat, lng, heading, speed } }
export function encodeHistory(chunk) {
  if (!littleEndian) throw new Error('encodeHistory membutuhkan platform little-endian.')
  const n = chunk.vehicleCount
  const N = chunk.offsets[n]
  const { sections, byteLength } = layout(n, N)
  const buffer = new ArrayBuffer(byteLength)
  const view = new DataView(buffer)
  for (let i = 0; i < 4; i++) view.setUint8(i, MAGIC.charCodeAt(i))
  view.setUint16(4, VERSION, true)
  view.setUint16(6, 0, true)
  view.setUint32(8, n, true)
  view.setUint32(12, N, true)
  view.setFloat64(16, chunk.start, true)
  view.setFloat64(24, chunk.end, true)
  const source = {
    ts: chunk.ts, prevTs: chunk.prev.ts, offsets: chunk.offsets,
    lat: chunk.lat, lng: chunk.lng, prevLat: chunk.prev.lat, prevLng: chunk.prev.lng,
    heading: chunk.heading, speed: chunk.speed, prevHeading: chunk.prev.heading, prevSpeed: chunk.prev.speed,
    nextTs: chunk.next.ts, nextLat: chunk.next.lat, nextLng: chunk.next.lng,
    nextHeading: chunk.next.heading, nextSpeed: chunk.next.speed,
  }
  for (const s of sections) new s.Type(buffer, s.offset, s.length).set(source[s.name].subarray(0, s.length))
  return buffer
}

// Parses and validates a response. Returns the playback chunk with typed-array
// views into `buffer` (no copy). Throws a descriptive Error for malformed data.
export function decodeHistory(buffer, { fill = true } = {}) {
  if (!littleEndian) throw new Error('decodeHistory membutuhkan platform little-endian.')
  if (!(buffer instanceof ArrayBuffer)) throw new TypeError('Respons history harus berupa ArrayBuffer.')
  const fail = (why) => { throw new Error(`Respons history tidak valid: ${why}.`) }
  if (buffer.byteLength < HEADER_BYTES) fail('terlalu pendek')
  const view = new DataView(buffer)
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))
  if (magic !== MAGIC) fail(`magic "${magic}" bukan ${MAGIC}`)
  const version = view.getUint16(4, true)
  if (version !== VERSION) fail(`versi ${version} tidak didukung (harus ${VERSION})`)
  const n = view.getUint32(8, true)
  const N = view.getUint32(12, true)
  const start = view.getFloat64(16, true)
  const end = view.getFloat64(24, true)
  if (n > MAX_VEHICLES || N > MAX_POINTS) fail('jumlah kendaraan/titik melebihi batas')
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) fail('rentang waktu salah')
  const { sections, byteLength } = layout(n, N)
  if (buffer.byteLength !== byteLength) fail(`ukuran ${buffer.byteLength} byte, seharusnya ${byteLength}`)
  const a = {}
  for (const s of sections) a[s.name] = new s.Type(buffer, s.offset, s.length)

  const { offsets, ts, lat, lng, heading, speed } = a
  if (offsets[0] !== 0 || offsets[n] !== N) fail('offsets tidak mencakup semua titik')
  for (let v = 0; v < n; v++) {
    if (offsets[v + 1] < offsets[v]) fail(`offsets kendaraan ${v} menurun`)
    for (let i = offsets[v]; i < offsets[v + 1]; i++) {
      if (!Number.isFinite(ts[i])) fail(`waktu titik ${i} bukan angka`)
      if (i > offsets[v] && ts[i] < ts[i - 1]) fail(`titik kendaraan ${v} tidak urut waktu`)
    }
    const p = a.prevTs[v]
    if (!Number.isNaN(p) && !(p < start)) fail(`prev kendaraan ${v} tidak sebelum "from"`)
    const q = a.nextTs[v]
    if (!Number.isNaN(q) && !(q >= end)) fail(`next kendaraan ${v} tidak pada/sesudah "to"`)
  }
  for (let i = 0; i < N; i++) {
    if (Math.abs(lat[i]) > 90 * COORD_SCALE || Math.abs(lng[i]) > 180 * COORD_SCALE) fail(`koordinat titik ${i} di luar jangkauan`)
    if (heading[i] !== UNKNOWN && heading[i] >= 360 * HEADING_SCALE) fail(`heading titik ${i} di luar 0-359.99`)
  }
  for (let v = 0; v < n; v++) {
    if (Number.isNaN(a.nextTs[v])) continue
    if (Math.abs(a.nextLat[v]) > 90 * COORD_SCALE || Math.abs(a.nextLng[v]) > 180 * COORD_SCALE) fail(`koordinat next kendaraan ${v} di luar jangkauan`)
    if (a.nextHeading[v] !== UNKNOWN && a.nextHeading[v] >= 360 * HEADING_SCALE) fail(`heading next kendaraan ${v} di luar 0-359.99`)
  }
  const chunk = {
    start, end, vehicleCount: n, offsets, ts, lat, lng, heading, speed,
    prev: { ts: a.prevTs, lat: a.prevLat, lng: a.prevLng, heading: a.prevHeading, speed: a.prevSpeed },
    next: { ts: a.nextTs, lat: a.nextLat, lng: a.nextLng, heading: a.nextHeading, speed: a.nextSpeed },
  }
  if (fill) fillUnknown(chunk)
  return chunk
}

const METERS_PER_DEG = 111320
const MOVING_M = 2 // below this, movement is GPS noise: keep the previous heading

// Replaces UNKNOWN heading/speed (devices that do not report them) with values
// derived from the track: heading = bearing to the next point (previous one
// for the last), speed = distance / time. A vehicle that barely moved keeps its
// previous heading. Works in place.
export function fillUnknown(chunk) {
  const { offsets, ts, lat, lng, heading, speed, prev, next } = chunk
  for (let v = 0; v < chunk.vehicleCount; v++) {
    const a = offsets[v]
    const b = offsets[v + 1]
    let lastHeading = prev.heading[v] !== UNKNOWN && !Number.isNaN(prev.ts[v]) ? prev.heading[v] : 0
    for (let i = a; i < b; i++) {
      const j = i + 1 < b ? i + 1 : i - 1 // neighbor used for the derivation
      const forward = j > i
      let distance = 0
      let dt = 0
      let bearing = NaN
      if (j >= a && j !== i) {
        const from = forward ? i : j
        const to = forward ? j : i
        const cos = Math.cos((lat[from] / COORD_SCALE) * Math.PI / 180)
        const dn = ((lat[to] - lat[from]) / COORD_SCALE) * METERS_PER_DEG
        const de = ((lng[to] - lng[from]) / COORD_SCALE) * METERS_PER_DEG * cos
        distance = Math.hypot(dn, de)
        dt = Math.abs(ts[to] - ts[from]) / 1000
        if (distance >= MOVING_M) bearing = ((Math.atan2(de, dn) * 180 / Math.PI) + 360) % 360
      }
      if (heading[i] === UNKNOWN) {
        heading[i] = Number.isNaN(bearing) ? lastHeading : Math.round(bearing * HEADING_SCALE) % (360 * HEADING_SCALE)
      }
      lastHeading = heading[i]
      if (speed[i] === UNKNOWN) {
        speed[i] = dt > 0 && distance >= MOVING_M ? Math.min(UNKNOWN - 1, Math.round((distance / dt) * 3.6 * SPEED_SCALE)) : 0
      }
    }
    if (prev.heading[v] === UNKNOWN) prev.heading[v] = b > a ? heading[a] : 0
    if (prev.speed[v] === UNKNOWN) prev.speed[v] = 0
    fillNext(chunk, v, lastHeading)
  }
  return chunk
}

// `next` (first point after the chunk): derived from the movement since the
// vehicle's last point before it (the chunk's last point, else `prev`).
function fillNext({ offsets, ts, lat, lng, prev, next }, v, lastHeading) {
  if (next.heading[v] !== UNKNOWN && next.speed[v] !== UNKNOWN) return
  const b = offsets[v + 1]
  const from = b > offsets[v]
    ? { ts: ts[b - 1], lat: lat[b - 1], lng: lng[b - 1] }
    : { ts: prev.ts[v], lat: prev.lat[v], lng: prev.lng[v] }
  let distance = 0
  let dt = 0
  let bearing = NaN
  if (!Number.isNaN(next.ts[v]) && !Number.isNaN(from.ts)) {
    const cos = Math.cos((from.lat / COORD_SCALE) * Math.PI / 180)
    const dn = ((next.lat[v] - from.lat) / COORD_SCALE) * METERS_PER_DEG
    const de = ((next.lng[v] - from.lng) / COORD_SCALE) * METERS_PER_DEG * cos
    distance = Math.hypot(dn, de)
    dt = (next.ts[v] - from.ts) / 1000
    if (distance >= MOVING_M) bearing = ((Math.atan2(de, dn) * 180 / Math.PI) + 360) % 360
  }
  if (next.heading[v] === UNKNOWN) {
    next.heading[v] = Number.isNaN(bearing) ? lastHeading : Math.round(bearing * HEADING_SCALE) % (360 * HEADING_SCALE)
  }
  if (next.speed[v] === UNKNOWN) {
    next.speed[v] = dt > 0 && distance >= MOVING_M ? Math.min(UNKNOWN - 1, Math.round((distance / dt) * 3.6 * SPEED_SCALE)) : 0
  }
}
