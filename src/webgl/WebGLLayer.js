import L from 'leaflet'
import { WebGLContext } from './WebGLContext.js'
import { InstanceBuffer, LABEL_STRIDE, ROUTE_STRIDE } from './InstanceBuffer.js'
import { SpatialGrid } from './SpatialGrid.js'
import { LabelAtlas } from './LabelAtlas.js'
import { declutter } from './declutter.js'
import { labelText, mergeMarkerChanges, normalizeMarker, toPublicMarker } from './markerModel.js'
import { spriteContains, spriteExtents, spriteRadius } from './picking.js'
import { LABEL_ROTATION_MODES, labelPlacement, rotatedRectBounds, rotatedRectContains } from './labelLayout.js'
import { mercatorWorld } from './projection.js'
import { isSvgUrl, rasterizeSvg } from './svgIcon.js'

const LABEL_STYLE_KEYS = ['labelFont', 'labelColor', 'labelHaloColor', 'labelHaloWidth']
const ARROW_SHAPES = { chevron: 0, triangle: 1, dot: 2, image: 3 } // route direction markers (u_arrowShape)

function assertLabelRotation(mode) {
  if (!LABEL_ROTATION_MODES.includes(mode)) {
    throw new RangeError(`labelRotation harus salah satu dari: ${LABEL_ROTATION_MODES.join(', ')}.`)
  }
}

// Rendering model
// ---------------
// Markers inside a padded area around the viewport (the "resident set") are
// uploaded to the GPU once, as pixel offsets from a projection origin. Each frame
// only sets uniforms (origin's container point + zoom scale), so panning costs no
// CPU projection and no buffer upload. The resident set is rebuilt when the view
// leaves the padded area, zoom changes by >= 1 level, or markers enter/leave it.
// Realtime updates of resident markers rewrite their fixed slot and upload only
// the dirty range.
//
// Labels use the same model in a second instance buffer: texts are rasterized
// once into an atlas, collisions are resolved at rebuild time, and moving
// vehicles only rewrite their label slot.
//
// Picking is done on the CPU (no GPU readback): the spatial grid gives nearby
// candidates and each drawn sprite/label is hit-tested in screen space with the
// same projection and rotation as the shaders.
export class WebGLLayer extends L.Layer {
  constructor(options = {}) {
    super()
    L.setOptions(this, {
      canvasClassName: 'leaflet-webgl-canvas',
      clearColor: [0, 0, 0, 0],
      defaultIcon: '/icons/car.png',
      defaultSize: [26, 42],
      gridCellSize: 0.01,
      maxGridCellsPerQuery: 20000,
      // Fraction of the viewport added on every side of the resident area.
      residentPadding: 0.5,
      // When the padded view holds at least this fraction of all markers (and
      // there are at most residentAllMax), every marker becomes resident.
      residentAllRatio: 0.3,
      residentAllMax: 250000,
      // Used for projection before the layer is added; the map's CRS wins after.
      crs: L.CRS.EPSG3857,
      // Labels: text = marker.label, else marker.name, else marker.id.
      labels: true,
      labelMinZoom: 15,
      // [x, y] CSS px; y is the gap below the (rotated) sprite.
      labelOffset: [0, 2],
      // 'none' (horizontal), 'heading' (rotates with the vehicle, may be upside
      // down) or 'heading-upright' (rotates with the vehicle, never upside down).
      labelRotation: 'none',
      labelFont: '600 11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      labelColor: '#0f172a',
      labelHaloColor: 'rgba(255, 255, 255, 0.95)',
      labelHaloWidth: 2.5,
      // Hide labels that would overlap a higher-priority label.
      labelCollision: true,
      // Minimum interval (ms) between label re-placements while vehicles move.
      labelRefreshMs: 300,
      // Realtime updates that move a vehicle less than this many screen pixels
      // (and turn it < 0.5°) are not re-uploaded; the error never exceeds it.
      // 0 = upload every change.
      updateEpsilonPx: 0.25,
      labelAtlasSize: 2048,
      labelAtlasMaxPages: 4,
      // Picking: click/hover on vehicles and their labels.
      interactive: true,
      hitTolerance: 3, // px; touch input uses at least 10
      // Follow: duration (s) of the pan towards each new position; 0 = jump.
      followDuration: 0.25,
      // Measure GPU frame time via EXT_disjoint_timer_query_webgl2 (stats.gpuMs).
      gpuTiming: false,
      // SVG icons are rasterized with this many px on their longer side
      // (mipmaps handle smaller sprites; raise it for large or high-DPI icons).
      svgRasterSize: 128,
      ...options,
    })
    assertLabelRotation(this.options.labelRotation)
    this._markers = new Map()
    this._textures = new Map()
    this._grid = new SpatialGrid(this.options.gridCellSize, this.options.maxGridCellsPerQuery)
    // 25% spare slots per icon batch absorb vehicles entering the resident area.
    this._instances = new InstanceBuffer({
      slack: 0.25,
      slotKey: '_spriteSlot',
      unchanged: (d, i, m, buf) => this._spriteUnchanged(d, i, m, buf),
    })
    this._labels = new InstanceBuffer({
      slotKey: '_labelSlot',
      stride: LABEL_STRIDE,
      write: (d, i, m, buf) => this._writeLabel(d, i, m, buf),
      unchanged: (d, i, m, buf) => this._labelUnchanged(d, i, m, buf),
    })
    this._atlas = new LabelAtlas({
      pageSize: this.options.labelAtlasSize,
      maxPages: this.options.labelAtlasMaxPages,
      ...this._labelStyle(),
    })
    this._crs = this.options.crs
    this._resident = null // { south, west, north, east, zoom, origin }
    this._needsRebuild = true
    this._context = null
    this._canvas = null
    this._frame = null
    this._ready = false
    this._contextLost = false
    this._zooming = false
    this._stats = {
      totalMarkers: 0,
      residentMarkers: 0,
      candidateMarkers: 0,
      labels: 0,
      labelCandidates: 0,
      atlasPages: 0,
      drawCalls: 0,
      uploadedBytes: 0,
      rebuilds: 0,
      renderMs: 0,
      rebuildMs: 0,
      lastRebuildMs: 0,
      gpuMs: null,
      fps: 0,
    }
    this._lastRenderTime = 0
    this._smoothedFrameMs = 0
    // Throttled label refresh (see _refreshLabels)
    this._labelsDirty = false
    this._lastLabelRefresh = 0
    this._labelTimer = null
    // Picking
    this._maxSpriteRadius = 0
    this._maxLabelExtent = 0
    this._hoverId = null
    // Vehicle popup (named _vp* because L.Layer already uses _popup for bindPopup)
    this._vpContent = null
    this._vpUpdate = null
    this._vpOptions = null
    this._vpPopup = null
    this._vpId = null
    this._vpDirty = false
    // Follow
    this._followId = null
    this._followDirty = false
    this._followPanning = false
    // Routes (see setRoutes)
    this._routes = null
    this._routeTime = 0
    this._routeOptions = {
      visible: true, mode: 'all', selected: -1, width: 3, dimOthers: 0.35, maxSegments: 400000, densitySegments: 60000, fillBudget: 12000000,
      futureAlpha: 0.35, arrows: 'all', arrowShape: 'chevron', arrowSize: 7, arrowMinPx: 12,
      arrowIcon: null, arrowIconSize: 14,
    }
    this._onContextLost = this._onContextLost.bind(this)
    this._onContextRestored = this._onContextRestored.bind(this)
    this._onFontsLoaded = this._onFontsLoaded.bind(this)
  }

