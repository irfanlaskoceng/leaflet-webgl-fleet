import { describe, expect, it, vi } from 'vitest'
import { HEADER_BYTES, UNKNOWN, decodeHistory, encodeHistory } from '../src/playback/historyFormat.js'
import { createHttpSource, fetchVehicles } from '../src/playback/httpSource.js'
import { buildVehicleRoute } from '../src/playback/routeBuilder.js'
import { createSyntheticSource } from '../src/playback/syntheticSource.js'

const T0 = Date.UTC(2026, 9, 22, 1)
const MIN = 60 * 1000
const synthetic = createSyntheticSource({ vehicleCount: 12, seed: 5, startTime: T0, latencyMs: 0 })
const columns = ['offsets', 'ts', 'lat', 'lng', 'heading', 'speed']

function expectSameChunk(a, b) {
  expect(a.vehicleCount).toBe(b.vehicleCount)
  expect(a.start).toBe(b.start)
  expect(a.end).toBe(b.end)
  for (const c of columns) expect(Array.from(a[c])).toEqual(Array.from(b[c]))
  for (const c of ['ts', 'lat', 'lng', 'heading', 'speed']) {
    expect(Array.from(a.prev[c])).toEqual(Array.from(b.prev[c]))
    expect(Array.from(a.next[c])).toEqual(Array.from(b.next[c]))
  }
}

describe('FLH1 binary format', () => {
  const chunk = synthetic.generate(T0 + 10 * MIN, T0 + 15 * MIN)

  it('round-trips a chunk exactly', () => {
    expectSameChunk(decodeHistory(encodeHistory(chunk)), chunk)
  })

  it('round-trips vehicles without any earlier point (prev ts = NaN) and empty vehicles', () => {
    const first = synthetic.generate(T0, T0 + 1000)
    const decoded = decodeHistory(encodeHistory(first))
    expect(Number.isNaN(decoded.prev.ts[0])).toBe(true)
    expectSameChunk(decoded, first)
  })

  it('rejects malformed responses with a clear error', () => {
    const good = encodeHistory(chunk)
    const corrupt = (edit) => {
      const copy = good.slice(0)
      edit(new DataView(copy), copy)
      return copy
    }
    expect(() => decodeHistory(new ArrayBuffer(8))).toThrow(/terlalu pendek/)
    expect(() => decodeHistory(corrupt((v) => v.setUint8(0, 0x58)))).toThrow(/magic/)
    expect(() => decodeHistory(corrupt((v) => v.setUint16(4, 9, true)))).toThrow(/versi 9/)
    expect(() => decodeHistory(good.slice(0, good.byteLength - 2))).toThrow(/ukuran/)
    // First two points of vehicle 0 swapped in time.
    expect(() => decodeHistory(corrupt((v, buf) => {
      const ts = new Float64Array(buf, HEADER_BYTES, 2)
      ;[ts[0], ts[1]] = [ts[1], ts[0]]
    }))).toThrow(/tidak urut/)
    expect(() => decodeHistory(corrupt((v) => v.setUint32(8, 13, true)))).toThrow(/ukuran|offsets/)
    // next must be at or after "to".
    const n = chunk.vehicleCount
    const N = chunk.offsets[n]
    expect(() => decodeHistory(corrupt((v, buf) => {
      new Float64Array(buf, HEADER_BYTES + 8 * (N + n), n)[0] = chunk.end - 1
    }))).toThrow(/next kendaraan 0/)
  })

  it('writes version 2 and the documented size (32 + 20 N + 44 n + 4 bytes)', () => {
    const buf = encodeHistory(chunk)
    expect(new DataView(buf).getUint16(4, true)).toBe(2)
    expect(buf.byteLength).toBe(32 + 20 * chunk.offsets[chunk.vehicleCount] + 44 * chunk.vehicleCount + 4)
  })
})

describe('fillUnknown (devices without heading/speed)', () => {
  it('derives heading and speed from the movement', () => {
    const quiet = createSyntheticSource({ vehicleCount: 6, seed: 5, startTime: T0, latencyMs: 0, noiseM: 0 })
    const original = quiet.generate(T0 + 5 * MIN, T0 + 15 * MIN)
    const stripped = decodeHistory(encodeHistory(original), { fill: false })
    for (const c of [stripped, stripped.prev, stripped.next]) {
      c.heading.fill(UNKNOWN)
      c.speed.fill(UNKNOWN)
    }
    const filled = decodeHistory(encodeHistory(stripped)) // fill: true by default
    let compared = 0
    for (let v = 0; v < 6; v++) {
      for (let i = original.offsets[v]; i < original.offsets[v + 1] - 1; i++) {
        // Straight, moving stretches: the derived heading/speed match the device's.
        // (not the second a vehicle starts or stops, where it covers only part of a step).
        if (original.speed[i] === 0 || original.speed[i + 1] !== original.speed[i]) continue
        if (original.heading[i] !== original.heading[i + 1] || original.ts[i + 1] - original.ts[i] !== 1000) continue
        const diff = Math.abs(((filled.heading[i] - original.heading[i]) / 100 + 540) % 360 - 180)
        expect(diff).toBeLessThan(1)
        expect(Math.abs(filled.speed[i] - original.speed[i]) / 100).toBeLessThan(1.5)
        compared++
      }
    }
    expect(compared).toBeGreaterThan(1000)
    expect(Array.from(filled.heading).includes(UNKNOWN)).toBe(false)
    expect(Array.from(filled.next.heading).includes(UNKNOWN)).toBe(false)
    expect(Array.from(filled.next.speed).includes(UNKNOWN)).toBe(false)
  })
})

