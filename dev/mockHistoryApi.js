// Dev-only mock of the history API (docs/history-api.md), served by the Vite
// dev server (`npm run dev`) so the HTTP source can be tried without a backend.
// It is not part of `npm run build`: the plugin uses apply: 'serve'.
//
// Data comes from the synthetic generator. Mock-only parameters:
//   count      fleet size (stands in for a real fleet/group filter), default 100
//   noHeading  1 = report heading/speed as unknown (0xFFFF), like devices that do not send them
import { createSyntheticSource } from '../src/playback/syntheticSource.js'
import { UNKNOWN, encodeHistory } from '../src/playback/historyFormat.js'

const START = Date.UTC(2026, 9, 22, 1, 0, 0) // same day as the demo
const CENTER = [-6.2146, 106.8451]
const TYPES = ['car', 'truck', 'bus']
const MAX_COUNT = 10000
const MAX_RANGE_MS = 24 * 60 * 60 * 1000

export function mockHistoryApi({ base = '/api' } = {}) {
  const sources = new Map() // count -> synthetic source (deterministic)
  const sourceFor = (count) => {
    if (!sources.has(count)) {
      sources.set(count, createSyntheticSource({ vehicleCount: count, seed: 2026, center: CENTER, startTime: START, latencyMs: 0 }))
    }
    return sources.get(count)
  }
  const ids = (count) => Array.from({ length: count }, (_, i) => `PB-${String(i + 1).padStart(5, '0')}`)

  return {
    name: 'mock-history-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(base, (req, res) => {
        try {
          const u = new URL(req.url, 'http://mock')
          const count = clampInt(u.searchParams.get('count'), 100, 1, MAX_COUNT)
          if (u.pathname === '/vehicles') {
            return sendJson(res, ids(count).map((id, i) => ({ id, name: null, type: TYPES[i % TYPES.length] })))
          }
          const from = Number(u.searchParams.get('from'))
          const to = Number(u.searchParams.get('to'))
          if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > MAX_RANGE_MS) {
            return sendError(res, 400, 'from/to harus angka ms dengan from <= to (maks. 24 jam)')
          }
          const source = sourceFor(count)
          const noHeading = u.searchParams.get('noHeading') === '1'
          if (u.pathname === '/history') return sendBinary(res, encodeHistory(strip(source.generate(from, to), noHeading)))
          const track = u.pathname.match(/^\/vehicles\/([^/]+)\/track$/)
          if (track) {
            const index = ids(count).indexOf(decodeURIComponent(track[1]))
            if (index < 0) return sendError(res, 404, 'kendaraan tidak ditemukan')
            return sendBinary(res, encodeHistory(strip(source.generate(from, to, [index]), noHeading)))
          }
          return sendError(res, 404, 'endpoint tidak ada')
        } catch (error) {
          return sendError(res, 500, error.message)
        }
      })
    },
  }
}

function strip(chunk, noHeading) {
  if (noHeading) {
    chunk.heading.fill(UNKNOWN)
    chunk.speed.fill(UNKNOWN)
    for (const extra of [chunk.prev, chunk.next]) {
      extra.heading.fill(UNKNOWN)
      extra.speed.fill(UNKNOWN)
    }
  }
  return chunk
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value ?? '', 10)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

function sendBinary(res, buffer) {
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('Cache-Control', 'no-store')
  res.end(Buffer.from(buffer))
}

function sendJson(res, value) {
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(value))
}

function sendError(res, status, message) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ error: message }))
}