  isReady() { return this._ready && !this._contextLost }

  // Renders synchronously now (normally rendering is batched per animation frame).
  redraw() {
    if (this._frame != null) cancelAnimationFrame(this._frame)
    this._frame = null
    this._render()
    return this
  }
  getMarkerCount() { return this._markers.size }
  getStats() { return { ...this._stats, totalMarkers: this._markers.size } }
  getMarker(id) {
    const m = this._markers.get(id)
    return m ? toPublicMarker(m) : undefined
  }

  // Changes label options at runtime, e.g. { labels: false } or { labelMinZoom: 14 }.
  setLabelOptions(options = {}) {
    if ('labelRotation' in options) assertLabelRotation(options.labelRotation)
    L.setOptions(this, options)
    if (LABEL_STYLE_KEYS.some((k) => k in options)) this._atlas.setStyle(this._labelStyle())
    this._invalidate()
    return this
  }

  // ---- routes ------------------------------------------------------------

  // Shows route segments built by playback/routeBuilder.js:
  // { segments, levels: [{ toleranceM, base, count, tiles: { start, count, bounds } }], origin, start }.
  // Uploaded to the GPU once; pan, zoom and playback time only change uniforms.
  // Each frame draws only the visible tiles of one level of detail, chosen so
  // the simplification stays under ~2 px and the drawn segments stay within
  // routeMaxSegments. Coordinates are Web Mercator world units (EPSG:3857 only).
  setRoutes(routes) {
    this._routes = { ...routes, count: routes.segments.length / ROUTE_STRIDE, uploaded: false }
    this._routeDraw = { level: 0, segments: 0, drawCalls: 0 }
    this._scheduleRender()
    return this
  }

  clearRoutes() {
    this._routes = null
    this._scheduleRender()
    return this
  }

  // Playback time (ms): segments before it are drawn as traveled, after it as not yet traveled.
  setRouteTime(time) {
    if (!this._routes) return this
    const seconds = (time - this._routes.start) / 1000
    if (seconds !== this._routeTime) {
      this._routeTime = seconds
      this._scheduleRender()
    }
    return this
  }

  // { visible, mode: 'all' | 'selected', selected: vehicle index or -1, width (px),
  //   dimOthers (0-1), maxSegments (per frame), densitySegments (lines thin out above this),
  //   fillBudget (estimated device px per frame before the dense style kicks in),
  //   futureAlpha (opacity of the not-yet-traveled line),
  //   arrows: 'future' | 'all' | 'none' (direction marker at every point),
  //   arrowShape: 'chevron' | 'triangle' | 'dot' | 'image', arrowSize (px),
  //   arrowIcon (PNG/JPG/WebP/SVG URL for 'image', pointing up like a vehicle icon), arrowIconSize (px),
  //   arrowMinPx (minimum on-screen spacing: markers sit on real points, about this far apart; every
  //   point gets one once points are farther apart than this) }
  setRouteOptions(options = {}) {
    if (options.mode && !['all', 'selected'].includes(options.mode)) {
      throw new RangeError("Mode rute harus 'all' atau 'selected'.")
    }
    if (options.arrows && !['future', 'all', 'none'].includes(options.arrows)) {
      throw new RangeError("Opsi arrows harus 'future', 'all', atau 'none'.")
    }
    if (options.arrowShape && !(options.arrowShape in ARROW_SHAPES)) {
      throw new RangeError("Opsi arrowShape harus 'chevron', 'triangle', 'dot', atau 'image'.")
    }
    const shape = options.arrowShape ?? this._routeOptions.arrowShape
    const icon = options.arrowIcon !== undefined ? options.arrowIcon : this._routeOptions.arrowIcon
    if (shape === 'image' && (typeof icon !== 'string' || !icon)) {
      throw new TypeError("arrowShape 'image' membutuhkan arrowIcon (URL gambar).")
    }
    if (shape === 'image') this._ensureTexture(icon) // start loading now
    Object.assign(this._routeOptions, options)
    this._scheduleRender()
    return this
  }

  getRouteStats() {
    const r = this._routes
    if (!r) return null
    return {
      segments: r.count,
      bytes: r.segments.byteLength,
      levels: r.levels.length,
      ...this._routeDraw, // what the last frame drew: level, segments, drawCalls
    }
  }

  // Viewport in route coordinates (world units relative to the route origin),
  // padded by `padWorld`.
  _routeViewport(padWorld) {
    const map = this._map
    const size = map.getSize()
    const origin = mercatorWorld(this._routes.origin.lat, this._routes.origin.lng, { wx: 0, wy: 0 })
    const tl = map.containerPointToLatLng([0, 0])
    const br = map.containerPointToLatLng([size.x, size.y])
    const a = mercatorWorld(tl.lat, tl.lng, { wx: 0, wy: 0 })
    const b = mercatorWorld(br.lat, br.lng, { wx: 0, wy: 0 })
    return {
      minX: Math.min(a.wx, b.wx) - origin.wx - padWorld,
      maxX: Math.max(a.wx, b.wx) - origin.wx + padWorld,
      minY: Math.min(a.wy, b.wy) - origin.wy - padWorld,
      maxY: Math.max(a.wy, b.wy) - origin.wy + padWorld,
    }
  }

  // Visible tiles of a level, merged into contiguous draw ranges.
  _visibleRouteBatches(level, view) {
    const { start, count, bounds } = level.tiles
    const batches = []
    let segments = 0
    for (let t = 0; t < start.length; t++) {
      const k = t * 4
      if (bounds[k] > view.maxX || bounds[k + 2] < view.minX || bounds[k + 1] > view.maxY || bounds[k + 3] < view.minY) continue
      const first = level.base + start[t]
      const last = batches[batches.length - 1]
      if (last && last.start + last.count === first) last.count += count[t]
      else batches.push({ start: first, count: count[t] })
      segments += count[t]
    }
    return { batches, segments }
  }

  // The selected vehicle's finest-level segments, copied into their own small
  // GPU buffer, so 'selected' mode draws a few thousand segments instead of
  // filtering a whole level on the GPU.
  _selectedRouteSegments() {
    const r = this._routes
    const v = this._routeOptions.selected
    if (r.selection?.vehicle === v) return r.selection
    const level = r.levels[0]
    const src = r.segments
    let n = 0
    for (let i = 0; i < level.count; i++) if (src[(level.base + i) * ROUTE_STRIDE + 8] === v) n++
    const data = new Float32Array(Math.max(1, n) * ROUTE_STRIDE)
    let j = 0
    for (let i = 0; i < level.count; i++) {
      const k = (level.base + i) * ROUTE_STRIDE
      if (src[k + 8] !== v) continue
      data.set(src.subarray(k, k + ROUTE_STRIDE), j * ROUTE_STRIDE)
      j++
    }
    r.selection = { vehicle: v, data, count: n, uploaded: false }
    return r.selection
  }