// A fetch() that answers like the API contract, from the synthetic generator.
function fakeApi({ status = 200, vehicleCount = 12 } = {}) {
  const ids = Array.from({ length: vehicleCount }, (_, i) => `V-${i}`)
  const calls = []
  const fetch = vi.fn(async (url, init) => {
    calls.push({ url, init })
    if (status !== 200) return new Response('{"error":"x"}', { status })
    const u = new URL(url, 'http://test')
    if (u.pathname === '/api/vehicles') return Response.json(ids.map((id) => ({ id, type: 'car' })))
    const from = Number(u.searchParams.get('from'))
    const to = Number(u.searchParams.get('to'))
    const track = u.pathname.match(/\/vehicles\/(.+)\/track$/)
    const chunk = track
      ? synthetic.generate(from, to, [ids.indexOf(decodeURIComponent(track[1]))])
      : synthetic.generate(from, to)
    return new Response(encodeHistory(chunk), { headers: { 'Content-Type': 'application/octet-stream' } })
  })
  return { fetch, calls, ids }
}

describe('createHttpSource', () => {
  it('fetches chunks that equal what the backend encoded, with auth headers', async () => {
    const api = fakeApi()
    const vehicles = await fetchVehicles({ baseUrl: '/api', fetch: api.fetch })
    const source = createHttpSource({
      baseUrl: '/api', vehicleIds: vehicles.map((v) => v.id), query: { fleet: 'f1' },
      headers: async () => ({ Authorization: 'Bearer test-token' }), fetch: api.fetch,
    })
    const chunk = await source.fetchChunk(T0 + 20 * MIN, T0 + 25 * MIN)
    expectSameChunk(chunk, synthetic.generate(T0 + 20 * MIN, T0 + 25 * MIN))
    const last = api.calls.at(-1)
    expect(last.url).toBe(`/api/history?fleet=f1&from=${T0 + 20 * MIN}&to=${T0 + 25 * MIN}`)
    expect(last.init.headers.Authorization).toBe('Bearer test-token') // header, never in the URL
  })

  it('builds the same exact route as from the synthetic source', async () => {
    const api = fakeApi()
    const source = createHttpSource({ baseUrl: '/api', vehicleIds: api.ids, fetch: api.fetch })
    const options = { start: T0, end: T0 + 30 * MIN, origin: { lat: -6.2146, lng: 106.8451 }, gapMs: 30000 }
    const viaHttp = await source.buildVehicleRoute(3, options)
    const direct = buildVehicleRoute(synthetic, 3, options)
    expect(viaHttp.stats.points).toBe(direct.stats.points)
    expect(viaHttp.stats.segments).toBe(direct.stats.segments)
    expect(viaHttp.stats.gaps).toBe(direct.stats.gaps)
    expect(Array.from(viaHttp.pointTimes)).toEqual(Array.from(direct.pointTimes))
    expect(api.calls.at(-1).url).toContain('/api/vehicles/V-3/track?')
  })

  it('reports HTTP errors and fleet-size mismatches', async () => {
    const failing = createHttpSource({ baseUrl: '/api', vehicleIds: ['a'], fetch: fakeApi({ status: 500 }).fetch })
    await expect(failing.fetchChunk(T0, T0 + MIN)).rejects.toThrow(/HTTP 500/)
    const mismatch = createHttpSource({ baseUrl: '/api', vehicleIds: ['a', 'b'], fetch: fakeApi().fetch })
    await expect(mismatch.fetchChunk(T0, T0 + MIN)).rejects.toThrow(/12 kendaraan, seharusnya 2/)
  })

  it('destroy() aborts requests in flight', async () => {
    let seen = null
    const fetch = (url, init) => new Promise((_, reject) => {
      seen = init.signal
      init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })
    const source = createHttpSource({ baseUrl: '/api', vehicleIds: ['a'], fetch })
    const pending = source.fetchChunk(T0, T0 + MIN)
    await Promise.resolve()
    await Promise.resolve()
    source.destroy()
    await expect(pending).rejects.toThrow(/Abort/)
    expect(seen.aborted).toBe(true)
  })
})
