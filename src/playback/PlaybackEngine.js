// Playback engine: one master clock for every vehicle, history from a
// HistoryStore, rendering through an existing WebGLLayer.
//
// Each animation frame: advance the clock -> make sure the history around the
// playback time is loaded (look-ahead grows with speed) -> sample every vehicle
// (cursor + interpolation) -> send only what changed to layer.updateMarkers().
// Plain { id, lat, lng, heading } updates use the layer's allocation-free fast
// path; color/label changes (state transitions) are rare.
import { PlaybackClock } from './clock.js'
import { HistoryStore } from './historyStore.js'
import { STATE } from './interpolate.js'
import { buildRoutes, buildVehicleRoute, countPointsUpTo } from './routeBuilder.js'

const VISUAL = { NONE: 0, NORMAL: 1, GHOST: 2, HIDDEN: 3 }
const COLORS = {
  [VISUAL.NORMAL]: [1, 1, 1, 1],
  [VISUAL.GHOST]: [0.55, 0.6, 0.7, 0.55], // gap: last known position, dimmed (position unknown since)
  [VISUAL.HIDDEN]: [1, 1, 1, 0],
}
const VISUAL_OF_STATE = {
  [STATE.MOVING]: VISUAL.NORMAL,
  [STATE.STOPPED]: VISUAL.NORMAL,
  [STATE.GAP]: VISUAL.GHOST,
  [STATE.ENDED]: VISUAL.NORMAL, // after the last point: shown as-is at that point
  [STATE.HIDDEN]: VISUAL.HIDDEN,
}

export class PlaybackEngine {
  constructor({
    layer,
    source,
    vehicles, // [{ id, name?, icon?, size? }] in the source's vehicle order
    start,
    end,
    chunkMs = 5 * 60 * 1000,
    budgetBytes = 256 * 1024 * 1024,
    gapMs = Infinity, // optional "no signal" threshold; off: always interpolate to the next point
    stopKmh = 1,
    lookaheadPlaybackMs = 30 * 1000, // history to have ready ahead, in playback time per 1× speed
    onFrame = null,
  }) {
    if (vehicles.length !== source.vehicleCount) throw new RangeError('Jumlah kendaraan tidak sama dengan sumber data.')
    this.layer = layer
    this.vehicles = vehicles
    this.clock = new PlaybackClock({ start, end })
    this.store = new HistoryStore({ source, start, end, chunkMs, budgetBytes, gapMs, stopKmh })
    this.lookaheadPlaybackMs = lookaheadPlaybackMs
    this.onFrame = onFrame

    const n = vehicles.length
    this._sample = { lat: 0, lng: 0, heading: 0, speed: 0 }
    this._moves = vehicles.map((v) => ({ id: v.id, lat: 0, lng: 0, heading: 0 })) // reused fast-path objects
    this._lastLat = new Float64Array(n).fill(NaN)
    this._lastLng = new Float64Array(n).fill(NaN)
    this._lastHeading = new Float64Array(n).fill(NaN)
    this._visual = new Uint8Array(n) // VISUAL.*
    this._states = new Array(n).fill(STATE.LOADING)
    this._dirty = true
    this._loadsSeen = -1
    this._frame = null
    this._previousFollowDuration = null
    this.diagnostics = {}
  }

  // Puts the playback vehicles on the layer (hidden until their history arrives)
  // and starts the frame loop.
  // `placeholder` is where hidden vehicles sit until their first point arrives.
  start(placeholder = { lat: 0, lng: 0 }) {
    this.layer.setMarkers(this.vehicles.map((v) => ({
      ...v, lat: placeholder.lat, lng: placeholder.lng, color: COLORS[VISUAL.HIDDEN], label: false,
    })))
    this._visual.fill(VISUAL.HIDDEN)
    // Playback moves every frame: an animated follow pan would lag behind.
    this._previousFollowDuration = this.layer.options.followDuration
    this.layer.options.followDuration = 0
    const loop = (now) => {
      this._frame = requestAnimationFrame(loop)
      this.frame(now)
    }
    this._frame = requestAnimationFrame(loop)
    // Time spent in a hidden tab is not played back.
    this._onVisibility = () => { if (document.visibilityState === 'hidden') this.clock.suspend() }
    document.addEventListener('visibilitychange', this._onVisibility)
    return this
  }