  _drawRoutes(ctx, size, zoom, dpr) {
    const r = this._routes
    const o = this._routeOptions
    if (!r || !o.visible || !r.count) return 0
    if (o.mode === 'selected' && !(o.selected >= 0)) return 0
    const worldScale = this._crs.scale(zoom)
    // Thinner lines when zoomed out: less overdraw, and detail is small anyway.
    let width = o.width * Math.min(1, Math.max(0.4, (zoom - 9) / 6))
    const offset = this._map.latLngToContainerPoint(r.origin)
    const uniforms = {
      u_worldScale: worldScale,
      u_selected: o.selected >= 0 ? o.selected : -1,
      u_onlyVehicle: -1,
      u_time: this._routeTime,
      u_dimOthers: o.dimOthers,
      u_aa: 1,
      u_hideFuture: 0,
      u_futureAlpha: o.futureAlpha,
      u_arrows: 0,
      u_arrowSize: o.arrowSize,
      u_arrowMinPx: Math.max(0.01, o.arrowMinPx), // 0 = a marker on every point
      u_arrowShape: ARROW_SHAPES[o.arrowShape],
    }
    // Image markers: drawn once the picture has loaded (none until then), at
    // their own size, and never closer together than that size.
    let arrowTexture = null
    if (o.arrowShape === 'image') {
      arrowTexture = this._ensureTexture(o.arrowIcon).texture
      uniforms.u_arrowSize = o.arrowIconSize
      uniforms.u_arrowMinPx = Math.max(o.arrowMinPx, o.arrowIconSize + 4)
    }
    const showArrows = o.arrows !== 'none' && (o.arrowShape !== 'image' || !!arrowTexture)
    const drawView = { width: size.x, height: size.y, offsetX: offset.x, offsetY: offset.y, dpr, uniforms }
    // Lines first, then the direction markers on top (same instances, second draw).
    const draw = (pass, batches, arrows) => {
      let calls = ctx.drawPass(pass, batches, drawView)
      if (arrows && showArrows) {
        uniforms.u_arrows = o.arrows === 'all' ? 2 : 1
        calls += ctx.drawPass(pass, batches, { ...drawView, texture: arrowTexture })
        uniforms.u_arrows = 0
      }
      return calls
    }

    if (o.mode === 'selected') {
      const selection = this._selectedRouteSegments()
      if (!selection.count) return 0
      if (!selection.uploaded) {
        ctx.uploadInstances('routeSelection', 0, selection.data, selection.count, [{ start: 0, end: selection.count }])
        selection.uploaded = true
      }
      this._routeDraw = { level: 0, segments: selection.count, drawCalls: 1, dense: false }
      uniforms.u_width = width
      return draw('routeSelection', [{ start: 0, count: selection.count }], true)
    }

    if (!r.uploaded) {
      ctx.uploadInstances('routes', 0, r.segments, r.count, [{ start: 0, end: r.count }])
      r.uploaded = true
    }
    const view = this._routeViewport((width * 2) / worldScale)
    // Coarsest level still under ~2 px of error, then coarser while over budget.
    const metersPerPixel = (40075016.686 * Math.cos(this._map.getCenter().lat * Math.PI / 180)) / worldScale
    let levelIndex = 0
    for (let i = 1; i < r.levels.length; i++) if (r.levels[i].toleranceM <= metersPerPixel * 2) levelIndex = i
    let visible = this._visibleRouteBatches(r.levels[levelIndex], view)
    while (visible.segments > o.maxSegments && levelIndex + 1 < r.levels.length) {
      levelIndex++
      visible = this._visibleRouteBatches(r.levels[levelIndex], view)
    }
    if (!visible.batches.length) {
      this._routeDraw = { level: levelIndex, segments: 0, drawCalls: 0, dense: false }
      return 0
    }
    // A full-resolution route (one vehicle, every point) is shown as-is: no line
    // thinning and no dense style, because accuracy is the point of it.
    const exact = r.stats?.raw === true
    // Dense views (many routes on screen) are fill-rate bound: thin the lines so
    // the pixels drawn stay roughly constant.
    if (!exact) width *= Math.min(1, Math.max(0.35, Math.sqrt(o.densitySegments / visible.segments)))
    // Estimated device pixels: segments × length on screen × quad width. Over the
    // budget, switch to a dense style: a thin antialiasing margin and only the
    // traveled part (the dashed future is unreadable in such a view anyway).
    const lengthPx = r.levels[levelIndex].avgLength * worldScale
    const quadWidthPx = width + 2 / dpr
    const estimate = visible.segments * lengthPx * quadWidthPx * dpr * dpr
    const dense = !exact && estimate > o.fillBudget
    if (dense) {
      uniforms.u_aa = 0.35
      uniforms.u_hideFuture = 1
    }
    this._routeDraw = {
      level: levelIndex, segments: visible.segments, drawCalls: visible.batches.length,
      dense, estimatedPixels: Math.round(estimate),
    }
    uniforms.u_width = width
    return draw('routes', visible.batches, !dense)
  }

  // ---- picking -----------------------------------------------------------

  // Returns the id of the topmost drawn vehicle (or its label) under a container
  // point, or null. Labels are drawn above sprites, so they win.
  pickAt(containerPoint, tolerance = this.options.hitTolerance) {
    const map = this._map
    const r = this._resident
    if (!map || !r || !this._canUseGL() || this._zooming) return null
    const p = L.point(containerPoint)
    const sprites = this._instances
    const labels = this._labels
    const radius = this._maxSpriteRadius + tolerance + (labels.count ? this._maxLabelExtent : 0)
    const a = map.containerPointToLatLng([p.x - radius, p.y - radius])
    const b = map.containerPointToLatLng([p.x + radius, p.y + radius])
    const candidates = this._grid.query(
      Math.min(a.lat, b.lat), Math.min(a.lng, b.lng), Math.max(a.lat, b.lat), Math.max(a.lng, b.lng),
    ) ?? this._markers.values()

    // Same projection as the shaders.
    const offset = map.latLngToContainerPoint(r.origin)
    const scale = sprites.scale * map.getZoomScale(map.getZoom(), r.zoom)
    let best = null
    let bestScore = -1
    for (const m of candidates) {
      const id = m.id
      const spriteSlot = sprites.slotOf(m)
      if (spriteSlot === undefined) continue // not drawn
      const x = (m.wx - sprites.originX) * scale + offset.x
      const y = (m.wy - sprites.originY) * scale + offset.y
      let score = -1
      const labelSlot = labels.slotOf(m)
      if (labelSlot !== undefined) {
        const e = this._atlas.get(labelText(m))
        const g = e && this._labelGeometry(m, e)
        if (g && rotatedRectContains(p.x, p.y, x + g.dx, y + g.dy, e.cssW, e.cssH, g.rotation, tolerance)) {
          score = 1e9 + labelSlot
        }
      }
      if (score < 0 && spriteContains(p.x, p.y, x, y, m, tolerance)) score = spriteSlot
      if (score > bestScore) {
        bestScore = score
        best = id
      }
    }
    return best
  }

