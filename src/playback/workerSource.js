// Same interface as createSyntheticSource(), but chunks are produced in a Web
// Worker so the main thread (rendering, interaction) never stalls on them.
// Measured: a 500k-point chunk takes ~150 ms to build, which would otherwise be a
// visible hitch every time a chunk arrives.
export function createWorkerSyntheticSource(options) {
  const worker = new Worker(new URL('./syntheticWorker.js', import.meta.url), { type: 'module' })
  worker.postMessage({ type: 'init', options })
  const pending = new Map() // id -> { resolve, reject }
  let nextId = 1
  const latencyMs = options.latencyMs ?? 120

  worker.onmessage = ({ data }) => {
    const request = pending.get(data.id)
    if (!request) return // aborted meanwhile: drop the result
    pending.delete(data.id)
    if (data.error) request.reject(new Error(data.error))
    else request.resolve(data.chunk ?? data.routes)
  }

  return {
    vehicleCount: options.vehicleCount,
    startTime: options.startTime,
    fetchChunk(start, end, signal) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'))
        const id = nextId++
        // Simulated network latency before the "response" starts being decoded.
        const timer = setTimeout(() => {
          pending.set(id, { resolve, reject })
          worker.postMessage({ type: 'chunk', id, start, end })
        }, latencyMs)
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          pending.delete(id)
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
      })
    },
    // Route segments for the whole range (see routeBuilder.js), built in the worker.
    buildRoutes(routeOptions) {
      return new Promise((resolve, reject) => {
        const id = nextId++
        pending.set(id, { resolve, reject })
        worker.postMessage({ type: 'routes', id, options: routeOptions })
      })
    },
    // Full-resolution route of one vehicle (every point), built in the worker.
    buildVehicleRoute(vehicle, routeOptions) {
      return new Promise((resolve, reject) => {
        const id = nextId++
        pending.set(id, { resolve, reject })
        worker.postMessage({ type: 'vehicleRoute', id, vehicle, options: routeOptions })
      })
    },
    destroy() {
      worker.terminate()
      for (const { reject } of pending.values()) reject(new DOMException('Aborted', 'AbortError'))
      pending.clear()
    },
  }
}