  // Builds every vehicle's route over the whole range (in the source's worker
  // when it has one) and shows it on the layer. Resolves with the build stats.
  async buildRoutes(options = {}) {
    const routeOptions = {
      start: this.clock.start, end: this.clock.end, origin: options.origin ?? { lat: 0, lng: 0 }, ...options,
    }
    const routes = this.store.source.buildRoutes
      ? await this.store.source.buildRoutes(routeOptions)
      : buildRoutes(this.store.source, routeOptions)
    if (this._destroyed) return null
    this.layer.setRoutes(routes)
    this.layer.setRouteTime(this.clock.time)
    this.routeStats = routes.stats
    return routes.stats
  }

  // Shows the exact, unsimplified route of one vehicle (every recorded point over
  // the playback range) and only that route. Selecting another vehicle while a
  // route is still loading discards the stale result. Resolves with the stats,
  // or null when superseded.
  async showVehicleRoute(index, options = {}) {
    const token = (this._routeToken = (this._routeToken ?? 0) + 1)
    const routeOptions = {
      start: this.clock.start,
      end: this.clock.end,
      origin: options.origin ?? { lat: 0, lng: 0 },
      gapMs: this.store.options.gapMs, // same gap rule as the playback
      ...options,
    }
    const source = this.store.source
    const route = source.buildVehicleRoute
      ? await source.buildVehicleRoute(index, routeOptions)
      : buildVehicleRoute(source, index, routeOptions)
    if (this._destroyed || token !== this._routeToken) return null
    this.layer.setRoutes(route)
    this.layer.setRouteOptions({ visible: true, mode: 'all', selected: index })
    this.layer.setRouteTime(this.clock.time)
    this.routeStats = route.stats
    this._vehicleRoute = route
    return route.stats
  }

  clearVehicleRoute() {
    this._routeToken = (this._routeToken ?? 0) + 1 // drop any route still loading
    this.layer.clearRoutes()
    this.routeStats = null
    this._vehicleRoute = null
  }

  // GPS points of the vehicle whose route is shown: { total } in the playback
  // range and { passed } up to the current playback time. null for any other
  // vehicle (or while its route is still loading).
  pointProgress(index) {
    const route = this._vehicleRoute
    if (!route || route.vehicle !== index || !route.pointTimes) return null
    return { total: route.pointTimes.length, passed: countPointsUpTo(route.pointTimes, this.clock.time) }
  }

  play() { this.clock.play(); this._dirty = true }
  pause() { this.clock.pause() }
  toggle() { if (this.clock.playing) this.pause(); else this.play() }
  stop() { this.clock.stop(); this._afterJump() }
  seek(time) { this.clock.seek(time); this._afterJump() }
  setSpeed(speed) { this.clock.setSpeed(speed); this._dirty = true }

  _afterJump() {
    this.store.resetCursors()
    this._dirty = true
  }