  // ---- vehicle popup -----------------------------------------------------

  // content(marker) returns an HTMLElement or an HTML string (escape untrusted
  // data yourself). options.update(marker, popup) runs when the open vehicle
  // changes; other options go to L.popup().
  bindMarkerPopup(content, options = {}) {
    const { update, ...popupOptions } = options
    this.unbindMarkerPopup()
    this._vpContent = content
    this._vpUpdate = update ?? null
    this._vpOptions = popupOptions
    return this
  }

  unbindMarkerPopup() {
    this.closeMarkerPopup()
    this._vpPopup?.off('remove', this._onVehiclePopupRemove, this)
    this._vpPopup = null
    this._vpContent = null
    this._vpUpdate = null
    return this
  }

  openMarkerPopup(id) {
    const m = this._markers.get(id)
    if (!m || !this._map || !this._vpContent) return false
    if (!this._vpPopup) {
      this._vpPopup = L.popup({ autoPanPadding: [24, 24], ...this._vpOptions })
      this._vpPopup.on('remove', this._onVehiclePopupRemove, this)
    }
    const previous = this._vpId
    this._vpId = id
    this._vpDirty = false
    const popup = this._vpPopup
    popup.options.offset = this._popupOffset(m)
    // autoPan only when opening; otherwise every position update of a moving
    // vehicle would pull the map back while the user pans elsewhere.
    popup.options.autoPan = this._vpOptions.autoPan ?? true
    popup.setLatLng([m.lat, m.lng]).setContent(this._vpContent(toPublicMarker(m), this)).openOn(this._map)
    popup.options.autoPan = false
    if (previous !== id) {
      if (previous != null) this.fire('popupclose', { id: previous })
      this.fire('popupopen', { id })
      this._onTrackedChange()
    }
    return true
  }

  closeMarkerPopup() {
    if (this._vpPopup && this._map) this._map.closePopup(this._vpPopup)
    return this
  }

  getPopupMarkerId() { return this._vpId }

  // ---- follow ------------------------------------------------------------

  // Keeps the map centered on a vehicle as it moves. Stops when the user drags
  // the map, the vehicle is removed, or unfollow() is called.
  follow(id, options = {}) {
    const m = this._markers.get(id)
    if (!m || !this._map) return false
    const previous = this._followId
    this._followId = id
    this._followDirty = false
    this._map.setView([m.lat, m.lng], options.zoom ?? this._map.getZoom(), { animate: options.animate ?? true })
    if (previous !== id) {
      if (previous != null) this.fire('followend', { id: previous, reason: 'replaced' })
      this.fire('followstart', { id })
      this._onTrackedChange()
    }
    return true
  }

  unfollow(reason = 'api') {
    const id = this._followId
    if (id == null) return this
    this._followId = null
    this._followDirty = false
    this.fire('followend', { id, reason })
    this._onTrackedChange()
    return this
  }

  getFollowing() { return this._followId }

  addMarker(input) {
    const marker = this._createMarker(input)
    if (this._markers.has(marker.id)) throw new Error(`Marker ID "${marker.id}" sudah digunakan.`)
    this._markers.set(marker.id, marker)
    this._grid.insert(marker)
    this._ensureTexture(marker.icon)
    if (this._syncResidency(marker)) this._scheduleRender()
    return marker.id
  }

  updateMarker(id, changes = {}) {
    const current = this._markers.get(id)
    if (!current) return false
    if (this._applyUpdate(current, changes)) this._scheduleRender()
    return true
  }

  // Batch update: one scheduled render for many incoming WebSocket updates.
  // Atomic per item: an invalid item is skipped and reported, others still apply.
  updateMarkers(updates = []) {
    let updated = 0
    let skipped = 0
    let needsRender = false
    const errors = []
    for (const changes of updates) {
      const current = changes?.id != null ? this._markers.get(changes.id) : undefined
      if (!current) { skipped++; continue }
      try {
        if (this._applyUpdate(current, changes)) needsRender = true
        updated++
      } catch (error) {
        skipped++
        errors.push({ id: changes.id, error })
      }
    }
    if (needsRender) this._scheduleRender()
    return { updated, skipped, errors }
  }

  removeMarker(id) {
    const marker = this._markers.get(id)
    if (!marker) return false
    this._grid.remove(id)
    this._markers.delete(id)
    if (this._instances.remove(marker)) {
      this._labels.remove(marker)
      this._afterResidencyChange()
      this._scheduleRender()
    }
    this._syncTracked()
    return true
  }

  // Validates every input before replacing anything, so a bad item leaves the
  // current markers untouched.
  setMarkers(inputs = []) {
    const next = new Map()
    for (const input of inputs) {
      const marker = this._createMarker(input)
      if (next.has(marker.id)) throw new Error(`Marker ID duplikat "${marker.id}" di setMarkers().`)
      next.set(marker.id, marker)
    }
    this._markers = next
    this._grid.clear()
    const icons = new Set()
    for (const m of next.values()) {
      this._grid.insert(m)
      icons.add(m.icon)
    }
    for (const icon of icons) this._ensureTexture(icon)
    this._invalidate()
    this._syncTracked()
    return this
  }

  clearMarkers() {
    this._markers.clear()
    this._grid.clear()
    this._invalidate()
    this._syncTracked()
    return this
  }

  // After markers were replaced/removed: close the popup / stop following when
  // the vehicle is gone, otherwise refresh them at the vehicle's new position.
  _syncTracked() {
    if (this._vpId != null) {
      if (this._markers.has(this._vpId)) this._vpDirty = true
      else this.closeMarkerPopup()
    }
    if (this._followId != null) {
      if (this._markers.has(this._followId)) this._followDirty = true
      else this.unfollow('removed')
    }
    if (this._hoverId != null && !this._markers.has(this._hoverId)) this._setHover(null)
  }

  // Selected (popup/follow) vehicles always win label collisions.
  _onTrackedChange() {
    if (this._labelsActive()) this._invalidate()
  }

  _isTracked(id) { return id === this._vpId || id === this._followId }

  // Leaflet binds these with the layer as context and removes them on remove.
  getEvents() {
    const events = {
      move: this._scheduleRender,
      zoomend: this._onZoomEnd,
      // Leaflet fires viewreset right after zoomend on non-animated zooms; a
      // scheduled render (not a second synchronous one) is enough.
      viewreset: this._scheduleRender,
      resize: this._handleResize,
      click: this._onMapClick,
      mousemove: this._onMapMouseMove,
      mouseout: this._onMapMouseOut,
      dragstart: this._onDragStart,
    }
    if (this._zoomAnimated) events.zoomanim = this._onZoomAnim
    return events
  }

