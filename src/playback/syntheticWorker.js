// Web Worker: builds history chunks off the main thread. With a real backend this
// is where a binary response would be fetched and decoded.
import { createSyntheticSource } from './syntheticSource.js'
import { buildRoutes, buildVehicleRoute } from './routeBuilder.js'

let source = null

self.onmessage = ({ data }) => {
  if (data.type === 'init') {
    source = createSyntheticSource({ ...data.options, latencyMs: 0 })
    return
  }
  if (data.type === 'routes' || data.type === 'vehicleRoute') {
    try {
      const routes = data.type === 'vehicleRoute'
        ? buildVehicleRoute(source, data.vehicle, data.options)
        : buildRoutes(source, data.options)
      const buffers = [routes.segments.buffer, ...routes.levels.flatMap((l) => [l.tiles.start.buffer, l.tiles.count.buffer, l.tiles.bounds.buffer])]
      if (routes.pointTimes) buffers.push(routes.pointTimes.buffer)
      self.postMessage({ id: data.id, routes }, buffers)
    } catch (error) {
      self.postMessage({ id: data.id, error: error.message })
    }
    return
  }
  if (data.type === 'chunk') {
    try {
      const chunk = source.generate(data.start, data.end)
      const buffers = [chunk.offsets, chunk.ts, chunk.lat, chunk.lng, chunk.heading, chunk.speed,
        ...['prev', 'next'].flatMap((k) => ['ts', 'lat', 'lng', 'heading', 'speed'].map((c) => chunk[k][c]))].map((a) => a.buffer)
      // Transfer (not copy) the typed arrays back.
      self.postMessage({ id: data.id, chunk }, buffers)
    } catch (error) {
      self.postMessage({ id: data.id, error: error.message })
    }
  }
}