  // One frame of work. Public so it can be driven manually (tests, benchmarks).
  frame(now = performance.now()) {
    const frameStart = performance.now()
    const t = this.clock.tick(now)
    this.layer.setRouteTime(t) // uniform only: the route split follows the clock
    const playing = this.clock.playing
    // Look further ahead at high speed so playback does not stall on loading.
    const aheadMs = Math.max(this.store.chunkMs * 0.5, playing ? this.clock.speed * this.lookaheadPlaybackMs : 0)
    this.store.require(t, { aheadMs })

    // Nothing to redo while paused unless the user sought or new history arrived.
    const loads = this.store.stats.loads
    if (!playing && !this._dirty && loads === this._loadsSeen) return this._report(frameStart, 0, 0, false)
    this._loadsSeen = loads
    this._dirty = false

    const sampleStart = performance.now()
    const updates = []
    const out = this._sample
    const n = this.vehicles.length
    for (let v = 0; v < n; v++) {
      const state = this.store.sample(v, t, out)
      this._states[v] = state
      if (state === STATE.LOADING) continue // keep showing the last position
      const visual = VISUAL_OF_STATE[state]
      if (visual === VISUAL.HIDDEN) {
        if (this._visual[v] !== VISUAL.HIDDEN) {
          updates.push({ id: this.vehicles[v].id, color: COLORS[VISUAL.HIDDEN], label: false })
          this._visual[v] = VISUAL.HIDDEN
        }
        continue
      }
      const moved = out.lat !== this._lastLat[v] || out.lng !== this._lastLng[v] || out.heading !== this._lastHeading[v]
      if (visual !== this._visual[v]) {
        // Rare: state transition -> general (slower) update path.
        updates.push({ id: this.vehicles[v].id, lat: out.lat, lng: out.lng, heading: out.heading, color: COLORS[visual], label: null })
        this._visual[v] = visual
      } else if (moved) {
        const m = this._moves[v]
        m.lat = out.lat
        m.lng = out.lng
        m.heading = out.heading
        updates.push(m)
      } else {
        continue
      }
      this._lastLat[v] = out.lat
      this._lastLng[v] = out.lng
      this._lastHeading[v] = out.heading
    }
    const sampleMs = performance.now() - sampleStart

    const applyStart = performance.now()
    if (updates.length) this.layer.updateMarkers(updates)
    const applyMs = performance.now() - applyStart
    return this._report(frameStart, sampleMs, applyMs, true, updates.length)
  }

  // Position, speed and state of one vehicle at the current playback time
  // (for an inspector panel). Returns null while its history is loading.
  inspect(index) {
    const out = { lat: 0, lng: 0, heading: 0, speed: 0 }
    const state = this.store.sample(index, this.clock.time, out)
    // Sampling with the shared cursors is fine; keep the frame loop's state.
    if (state === STATE.LOADING || state === STATE.HIDDEN) return { state }
    return { state, ...out }
  }

  _report(frameStart, sampleMs, applyMs, sampled, updated = 0) {
    const counts = { moving: 0, stopped: 0, gap: 0, ended: 0, hidden: 0, loading: 0 }
    for (const s of this._states) counts[s]++
    const s = this.store
    this.diagnostics = {
      time: this.clock.time,
      start: this.clock.start,
      end: this.clock.end,
      playing: this.clock.playing,
      speed: this.clock.speed,
      vehicles: this.vehicles.length,
      counts,
      updated,
      sampled,
      sampleMs,
      applyMs,
      frameMs: performance.now() - frameStart,
      chunksLoaded: s.loadedChunks,
      chunksTotal: s.chunkCount,
      pending: s.pendingChunks,
      points: s.points,
      memoryMB: s.bytes / (1024 * 1024),
      budgetMB: s.budgetBytes / (1024 * 1024),
      loads: s.stats.loads,
      aborts: s.stats.aborts,
      evictions: s.stats.evictions,
      failures: s.stats.failures,
    }
    this.onFrame?.(this.diagnostics)
    return this.diagnostics
  }

  destroy() {
    if (this._frame != null) cancelAnimationFrame(this._frame)
    this._frame = null
    if (this._onVisibility) document.removeEventListener('visibilitychange', this._onVisibility)
    this.store.destroy()
    this.store.source.destroy?.() // e.g. terminate a worker
    this._destroyed = true
    this.layer.clearRoutes()
    if (this._previousFollowDuration != null) this.layer.options.followDuration = this._previousFollowDuration
  }
}