  onAdd(map) {
    this._map = map
    if (map.options.crs && map.options.crs !== this._crs) {
      this._crs = map.options.crs
      for (const m of this._markers.values()) this._project(m)
    }
    const className = `${this.options.canvasClassName} leaflet-zoom-${this._zoomAnimated ? 'animated' : 'hide'}`
    this._canvas = L.DomUtil.create('canvas', className)
    this._canvas.setAttribute('aria-hidden', 'true')
    this._canvas.style.pointerEvents = 'none'
    this._canvas.addEventListener('webglcontextlost', this._onContextLost)
    this._canvas.addEventListener('webglcontextrestored', this._onContextRestored)
    this.getPane().appendChild(this._canvas)
    // Web fonts may finish loading after labels were rasterized with a fallback.
    document.fonts?.addEventListener?.('loadingdone', this._onFontsLoaded)
    try {
      this._context = new WebGLContext(this._canvas, this.options.clearColor)
      this._ready = true
      this._uploadPendingTextures()
      this.fire('ready')
    } catch (error) {
      this.fire('error', { error })
      console.error('[WebGLLayer]', error)
    }
    this._invalidate()
    map.whenReady(this._handleResize, this)
  }

  onRemove() {
    if (this._frame != null) cancelAnimationFrame(this._frame)
    this._frame = null
    clearTimeout(this._labelTimer)
    this._labelTimer = null
    this.closeMarkerPopup()
    this.unfollow('removed')
    this._setHover(null)
    this._canvas?.removeEventListener('webglcontextlost', this._onContextLost)
    this._canvas?.removeEventListener('webglcontextrestored', this._onContextRestored)
    document.fonts?.removeEventListener?.('loadingdone', this._onFontsLoaded)
    // Keep decoded images and atlas canvases so re-adding the layer is cheap.
    for (const entry of this._textures.values()) {
      if (entry.texture) this._context?.deleteTexture(entry.texture)
      entry.texture = null
    }
    for (const page of this._atlas.pages) this._context?.deleteTexture(page.texture)
    this._atlas.dropTextures()
    this._context?.destroy()
    this._context = null
    this._ready = false
    this._contextLost = false
    this._zooming = false
    this._resident = null
    this._instances.clear()
    this._labels.clear()
    if (this._routes) { this._routes.uploaded = false; this._routes.selection = null }
    this._needsRebuild = true
    this._canvas?.remove()
    this._canvas = null
    this._map = null
  }

  // ---- marker bookkeeping -------------------------------------------------

  _createMarker(input) {
    const marker = this._project(normalizeMarker(input, this.options))
    // Upper bound for the picking search radius (never shrinks; that is fine).
    const radius = spriteRadius(marker)
    if (radius > this._maxSpriteRadius) this._maxSpriteRadius = radius
    return marker
  }

  // Stores CRS world coordinates at scale 1 (float64) on the marker.
  _project(marker) {
    const crs = this._crs
    if (crs === L.CRS.EPSG3857) return mercatorWorld(marker.lat, marker.lng, marker)
    const p = crs.latLngToPoint(L.latLng(marker.lat, marker.lng), 0)
    const s = crs.scale(0)
    marker.wx = p.x / s
    marker.wy = p.y / s
    return marker
  }

  // Fast path for the common realtime update ({ id, lat, lng, heading } with
  // plain numbers): validates and mutates the marker in place, no allocations.
  // Returns false when the general (normalizing) path is needed.
  _fastUpdate(m, changes) {
    for (const key in changes) {
      if (key !== 'id' && key !== 'lat' && key !== 'lng' && key !== 'heading') return false
    }
    const { lat = m.lat, lng = m.lng, heading = m.heading } = changes
    if (typeof lat !== 'number' || typeof lng !== 'number' || typeof heading !== 'number') return false
    if (!(lat >= -90 && lat <= 90) || !Number.isFinite(lng) || !Number.isFinite(heading)) return false
    const moved = lat !== m.lat || lng !== m.lng
    m.lat = lat
    m.lng = lng
    m.heading = ((heading % 360) + 360) % 360
    if (moved) this._project(m)
    return true
  }

  // Returns true when the change needs a render. Markers are updated in place:
  // the spatial grid and the instance slots hold references to them.
  _applyUpdate(m, changes) {
    let changed
    if (this._fastUpdate(m, changes)) {
      // Only position/heading changed: icon, label and style are untouched.
      this._grid.move(m)
      changed = this._syncResidency(m, false, false, true)
    } else {
      const previousIcon = m.icon
      const previousText = labelText(m)
      const previousPriority = m.labelPriority
      Object.assign(m, this._createMarker(mergeMarkerChanges(m, changes, m.id)))
      this._grid.move(m)
      if (m.icon !== previousIcon) this._ensureTexture(m.icon)
      const labelChanged = labelText(m) !== previousText || m.labelPriority !== previousPriority
      changed = this._syncResidency(m, m.icon !== previousIcon, labelChanged)
    }
    if (m.id === this._vpId) this._vpDirty = true
    if (m.id === this._followId) this._followDirty = true
    // Outside the resident area nothing is drawn, unless the popup or follow
    // target has to move along.
    return changed || this._isTracked(m.id)
  }

  _insideResident(m) {
    const r = this._resident
    return m.lat >= r.south && m.lat <= r.north && m.lng >= r.west && m.lng <= r.east
  }

  // Incrementally keeps the GPU slots in sync with one marker: rewrite its slot,
  // insert it (entering the resident area) or free its slot (leaving). Only falls
  // back to a full rebuild when its batch has no free slot. Returns true when a
  // render is needed.
  // `moveOnly` (position/heading changed) lets the sprite update skip the static
  // stream comparison.
  _syncResidency(m, iconChanged = false, labelChanged = false, moveOnly = false) {
    if (!this._resident) {
      this._needsRebuild = true
      return true
    }
    const sprites = this._instances
    const labels = this._labels
    const labelsActive = this._labelsActive()
    const wasResident = sprites.has(m)
    // A resident sprite with an unchanged icon is known to have its texture.
    const inside = this._insideResident(m) &&
      ((wasResident && !iconChanged) || this._isTextureReady(m.icon))

    if (wasResident && inside && !iconChanged) {
      sprites.update(m, moveOnly ? 1 : undefined)
      // A changed text needs a new atlas entry; drop the stale quad until the
      // next label refresh places it again.
      if (labelChanged) labels.remove(m)
      else labels.update(m)
      if (labelsActive) this._labelsDirty = true // re-declutter moving labels soon
      return true
    }
    if (wasResident) {
      sprites.remove(m)
      labels.remove(m)
    }
    if (inside) {
      if (!sprites.insert(m, m.icon)) this._needsRebuild = true
      else if (labelsActive) this._labelsDirty = true
    }
    if (!wasResident && !inside) return false
    this._afterResidencyChange()
    return true
  }

