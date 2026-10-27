// History source backed by a real HTTP API (contract: docs/history-api.md).
// Same interface as createSyntheticSource(), so PlaybackEngine works unchanged:
//   vehicleCount, fetchChunk(start, end, signal), buildVehicleRoute(index, options), destroy()
//
// Responses use the binary FLH1 format (historyFormat.js): decoding is a
// handful of typed-array views over the response, so it is cheap enough for
// the main thread; validation rejects malformed data with a clear error.
import { COORD_SCALE, decodeHistory } from './historyFormat.js'
import { buildRouteFromTrack } from './routeBuilder.js'

// GET {baseUrl}/vehicles → [{ id, name?, type? }] in the order the history
// responses use. `query` adds parameters (e.g. { fleet: 'jakarta-1' }).
export async function fetchVehicles({ baseUrl, query = {}, headers, fetch: fetchImpl = globalThis.fetch, signal } = {}) {
  const response = await fetchImpl(url(baseUrl, '/vehicles', query), {
    headers: { Accept: 'application/json', ...(await resolveHeaders(headers)) },
    credentials: 'same-origin',
    signal,
  })
  if (!response.ok) throw new Error(`Gagal memuat daftar kendaraan (HTTP ${response.status}).`)
  const list = await response.json()
  if (!Array.isArray(list) || list.some((v) => typeof v?.id !== 'string' || !v.id)) {
    throw new Error('Daftar kendaraan tidak valid: harus array { id, name?, type? }.')
  }
  return list
}

export function createHttpSource({
  baseUrl, // e.g. '/api' or 'https://api.example.com/v1'
  vehicleIds, // ids in the order of GET /vehicles (index = position)
  query = {}, // extra parameters on every request (fleet/group filter, …)
  headers = null, // object, or (async) function returning one, e.g. () => ({ Authorization: `Bearer ${token}` })
  fetch: fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof baseUrl !== 'string' || !baseUrl) throw new TypeError('createHttpSource: baseUrl wajib diisi.')
  if (!Array.isArray(vehicleIds)) throw new TypeError('createHttpSource: vehicleIds wajib berupa array id.')
  const lifetime = new AbortController() // destroy() cancels everything in flight

  async function getBinary(path, params, signal) {
    const combined = combineSignals(signal, lifetime.signal)
    const response = await fetchImpl(url(baseUrl, path, { ...query, ...params }), {
      headers: { Accept: 'application/octet-stream', ...(await resolveHeaders(headers)) },
      credentials: 'same-origin',
      signal: combined,
    })
    if (!response.ok) throw new Error(`Gagal memuat history (HTTP ${response.status}) dari ${path}.`)
    return decodeHistory(await response.arrayBuffer())
  }

  return {
    vehicleCount: vehicleIds.length,

    // GET {baseUrl}/history?from&to → every vehicle's points in [from, to).
    async fetchChunk(start, end, signal) {
      const chunk = await getBinary('/history', { from: start, to: end }, signal)
      if (chunk.vehicleCount !== vehicleIds.length) {
        throw new Error(`Respons history berisi ${chunk.vehicleCount} kendaraan, seharusnya ${vehicleIds.length}.`)
      }
      return chunk
    },

    // GET {baseUrl}/vehicles/{id}/track?from&to → one vehicle's points (same format,
    // vehicleCount 1), drawn as its exact route.
    async buildVehicleRoute(index, { start, end, origin, gapMs } = {}) {
      const id = vehicleIds[index]
      if (id == null) throw new RangeError(`Kendaraan index ${index} tidak ada.`)
      const startedAt = Date.now()
      const track = await getBinary(`/vehicles/${encodeURIComponent(id)}/track`, { from: start, to: end })
      if (track.vehicleCount !== 1) throw new Error(`Respons track berisi ${track.vehicleCount} kendaraan, seharusnya 1.`)
      const count = track.offsets[1]
      const lat = new Float64Array(count)
      const lng = new Float64Array(count)
      for (let i = 0; i < count; i++) {
        lat[i] = track.lat[i] / COORD_SCALE
        lng[i] = track.lng[i] / COORD_SCALE
      }
      return buildRouteFromTrack(index, { lat, lng, ts: track.ts, count }, { start, end, origin, gapMs, startedAt })
    },

    destroy() {
      lifetime.abort()
    },
  }
}

function url(baseUrl, path, params) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value != null) search.set(key, String(value))
  const qs = search.toString()
  return `${baseUrl.replace(/\/+$/, '')}${path}${qs ? `?${qs}` : ''}`
}

async function resolveHeaders(headers) {
  const value = typeof headers === 'function' ? await headers() : headers
  return value ?? {}
}

// Aborts when either signal aborts.
function combineSignals(a, b) {
  if (!a) return b
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([a, b])
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (a.aborted || b.aborted) abort()
  a.addEventListener('abort', abort, { once: true })
  b.addEventListener('abort', abort, { once: true })
  return controller.signal
}
