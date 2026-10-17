// Deterministic benchmark for WebGLLayer. Same seed => same vehicles and same
// random walk, so runs before/after an optimization are comparable.
//
// CPU timings use layer.redraw() (synchronous), so they work even when the tab
// is in the background. Frame pacing (real FPS) needs requestAnimationFrame and
// is reported as null when frames do not arrive (hidden tab).

export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function percentile(values, p) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

export function summarize(values) {
  return {
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: values.length ? Math.max(...values) : null,
  }
}

export const BENCH_CENTER = [-6.2146, 106.8451]

// Vehicles spread over greater Jakarta; area grows with count so density stays plausible.
export function generateVehicles(count, seed = 1) {
  const rand = mulberry32(seed)
  const span = 0.18 * Math.sqrt(count / 10000)
  const vehicles = new Array(count)
  for (let i = 0; i < count; i++) {
    const truck = i % 2 === 1
    const id = `BV-${String(i).padStart(6, '0')}`
    vehicles[i] = {
      id,
      name: truck ? `Truck ${String(i).padStart(6, '0')}` : undefined,
      lat: BENCH_CENTER[0] + (rand() - 0.5) * span,
      lng: BENCH_CENTER[1] + (rand() - 0.5) * span * 1.2,
      heading: rand() * 360,
      icon: truck ? '/icons/truck.png' : '/icons/car.png',
      size: truck ? [18, 28] : [15, 24],
    }
  }
  return vehicles
}

// Random walk for `ratio` of the fleet, ~4 m per tick.
function makeUpdater(vehicles, ratio, seed) {
  const rand = mulberry32(seed)
  const moving = vehicles.slice(0, Math.round(vehicles.length * ratio)).map((v) => ({ ...v }))
  return () => {
    const updates = new Array(moving.length)
    for (let i = 0; i < moving.length; i++) {
      const v = moving[i]
      v.heading = (v.heading + (rand() - 0.5) * 20 + 360) % 360
      const rad = v.heading * Math.PI / 180
      v.lat += Math.cos(rad) * 0.00004
      v.lng += Math.sin(rad) * 0.00004
      updates[i] = { id: v.id, lat: v.lat, lng: v.lng, heading: v.heading }
    }
    return updates
  }
}

const now = () => performance.now()
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()))
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

async function measureFramePacing(layer, map, update, durationMs) {
  const intervals = []
  const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), 1000))
  if (await Promise.race([nextFrame(), timeout]) === 'timeout') return null
  let last = now()
  const end = last + durationMs
  while (now() < end) {
    layer.updateMarkers(update())
    map.panBy([2, 1], { animate: false })
    await nextFrame()
    const t = now()
    intervals.push(t - last)
    last = t
  }
  return intervals
}

export async function runBenchmark(layer, map, options = {}) {
  const {
    counts = [10000, 50000, 100000],
    updateRatio = 0.1,
    frames = 40,
    seed = 42,
    onProgress = () => {},
  } = options
  const results = []
  const record = (count, scenario, values, extra = {}) => {
    const row = { count, scenario, ...summarize(values), samples: values.length, ...extra }
    results.push(row)
    onProgress(row)
  }
  const gpuWasOn = layer.options.gpuTiming
  layer.options.gpuTiming = true

  try {
    for (const count of counts) {
      const vehicles = generateVehicles(count, seed)
      map.setView(BENCH_CENTER, 12, { animate: false })

      let t = now()
      layer.setMarkers(vehicles)
      record(count, 'load (setMarkers)', [now() - t])

      t = now()
      layer.redraw()
      record(count, 'first render z12', [now() - t], { resident: layer.getStats().residentMarkers })
      await tick()

      for (const zoom of [12, 15]) {
        map.setView(BENCH_CENTER, zoom, { animate: false })
        layer.redraw()
        await tick()

        const pan = []
        const gpu = []
        for (let i = 0; i < frames; i++) {
          map.panBy([12, 6], { animate: false })
          t = now()
          layer.redraw()
          pan.push(now() - t)
          const g = layer.getStats().gpuMs
          if (g != null) gpu.push(g)
        }
        record(count, `pan z${zoom} (render)`, pan, {
          rebuilds: layer.getStats().rebuilds, resident: layer.getStats().residentMarkers,
          labels: layer.getStats().labels, gpuP50: percentile(gpu, 50),
        })
        await tick()

        const update = makeUpdater(vehicles, updateRatio, seed + zoom)
        const apply = []
        const render = []
        const uploaded = []
        let rebuildFrames = 0
        for (let i = 0; i < frames; i++) {
          const updates = update()
          t = now()
          layer.updateMarkers(updates)
          apply.push(now() - t)
          t = now()
          layer.redraw()
          render.push(now() - t)
          uploaded.push(layer.getStats().uploadedBytes / 1024)
          if (layer.getStats().rebuildMs > 0) rebuildFrames++
        }
        const moving = Math.round(count * updateRatio)
        record(count, `update ${moving} z${zoom} (apply)`, apply)
        record(count, `update ${moving} z${zoom} (render)`, render, {
          uploadKBp50: percentile(uploaded, 50), rebuildFrames,
        })
        await tick()
      }

      // Zoom sweep: each step forces a resident rebuild. The layer renders
      // synchronously on zoomend, so read its own timing (excludes tile work).
      const sweep = []
      for (const zoom of [11, 12, 13, 14, 15, 16]) {
        map.setView(BENCH_CENTER, zoom, { animate: false })
        sweep.push(layer.getStats().lastRebuildMs)
      }
      record(count, 'zoom 11→16 (rebuild)', sweep)

      map.setView(BENCH_CENTER, 15, { animate: false })
      layer.redraw()
      const size = map.getSize()
      const rand = mulberry32(seed)
      const picks = []
      for (let i = 0; i < 2000; i++) {
        t = now()
        layer.pickAt({ x: rand() * size.x, y: rand() * size.y })
        picks.push(now() - t)
      }
      record(count, 'pickAt z15', picks)

      map.setView(BENCH_CENTER, 12, { animate: false })
      const pacing = await measureFramePacing(layer, map, makeUpdater(vehicles, updateRatio, seed + 99), 2000)
      if (pacing) {
        record(count, 'frame interval z12 (rAF)', pacing, {
          fps: 1000 / percentile(pacing, 50), longFrames: pacing.filter((v) => v > 25).length,
        })
      } else {
        record(count, 'frame interval z12 (rAF)', [], { note: 'rAF tidak berjalan (tab tersembunyi)' })
      }
      await tick()
    }
  } finally {
    layer.options.gpuTiming = gpuWasOn
  }
  return results
}

export function formatResults(results) {
  const fmt = (v) => (v == null ? '—' : v < 0.1 ? v.toFixed(4) : v.toFixed(2))
  return results.map((r) => ({
    N: r.count,
    scenario: r.scenario,
    'p50 ms': fmt(r.p50),
    'p95 ms': fmt(r.p95),
    'max ms': fmt(r.max),
    extra: Object.entries(r)
      .filter(([k, v]) => !['count', 'scenario', 'p50', 'p95', 'max', 'samples'].includes(k) && v != null)
      .map(([k, v]) => `${k}=${typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : v}`)
      .join(' '),
  }))
}