  // Too many holes waste vertex work and upload bandwidth: compact via rebuild.
  _afterResidencyChange() {
    const sprites = this._instances
    if (sprites.size > 64 && sprites.holeRatio > 0.5) this._needsRebuild = true
  }

  _invalidate() {
    this._needsRebuild = true
    this._scheduleRender()
  }

  _queryMarkers(south, west, north, east) {
    const markers = []
    // Leaflet bounds never wrap (west > east), but guard against it anyway.
    if (west > east) {
      for (const m of this._markers.values()) markers.push(m)
      return { markers, candidates: markers.length }
    }
    const items = this._grid.query(south, west, north, east)
    const source = items ?? this._markers.values()
    let candidates = 0
    for (const m of source) {
      candidates++
      if (m.lat >= south && m.lat <= north && m.lng >= west && m.lng <= east) markers.push(m)
    }
    return { markers, candidates }
  }

  // ---- labels ------------------------------------------------------------

  _labelStyle() {
    const o = this.options
    return { font: o.labelFont, color: o.labelColor, haloColor: o.labelHaloColor, haloWidth: o.labelHaloWidth }
  }

  _labelsActive(zoom = this._resident?.zoom) {
    return !!this.options.labels && zoom != null && zoom >= this.options.labelMinZoom
  }

  // Label center offset from the marker and rotation for the current
  // labelRotation mode (see labelLayout.js).
  _labelGeometry(m, entry) {
    return labelPlacement(m, entry.cssW, entry.cssH, this.options.labelRotation, this.options.labelOffset)
  }

  // Leaflet's default popup offset (7) puts the tip on the latlng; lift it to the
  // top of the rotated sprite.
  _popupOffset(m) {
    return L.point(0, 7 - spriteExtents(m).top)
  }

  // Visual-epsilon check of the sprite dynamic stream against the stored (last
  // uploaded) values: position within eps px, and a turn that moves the sprite's
  // farthest corner by less than eps px. (The static stream compares exactly.)
  _spriteUnchanged(d, i, m, buf) {
    const eps = this.options.updateEpsilonPx
    if (!(eps > 0)) return false
    const turn = Math.abs(d[i + 2] - m.heading)
    const maxTurnDeg = (eps / Math.max(1, spriteRadius(m))) * (180 / Math.PI)
    return Math.abs(d[i] - (m.wx - buf.originX) * buf.scale) < eps &&
      Math.abs(d[i + 1] - (m.wy - buf.originY) * buf.scale) < eps &&
      Math.min(turn, 360 - turn) < maxTurnDeg
  }

  // Label text changes go through a label refresh, so only geometry matters here.
  // A turn that moves the label's far end by less than eps also counts as unchanged.
  _labelUnchanged(d, i, m, buf) {
    const eps = this.options.updateEpsilonPx
    if (!(eps > 0)) return false
    const e = this._atlas.get(labelText(m))
    if (!e) return false
    const g = this._labelGeometry(m, e)
    const turn = Math.abs(d[i + 10] - g.rotation) % 360
    const maxTurnDeg = (eps / Math.max(1, e.cssW / 2)) * (180 / Math.PI)
    return Math.abs(d[i] - (m.wx - buf.originX) * buf.scale) < eps &&
      Math.abs(d[i + 1] - (m.wy - buf.originY) * buf.scale) < eps &&
      Math.abs(d[i + 2] - g.dx) < eps && Math.abs(d[i + 3] - g.dy) < eps &&
      Math.min(turn, 360 - turn) < maxTurnDeg
  }

  _writeLabel(d, i, m, buf) {
    const e = this._atlas.get(labelText(m))
    const g = e && this._labelGeometry(m, e)
    d[i] = (m.wx - buf.originX) * buf.scale
    d[i + 1] = (m.wy - buf.originY) * buf.scale
    d[i + 2] = g ? g.dx : 0
    d[i + 3] = g ? g.dy : 0
    d[i + 4] = e ? e.cssW : 0
    d[i + 5] = e ? e.cssH : 0
    d[i + 6] = e ? e.u0 : 0; d[i + 7] = e ? e.v0 : 0
    d[i + 8] = e ? e.u1 : 0; d[i + 9] = e ? e.v1 : 0
    d[i + 10] = g ? g.rotation : 0
  }

  // `markers` are the drawn (resident, texture-ready) sprites.
  _rebuildLabels(markers, originX, originY, scale, zoom) {
    if (!this._labelsActive(zoom)) {
      this._labels.clear()
      this._stats.labelCandidates = 0
      return
    }
    this._atlas.setDpr(window.devicePixelRatio || 1)
    const items = []
    const texts = new Set()
    for (const m of markers) {
      const text = labelText(m)
      if (!text) continue
      items.push(m)
      texts.add(text)
    }
    this._atlas.prepare(texts)

    // Stable sort: the popup/follow vehicle first, then higher labelPriority;
    // ties keep spatial order.
    const priority = (m) => (this._isTracked(m.id) ? Infinity : m.labelPriority)
    items.sort((a, b) => priority(b) - priority(a))
    let placed = items.filter((m) => this._atlas.get(labelText(m)))
    if (this.options.labelCollision) {
      // Rotated labels use their axis-aligned bounds: conservative, may hide a
      // few more labels than strictly necessary.
      const rects = placed.map((m) => {
        const e = this._atlas.get(labelText(m))
        const g = this._labelGeometry(m, e)
        const cx = (m.wx - originX) * scale + g.dx
        const cy = (m.wy - originY) * scale + g.dy
        return rotatedRectBounds(cx, cy, e.cssW, e.cssH, g.rotation)
      })
      placed = declutter(rects).map((i) => placed[i])
    }
    this._labels.rebuild(placed, originX, originY, scale, (m) => this._atlas.get(labelText(m))?.page)
    this._stats.labelCandidates = items.length

    // Picking search radius must also cover labels (they hang off the sprite).
    let extent = 0
    for (const m of placed) {
      const e = this._atlas.get(labelText(m))
      const g = this._labelGeometry(m, e)
      extent = Math.max(extent, Math.hypot(g.dx, g.dy) + Math.hypot(e.cssW, e.cssH) / 2)
    }
    this._maxLabelExtent = extent
  }

  _syncAtlasTextures() {
    const ctx = this._context
    this._atlas.flush((page, region) => {
      if (!page.texture) {
        page.texture = ctx.createAtlasTexture(page.canvas)
      } else if (!region) {
        ctx.updateTextureRegion(page.texture, 0, 0, page.canvas)
      } else {
        const pixels = page.ctx.getImageData(region.x, region.y, region.w, region.h)
        ctx.updateTextureRegion(page.texture, region.x, region.y, pixels)
      }
    })
  }

  _onFontsLoaded() {
    this._atlas.reset()
    this._invalidate()
  }

  // ---- interaction -------------------------------------------------------

  _onMapClick(e) {
    if (!this.options.interactive) return
    const touch = e.originalEvent?.pointerType === 'touch' || e.originalEvent?.type?.startsWith('touch')
    const tolerance = touch ? Math.max(this.options.hitTolerance, 10) : this.options.hitTolerance
    const id = this.pickAt(e.containerPoint, tolerance)
    if (id == null) return
    const marker = toPublicMarker(this._markers.get(id))
    this.fire('click', {
      id, marker, latlng: L.latLng(marker.lat, marker.lng),
      containerPoint: e.containerPoint, originalEvent: e.originalEvent,
    })
    if (this._vpContent) this.openMarkerPopup(id)
  }

  _onMapMouseMove(e) {
    if (!this.options.interactive || this._zooming || this._map?.dragging?.moving()) return
    this._setHover(this.pickAt(e.containerPoint), e)
  }

  _onMapMouseOut() { this._setHover(null) }

  _setHover(id, e) {
    if (id === this._hoverId) return
    const previous = this._hoverId
    this._hoverId = id
    if (previous != null) this.fire('mouseout', { id: previous })
    if (id != null) this.fire('mouseover', { id, containerPoint: e?.containerPoint, originalEvent: e?.originalEvent })
    const container = this._map?.getContainer()
    if (container) container.style.cursor = id != null ? 'pointer' : ''
  }

  _onDragStart() {
    if (this._followId != null) this.unfollow('drag')
  }

  _onVehiclePopupRemove() {
    const id = this._vpId
    this._vpId = null
    this._vpDirty = false
    if (id != null) {
      this.fire('popupclose', { id })
      this._onTrackedChange()
    }
  }

  // Runs at the start of a frame so many updates per frame cost one pan / one
  // popup reposition.
  _applyTracking() {
    if (this._followDirty && this._followId != null) {
      this._followDirty = false
      const m = this._markers.get(this._followId)
      if (m) {
        const duration = this.options.followDuration
        this._followPanning = true // the synchronous 'move' must not schedule another frame
        this._map.panTo([m.lat, m.lng], duration > 0
          ? { animate: true, duration, easeLinearity: 1, noMoveStart: true }
          : { animate: false })
        this._followPanning = false
      }
    }
    if (this._vpDirty && this._vpId != null && this._vpPopup) {
      this._vpDirty = false
      const m = this._markers.get(this._vpId)
      if (m) {
        this._vpPopup.options.offset = this._popupOffset(m)
        this._vpPopup.setLatLng([m.lat, m.lng])
        this._vpUpdate?.(toPublicMarker(m), this._vpPopup)
      }
    }
  }

  // ---- textures ----------------------------------------------------------

  _isTextureReady(url) { return !!this._textures.get(url)?.texture }

  _canUseGL() { return !!this._context && this._ready && !this._contextLost }

  // Images load as soon as an icon is first used (even before the layer is on a
  // map); the GPU texture is created whenever a usable context exists.
  _ensureTexture(url) {
    let entry = this._textures.get(url)
    if (!entry) {
      entry = { url, image: null, texture: null, loading: false, error: null }
      this._textures.set(url, entry)
    }
    if (entry.texture || entry.loading || entry.error) return entry
    if (entry.image) {
      this._uploadTexture(entry)
      return entry
    }
    entry.loading = true
    this._loadIconSource(url).then(
      (source) => {
        entry.loading = false
        if (this._textures.get(url) !== entry) return
        entry.image = source
        this._uploadTexture(entry)
      },
      (cause) => {
        entry.loading = false
        this._failTexture(entry, new Error(
          `Gagal memuat icon "${url}". Pastikan file ada dan URL dapat diakses.${cause?.message ? ` (${cause.message})` : ''}`,
        ))
      },
    )
    return entry
  }

  // PNG/JPG/WebP load as an <img>; SVG is rasterized onto a canvas at
  // svgRasterSize so it is sharp and has a well-defined size.
  _loadIconSource(url) {
    if (isSvgUrl(url)) return rasterizeSvg(url, this.options.svgRasterSize)
    return new Promise((resolve, reject) => {
      const image = new Image()
      image.crossOrigin = 'anonymous'
      image.decoding = 'async'
      image.onload = () => resolve(image)
      image.onerror = () => reject(null)
      image.src = url
    })
  }

  _failTexture(entry, error) {
    entry.error = error
    this.fire('textureerror', { url: entry.url, error })
    console.error('[WebGLLayer]', error)
  }

  _uploadTexture(entry) {
    if (!this._canUseGL() || entry.texture || !entry.image) return
    // A zero-sized source would make texImage2D fail with a GL error.
    const width = entry.image.naturalWidth ?? entry.image.width
    const height = entry.image.naturalHeight ?? entry.image.height
    if (!(width > 0 && height > 0)) {
      this._failTexture(entry, new Error(`Icon "${entry.url}" tidak memiliki ukuran yang valid.`))
      return
    }
    try {
      entry.texture = this._context.createTexture(entry.image)
      this._invalidate()
      this.fire('textureload', { url: entry.url })
    } catch (error) {
      entry.error = error
      this.fire('error', { error })
    }
  }

  _uploadPendingTextures() {
    for (const entry of this._textures.values()) {
      if (entry.image) this._uploadTexture(entry)
      else this._ensureTexture(entry.url)
    }
    for (const m of this._markers.values()) this._ensureTexture(m.icon)
  }

  // ---- WebGL context loss ------------------------------------------------

  _onContextLost(event) {
    event.preventDefault() // required for the browser to fire webglcontextrestored
    this._contextLost = true
    if (this._frame != null) cancelAnimationFrame(this._frame)
    this._frame = null
    for (const entry of this._textures.values()) entry.texture = null
    this._atlas.dropTextures()
    this._instances.clear()
    this._labels.clear()
    if (this._routes) { this._routes.uploaded = false; this._routes.selection = null } // GPU buffers are gone
    this._resident = null
    this._needsRebuild = true
    this.fire('contextlost')
  }

  _onContextRestored() {
    if (!this._context) return
    try {
      this._context.init()
    } catch (error) {
      this.fire('error', { error })
      return
    }
    this._contextLost = false
    this._uploadPendingTextures()
    this.fire('contextrestored')
    this._invalidate()
  }

  // ---- view handling -----------------------------------------------------

  _handleResize() {
    if (!this._map || !this._canvas || !this._context) return
    const size = this._map.getSize()
    this._context.resize(size.x, size.y, window.devicePixelRatio || 1)
    this._positionCanvas()
    this._scheduleRender()
  }

  _positionCanvas() {
    if (!this._map || !this._canvas) return
    const topLeft = this._map.containerPointToLayerPoint(L.point(0, 0))
    L.DomUtil.setPosition(this._canvas, topLeft)
    this._canvasLatLng = this._map.layerPointToLatLng(topLeft)
  }

  // Same technique as Leaflet's own animated layers: CSS-transform the last frame
  // towards the target zoom, then redraw once at zoomend.
  _onZoomAnim(e) {
    if (!this._canvas || !this._canvasLatLng) return
    this._zooming = true
    const scale = this._map.getZoomScale(e.zoom)
    const offset = this._map._latLngToNewLayerPoint(this._canvasLatLng, e.zoom, e.center)
    L.DomUtil.setTransform(this._canvas, offset, scale)
  }

  _onZoomEnd() {
    this._zooming = false
    if (this._frame != null) cancelAnimationFrame(this._frame)
    this._frame = null
    // Draw synchronously so the canvas never shows one frame with the transform
    // reset but stale content.
    this._render()
  }

  _scheduleRender() {
    if (!this._map || this._frame != null || this._zooming || this._followPanning) return
    this._frame = requestAnimationFrame(() => {
      this._frame = null
      this._render()
    })
  }

  _needsResidentRebuild(zoom) {
    const r = this._resident
    if (this._needsRebuild || !r || Math.abs(zoom - r.zoom) >= 1) return true
    if (this._labelsActive(zoom) !== this._labelsActive(r.zoom)) return true
    // Small margin so sprites near the edge are not cut off before a rebuild.
    const view = this._map.getBounds().pad(0.1)
    return view.getSouth() < r.south || view.getNorth() > r.north ||
      view.getWest() < r.west || view.getEast() > r.east
  }

  // Re-places labels for the current resident sprites (new arrivals, moved
  // vehicles, changed texts) without touching sprite slots. Throttled to
  // labelRefreshMs; a timer guarantees the last change is picked up.
  _refreshLabels() {
    const elapsed = performance.now() - this._lastLabelRefresh
    const wait = this.options.labelRefreshMs - elapsed
    if (wait > 0) {
      if (this._labelTimer == null) {
        this._labelTimer = setTimeout(() => {
          this._labelTimer = null
          this._scheduleRender()
        }, wait)
      }
      return
    }
    const sprites = this._instances
    const drawable = []
    for (const m of sprites.items()) drawable.push(m)
    this._rebuildLabels(drawable, sprites.originX, sprites.originY, sprites.scale, this._resident.zoom)
    this._labelsDirty = false
    this._lastLabelRefresh = performance.now()
  }

  _rebuildResident(zoom) {
    const rebuildStartedAt = performance.now()
    const bounds = this._map.getBounds().pad(this.options.residentPadding)
    let south = bounds.getSouth()
    let west = bounds.getWest()
    let north = bounds.getNorth()
    let east = bounds.getEast()
    let { markers, candidates } = this._queryMarkers(south, west, north, east)
    // Zoomed out, the padded view already holds most markers: make all of them
    // resident so panning never triggers another rebuild. Offscreen quads are
    // clipped cheaply by the GPU.
    const total = this._markers.size
    if (total <= this.options.residentAllMax && markers.length >= total * this.options.residentAllRatio) {
      markers = this._markers.values()
      candidates = total
      south = -90
      north = 90
      west = -Infinity
      east = Infinity
    }
    const origin = this._map.getCenter()
    const { wx: originX, wy: originY } = this._project({ lat: origin.lat, lng: origin.lng })
    const scale = this._crs.scale(zoom)
    // Few icons: an includes() over ready URLs is cheaper than a Map per marker.
    const readyIcons = []
    for (const [url, entry] of this._textures) if (entry.texture) readyIcons.push(url)
    const sprites = this._instances
    sprites.rebuild(markers, originX, originY, scale, (m) => (readyIcons.includes(m.icon) ? m.icon : null))
    if (this._labelsActive(zoom)) {
      this._rebuildLabels([...sprites.items()], originX, originY, scale, zoom)
    } else {
      this._rebuildLabels([], originX, originY, scale, zoom)
    }
    this._labelsDirty = false
    this._lastLabelRefresh = performance.now()
    this._resident = { south, west, north, east, zoom, origin }
    this._needsRebuild = false
    this._stats.candidateMarkers = candidates
    this._stats.rebuilds++
    this._stats.lastRebuildMs = performance.now() - rebuildStartedAt
  }

  _render() {
    if (!this._map || !this._canUseGL() || this._zooming) return
    const startedAt = performance.now()
    this._applyTracking()
    const size = this._map.getSize()
    const dpr = window.devicePixelRatio || 1
    this._context.resize(size.x, size.y, dpr)
    this._positionCanvas()

    const zoom = this._map.getZoom()
    let rebuildMs = 0
    if (this._needsResidentRebuild(zoom)) {
      const rebuildStart = performance.now()
      this._rebuildResident(zoom)
      rebuildMs = performance.now() - rebuildStart
    } else if (this._labelsDirty) {
      this._refreshLabels()
    }

    const ctx = this._context
    const gpuTiming = this.options.gpuTiming && ctx.gpuTimingSupported
    if (gpuTiming) ctx.beginGpuTimer()
    const sprites = this._instances
    const labels = this._labels
    let uploaded = 0
    for (const [pass, buf] of [['sprites', sprites], ['labels', labels]]) {
      buf.streams.forEach((stream, i) => {
        uploaded += ctx.uploadInstances(pass, i, stream.data, buf.count, buf.takeDirtyRanges(i))
      })
    }
    this._syncAtlasTextures()

    const r = this._resident
    const offset = this._map.latLngToContainerPoint(r.origin)
    const view = {
      width: size.x,
      height: size.y,
      offsetX: offset.x,
      offsetY: offset.y,
      scale: this._map.getZoomScale(zoom, r.zoom),
      dpr,
    }
    ctx.clear()
    // Routes first, so vehicles and labels are drawn on top of them.
    let drawCalls = this._drawRoutes(ctx, size, zoom, dpr)
    drawCalls += ctx.drawPass('sprites', sprites.batches.map((b) => ({
      texture: this._textures.get(b.key)?.texture, start: b.start, count: b.count,
    })), view)
    drawCalls += ctx.drawPass('labels', labels.batches.map((b) => ({
      texture: this._atlas.pages[b.key]?.texture, start: b.start, count: b.count,
    })), view)
    if (gpuTiming) ctx.endGpuTimer()

    const renderMs = performance.now() - startedAt
    if (this._lastRenderTime > 0) {
      const frameMs = startedAt - this._lastRenderTime
      if (frameMs > 0 && frameMs < 1000) {
        this._smoothedFrameMs = this._smoothedFrameMs
          ? this._smoothedFrameMs * 0.85 + frameMs * 0.15
          : frameMs
      }
    }
    this._lastRenderTime = startedAt
    Object.assign(this._stats, {
      totalMarkers: this._markers.size,
      residentMarkers: sprites.size,
      labels: labels.count,
      atlasPages: this._atlas.pages.length,
      drawCalls,
      uploadedBytes: uploaded,
      renderMs,
      rebuildMs,
      // GPU time of an earlier frame (queries resolve asynchronously); null if unavailable.
      gpuMs: gpuTiming ? ctx.pollGpuTimer() : null,
      fps: this._smoothedFrameMs > 0 ? 1000 / this._smoothedFrameMs : 0,
    })
    this.fire('render', { ...this._stats })
  }
}
