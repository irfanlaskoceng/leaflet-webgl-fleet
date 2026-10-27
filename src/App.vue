<script setup>
import { markRaw, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue'
import L from 'leaflet'
import { WebGLLayer } from './webgl/WebGLLayer.js'
import { createGpsJumpSimulator } from './sim/gpsJump.js'
import PlaybackPanel from './components/PlaybackPanel.vue'
import { dateFormat, fmtTime } from './components/playbackText.js'

const status = ref('Inisialisasi WebGL...')
const markerCount = ref(0)
const stats = ref({
  totalMarkers: 0, residentMarkers: 0, candidateMarkers: 0, drawCalls: 0,
  labels: 0, labelCandidates: 0, atlasPages: 0,
  uploadedBytes: 0, rebuilds: 0, renderMs: 0, fps: 0,
})
const selectedIcon = ref('/icons/car.png')
const labelsOn = ref(true)
// Zoom level from which labels are drawn (demo selector).
// Every zoom level the map supports (1–19); 15 keeps labels readable by default.
const LABEL_MIN_ZOOM_CHOICES = Array.from({ length: 19 }, (_, i) => i + 1)
const labelMinZoom = ref(15)
const isDev = import.meta.env.DEV
const following = ref(null)
const zoom = ref(null) // current map zoom, shown in the stats panel
let map
let layer
let timer
let heading = 0
// Demo vehicles that drift every tick to exercise partial (dirty-range) uploads.
let movingDemo = []

const MOVING_DEMO_COUNT = 1000

// ---- vehicle popup (built with DOM APIs, so data is never parsed as HTML) ----
let popupEls = null

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

function createVehiclePopup(marker) {
  const root = el('div', 'vehicle-popup')
  const title = el('div', 'vehicle-popup__title')
  const subtitle = el('div', 'vehicle-popup__subtitle')
  const rows = el('dl', 'vehicle-popup__rows')
  const fields = {}
  // In playback the popup also shows the replayed state; the live-demo trail
  // (Riwayat) does not apply there, the route is already on the map.
  const playback = playbackMode.value
  const fieldList = playback
    ? [
        ['status', 'Status'], ['speed', 'Kecepatan'], ['time', 'Waktu data'], ['points', 'Titik GPS'],
        ['heading', 'Heading'], ['position', 'Posisi'], ['type', 'Jenis'],
      ]
    : [['heading', 'Heading'], ['position', 'Posisi'], ['type', 'Jenis']]
  for (const [key, label] of fieldList) {
    rows.append(el('dt', null, label))
    fields[key] = rows.appendChild(el('dd'))
  }
  const followButton = el('button', 'vehicle-popup__follow')
  followButton.type = 'button'
  followButton.addEventListener('click', () => {
    if (layer.getFollowing() === popupEls.id) layer.unfollow()
    else layer.follow(popupEls.id)
  })
  const actions = el('div', 'vehicle-popup__actions')
  const historyButton = el('button', 'vehicle-popup__secondary')
  historyButton.type = 'button'
  historyButton.addEventListener('click', () => toggleHistory(popupEls.id))
  const detailButton = el('button', 'vehicle-popup__secondary', 'Detail')
  detailButton.type = 'button'
  detailButton.addEventListener('click', () => openDetail(popupEls.id))
  if (playback) {
    detailButton.style.gridColumn = '1 / -1' // the only action: full width
    actions.append(detailButton)
  }
  else actions.append(historyButton, detailButton)
  const note = el('div', 'vehicle-popup__note')
  root.append(title, subtitle, rows, followButton, actions, note)
  popupEls = { id: marker.id, title, subtitle, fields, followButton, historyButton, note }
  updateVehiclePopup(marker)
  return root
}

function updateVehiclePopup(marker) {
  if (!popupEls || popupEls.id !== marker.id) return
  popupEls.title.textContent = marker.name ?? marker.id
  popupEls.subtitle.textContent = marker.name ? marker.id : ''
  popupEls.fields.heading.textContent = `${marker.heading.toFixed(1)}°`
  popupEls.fields.position.textContent = `${marker.lat.toFixed(5)}, ${marker.lng.toFixed(5)}`
  popupEls.fields.type.textContent = vehicleType(marker)
  if (popupEls.fields.status) {
    const info = playbackInfo(marker.id)
    popupEls.fields.status.textContent = info?.stateText ?? '—'
    popupEls.fields.speed.textContent = speedText(info)
    popupEls.fields.time.textContent = info ? `${fmtTime(info.time)} WIB` : '—'
    popupEls.fields.points.textContent = pointsText(info)
  }
  syncFollowButton()
  syncHistoryButton()
}

// Replayed state of a playback vehicle (null outside playback).
function playbackInfo(id) {
  return playbackMode.value ? playbackPanel.value?.vehicleInfo(id) ?? null : null
}

// "passed / total" GPS points in the playback range (known once the vehicle's route has loaded).
function pointsText(info) {
  if (!info) return '—'
  if (!info.points) return 'memuat…'
  return `${info.points.passed.toLocaleString('id-ID')} / ${info.points.total.toLocaleString('id-ID')} dilewati`
}

function speedText(info) {
  return info?.speed != null && (info.state === 'moving' || info.state === 'stopped') ? `${info.speed.toFixed(0)} km/jam` : '—'
}

function vehicleType(marker) {
  return marker.icon.includes('truck') ? 'Truk' : marker.icon.includes('bus') ? 'Bus' : 'Mobil'
}

function syncHistoryButton() {
  if (!popupEls) return
  popupEls.historyButton.textContent = historyId.value === popupEls.id ? 'Sembunyikan riwayat' : 'Riwayat'
  popupEls.historyButton.classList.toggle('is-active', historyId.value === popupEls.id)
}

// ---- history (demo: positions received in this session; a real app would
// fetch the vehicle's stored track from the backend) ----
const HISTORY_MAX_POINTS = 300 // ~24 s at the demo's 80 ms tick
const historyById = new Map() // id -> { points: [[lat, lng]], updatedAt }
const historyId = ref(null)
let historyLine = null

function recordHistory(updates) {
  const now = Date.now()
  for (const u of updates) {
    if (u.lat == null || u.lng == null) continue
    let h = historyById.get(u.id)
    if (!h) {
      h = { points: [], updatedAt: now }
      historyById.set(u.id, h)
    }
    h.points.push([u.lat, u.lng])
    h.updatedAt = now
    // Trim in chunks so the array is not shifted on every point.
    if (h.points.length > HISTORY_MAX_POINTS + 50) h.points.splice(0, h.points.length - HISTORY_MAX_POINTS)
  }
  if (historyId.value && historyLine) {
    const h = historyById.get(historyId.value)
    if (h) historyLine.setLatLngs(h.points)
  }
}

function toggleHistory(id) {
  if (historyId.value === id) {
    hideHistory()
  } else {
    const points = historyById.get(id)?.points ?? []
    if (points.length < 2) {
      if (popupEls?.id === id) popupEls.note.textContent = 'Belum ada riwayat: kendaraan ini belum bergerak.'
      return
    }
    historyId.value = id
    if (!historyLine) historyLine = L.polyline([], { pane: 'historyPane', color: '#e11d48', weight: 4, opacity: 0.8 }).addTo(map)
    historyLine.setLatLngs(points)
    if (popupEls) popupEls.note.textContent = ''
  }
  syncHistoryButton()
}

function hideHistory() {
  historyId.value = null
  historyLine?.remove()
  historyLine = null
  syncHistoryButton()
}

// ---- detail panel ----
const detail = ref(null)
let detailId = null

function openDetail(id) {
  detailId = id
  refreshDetail()
}

function closeDetail() {
  detailId = null
  detail.value = null
}

function refreshDetail() {
  if (!detailId) return
  const m = layer.getMarker(detailId)
  if (!m) {
    closeDetail()
    return
  }
  const h = historyById.get(detailId)
  const info = playbackInfo(m.id)
  // Playback: the replayed state instead of the live demo's update/trail/GPS-jump rows.
  const stateRows = playbackMode.value
    ? [
        ['Status', info?.stateText ?? '—'],
        ['Kecepatan', speedText(info)],
        ['Waktu data', info ? `${fmtTime(info.time)} WIB, ${dateFormat.format(info.time)}` : '—'],
        ['Titik GPS (rentang)', info?.points ? info.points.total.toLocaleString('id-ID') : pointsText(info)],
        ['Sudah dilewati', info?.points ? info.points.passed.toLocaleString('id-ID') : '—'],
      ]
    : []
  const liveRows = playbackMode.value
    ? []
    : [
        ['Update terakhir', h ? new Date(h.updatedAt).toLocaleTimeString() : 'belum ada'],
        ['Titik riwayat', String(h?.points.length ?? 0)],
        ['GPS jump', gps.isJumping(m.id) ? 'sedang terjadi' : 'tidak'],
      ]
  detail.value = {
    title: m.name ?? m.id,
    rows: [
      ['ID', m.id],
      ...stateRows,
      ['Nama', m.name ?? '—'],
      ['Jenis', vehicleType(m)],
      ['Posisi', `${m.lat.toFixed(6)}, ${m.lng.toFixed(6)}`],
      ['Heading', `${m.heading.toFixed(1)}°`],
      ['Icon', m.icon.startsWith('data:') ? 'data URL' : m.icon],
      ['Ukuran', `${m.size[0]} × ${m.size[1]} px`],
      ['Warna', m.color.map((v) => v.toFixed(2)).join(', ')],
      ['Label', m.label === false ? 'disembunyikan' : (m.label ?? m.name ?? m.id)],
      ...liveRows,
    ],
    following: layer.getFollowing() === m.id,
  }
}

function syncFollowButton() {
  if (!popupEls) return
  const active = layer.getFollowing() === popupEls.id
  popupEls.followButton.textContent = active ? 'Berhenti mengikuti' : 'Ikuti kendaraan'
  popupEls.followButton.classList.toggle('is-active', active)
}

const baseVehicles = [
  { id: 'VH-001', lat: -6.2146, lng: 106.8451, heading: 0, icon: '/icons/car.png', size: [26, 42],color: [0, 0.75, 0.2, 1] },
  { id: 'VH-002', name: 'Truck 002', lat: -6.2088, lng: 106.8320, heading: 90, icon: '/icons/truck.png', size: [30, 46] },
  { id: 'VH-003', lat: -6.2250, lng: 106.8560, heading: 225, icon: '/icons/car.png', size: [26, 42] },
  { id: 'VH-004', name: 'Truck 004', lat: -6.2182, lng: 106.8270, heading: 315, icon: '/icons/truck.png', size: [30, 46] },
  // SVG icon (no width/height in the file) recolored with the tint.
  { id: 'VH-005', name: 'Bus 005', lat: -6.2120, lng: 106.8400, heading: 45, icon: '/icons/bus.svg', size: [24, 44], color: [0.95, 0.75, 0.2, 1] },
]

function syncStatus() {
  markerCount.value = layer?.getMarkerCount() ?? 0
  if (layer) stats.value = layer.getStats()
  status.value = layer?.isReady()
    ? `WebGL 2 aktif · ${markerCount.value.toLocaleString()} kendaraan`
    : 'Menunggu WebGL 2...'
}

function addManyVehicles() {
  const more = []
  const icons = ['/icons/car.png', '/icons/truck.png']
  for (let i = 0; i < 5000; i++) {
    more.push({
      id: `VH-${String(i + 100).padStart(4, '0')}`,
      // Trucks have a name (label "Truck 0101"); cars fall back to their ID.
      name: i % 2 ? `Truck ${String(i + 100).padStart(4, '0')}` : undefined,
      lat: -6.2146 + (Math.random() - 0.5) * 0.18,
      lng: 106.8451 + (Math.random() - 0.5) * 0.22,
      heading: Math.random() * 360,
      icon: icons[i % 2],
      size: i % 2 ? [18, 28] : [15, 24],
    })
  }
  layer.setMarkers([...baseVehicles, ...more])
  resetTruth()
  movingDemo = more.slice(0, MOVING_DEMO_COUNT).map(({ id, lat, lng, heading }) => ({ id, lat, lng, heading }))
  syncStatus()
}

function resetVehicles() {
  layer.setMarkers(baseVehicles)
  resetTruth()
  movingDemo = []
  syncStatus()
}

// ---- playback mode: replays history instead of the live simulation ----
const playbackMode = ref(false)
const mapLayer = shallowRef(null) // { map, layer } for the playback panel (not deep-reactive)
const playbackPanel = ref(null)
// Status/speed/time change even when the marker does not (e.g. a vehicle that
// stops), so the popup and detail are refreshed on a timer during playback.
const PLAYBACK_INFO_MS = 250
let playbackInfoTimer = null

function refreshPlaybackInfo() {
  refreshDetail()
  if (popupEls) {
    const m = layer.getMarker(popupEls.id)
    if (m) updateVehiclePopup(m)
  }
}

function enterPlayback() {
  clearInterval(timer)
  timer = null
  layer.closeMarkerPopup()
  layer.unfollow()
  hideHistory()
  closeDetail()
  if (gpsJumpOn.value) toggleGpsJump()
  playbackMode.value = true
  playbackInfoTimer = window.setInterval(refreshPlaybackInfo, PLAYBACK_INFO_MS)
}

function exitPlayback() {
  clearInterval(playbackInfoTimer)
  playbackInfoTimer = null
  layer.closeMarkerPopup()
  closeDetail()
  playbackMode.value = false
  resetVehicles()
  timer = window.setInterval(moveVehicles, 80)
}

function switchDemoIcon() {
  selectedIcon.value = selectedIcon.value === '/icons/car.png' ? '/icons/truck.png' : '/icons/car.png'
  layer.updateMarker('VH-001', { icon: selectedIcon.value })
}

// ---- benchmark (dev only; loaded on demand so it is not in the production bundle) ----
const bench = ref({ running: false, rows: [], visible: false })

async function runBench() {
  if (bench.value.running) return
  const { runBenchmark, formatResults } = await import('./bench/benchmark.js')
  bench.value = { running: true, rows: [], visible: true }
  clearInterval(timer)
  layer.closeMarkerPopup()
  layer.unfollow()
  try {
    const done = []
    const results = await runBenchmark(layer, map, {
      onProgress: (row) => {
        done.push(row)
        bench.value.rows = formatResults(done)
      },
    })
    bench.value.rows = formatResults(results)
    window.__benchResults = results
    console.table(bench.value.rows)
  } catch (error) {
    status.value = `Benchmark gagal: ${error.message}`
    console.error(error)
  } finally {
    bench.value.running = false
    resetVehicles()
    map.setView([-6.2146, 106.8451], 12, { animate: false })
    timer = window.setInterval(moveVehicles, 80)
  }
}

const LABEL_ROTATIONS = [
  { mode: 'none', text: 'horizontal' },
  { mode: 'heading-upright', text: 'ikut arah' },
  { mode: 'heading', text: 'ikut arah (bisa terbalik)' },
]
// true = hide overlapping labels (default), false = show every label even if they overlap.
const labelsTidy = ref(true)

function changeLabelMinZoom(event) {
  labelMinZoom.value = Number(event.target.value)
  layer.setLabelOptions({ labelMinZoom: labelMinZoom.value })
}

function toggleLabelCollision() {
  labelsTidy.value = !labelsTidy.value
  layer.setLabelOptions({ labelCollision: labelsTidy.value })
}

// An index, not the object: ref() would wrap the object in a reactive proxy.
const labelRotationIndex = ref(0)

function cycleLabelRotation() {
  labelRotationIndex.value = (labelRotationIndex.value + 1) % LABEL_ROTATIONS.length
  layer.setLabelOptions({ labelRotation: LABEL_ROTATIONS[labelRotationIndex.value].mode })
}

function toggleLabels() {
  labelsOn.value = !labelsOn.value
  layer.setLabelOptions({ labels: labelsOn.value })
}

// Dev-only: simulates a GPU reset to exercise the context-restore path.
function simulateContextLoss() {
  const canvas = document.querySelector('.leaflet-webgl-canvas')
  const ext = canvas?.getContext('webgl2')?.getExtension('WEBGL_lose_context')
  if (!ext) return
  ext.loseContext()
  setTimeout(() => ext.restoreContext(), 1000)
}

// ---- GPS jump simulation ----
// The demo keeps each moving vehicle's true position; with the simulation on,
// the map only receives what a glitchy GPS would report for it.
const gpsJumpOn = ref(false)
const gpsInfo = ref({ spikes: 0, holds: 0, active: 0, last: null })
const JUMP_COLOR = [1, 0.35, 0.35, 1]
const NORMAL_COLOR = [1, 1, 1, 1]
const FOCUS_ID = 'VH-001'
const FOCUS_JUMP_RATE = 0.02 // ~1 jump per 4 s at 80 ms ticks, so it is easy to watch
let gps = createGpsJumpSimulator({ seed: 2026 })
const highlighted = new Set()
const vh001Truth = { lat: baseVehicles[0].lat, lng: baseVehicles[0].lng }

function reportPoint(id, lat, lng, vehicleHeading) {
  const update = { id, lat, lng, heading: vehicleHeading }
  if (!gpsJumpOn.value) return update
  const point = gps.report(id, lat, lng, id === FOCUS_ID ? { rate: FOCUS_JUMP_RATE } : undefined)
  update.lat = point.lat
  update.lng = point.lng
  if (point.event?.kind === 'start') {
    update.color = JUMP_COLOR
    highlighted.add(id)
    gpsInfo.value.last = { id, type: point.event.type, distanceM: Math.round(point.event.distanceM) }
  } else if (point.event?.kind === 'end') {
    update.color = NORMAL_COLOR
    highlighted.delete(id)
  }
  return update
}

function syncGpsInfo() {
  gpsInfo.value = { ...gpsInfo.value, spikes: gps.stats.spikes, holds: gps.stats.holds, active: gps.stats.active }
}

function toggleGpsJump() {
  gpsJumpOn.value = !gpsJumpOn.value
  if (!gpsJumpOn.value) {
    // Positions snap back to the truth on the next tick; restore the colors now.
    layer.updateMarkers([...highlighted].map((id) => ({ id, color: NORMAL_COLOR })))
    highlighted.clear()
    gps = createGpsJumpSimulator({ seed: 2026 })
    gpsInfo.value = { spikes: 0, holds: 0, active: 0, last: null }
  }
}

function forceFocusJump() {
  if (!gpsJumpOn.value) gpsJumpOn.value = true
  gps.forceJump(FOCUS_ID, 'hold', 300)
}

function resetTruth() {
  historyById.clear()
  hideHistory()
  vh001Truth.lat = baseVehicles[0].lat
  vh001Truth.lng = baseVehicles[0].lng
  highlighted.clear()
}

function moveVehicles() {
  heading = (heading + 4) % 360
  const updates = []
  if (layer.getMarker(FOCUS_ID)) {
    vh001Truth.lat += Math.sin(heading * Math.PI / 180) * 0.000045
    vh001Truth.lng += Math.cos(heading * Math.PI / 180) * 0.000045
    updates.push(reportPoint(FOCUS_ID, vh001Truth.lat, vh001Truth.lng, heading))
  }
  const b = layer.getMarker('VH-002')
  if (b) updates.push({ id: b.id, heading: (b.heading + 1.5) % 360 })
  for (const v of movingDemo) {
    v.heading = (v.heading + (Math.random() - 0.5) * 10 + 360) % 360
    const rad = v.heading * Math.PI / 180
    v.lat += Math.cos(rad) * 0.00003
    v.lng += Math.sin(rad) * 0.00003
    updates.push(reportPoint(v.id, v.lat, v.lng, v.heading))
  }
  if (updates.length) {
    layer.updateMarkers(updates)
    recordHistory(updates)
  }
  refreshDetail()
  if (gpsJumpOn.value) syncGpsInfo()
}

onMounted(() => {
  map = L.map('map').setView([-6.2146, 106.8451], 12)
  zoom.value = map.getZoom()
  map.on('zoomend', () => { zoom.value = map.getZoom() })
  // Below overlayPane (z-index 400, where the WebGL canvas lives): trails stay under the vehicles.
  map.createPane('historyPane').style.zIndex = '350'
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map)

  layer = new WebGLLayer({ defaultIcon: '/icons/car.png', defaultSize: [26, 42], labelMinZoom: labelMinZoom.value })
  layer.on('ready contextrestored render', syncStatus)
  layer.on('contextlost', () => { status.value = 'WebGL context hilang, menunggu restore...' })
  layer.on('error', ({ error }) => { status.value = `WebGL error: ${error?.message ?? error}` })
  layer.on('textureerror', ({ url }) => { status.value = `Icon gagal dimuat: ${url}` })
  layer.bindMarkerPopup(createVehiclePopup, { update: updateVehiclePopup, minWidth: 190 })
  // Switching to another vehicle closes the previous popup after the new one is
  // built: only forget the elements of the popup that actually closed.
  layer.on('popupclose', ({ id }) => { if (popupEls?.id === id) popupEls = null })
  layer.on('followstart followend', () => {
    following.value = layer.getFollowing()
    syncFollowButton()
  })
  layer.addTo(map)
  layer.setMarkers(baseVehicles)
  timer = window.setInterval(moveVehicles, 80)
  syncStatus()
  mapLayer.value = markRaw({ map, layer })
  if (isDev) Object.assign(window, { __map: map, __webglLayer: layer })
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  if (playbackInfoTimer) clearInterval(playbackInfoTimer)
  if (layer) layer.remove()
  if (map) map.remove()
})
</script>

<template>
  <main class="app">
    <header class="toolbar">
      <div class="brand">Leaflet WebGL Fleet</div>
      <div class="status">{{ status }}</div>
      <button v-if="following" class="following" @click="layer.unfollow()">Mengikuti {{ following }} · Stop</button>
      <button v-if="!playbackMode" class="primary" @click="enterPlayback">▶ Playback history</button>
      <template v-if="!playbackMode">
        <button class="primary" @click="addManyVehicles">Tambah 5.000 kendaraan</button>
        <button @click="switchDemoIcon">Ganti icon VH-001</button>
      </template>
      <button @click="toggleLabels">Label: {{ labelsOn ? 'on' : 'off' }}</button>
      <label class="toolbar-select">
        Label mulai zoom
        <select :value="labelMinZoom" @change="changeLabelMinZoom">
          <option v-for="z in LABEL_MIN_ZOOM_CHOICES" :key="z" :value="z">{{ z }}</option>
        </select>
      </label>
      <button @click="toggleLabelCollision">Tampil label: {{ labelsTidy ? 'rapi' : 'semua' }}</button>
      <button @click="cycleLabelRotation">Arah label: {{ LABEL_ROTATIONS[labelRotationIndex].text }}</button>
      <template v-if="!playbackMode">
        <button :class="{ 'gps-on': gpsJumpOn }" @click="toggleGpsJump">GPS jump: {{ gpsJumpOn ? 'on' : 'off' }}</button>
        <button @click="forceFocusJump">Paksa jump VH-001</button>
        <span v-if="gpsJumpOn" class="gps-info">
          {{ gpsInfo.spikes }} spike · {{ gpsInfo.holds }} hold · {{ gpsInfo.active }} aktif
          <template v-if="gpsInfo.last">· terakhir {{ gpsInfo.last.id }} {{ gpsInfo.last.type }} {{ gpsInfo.last.distanceM }} m</template>
        </span>
        <button @click="resetVehicles">Reset</button>
      </template>
      <button v-if="isDev" @click="simulateContextLoss">Simulasi context loss</button>
      <button v-if="isDev && !playbackMode" :disabled="bench.running" @click="runBench">{{ bench.running ? 'Benchmark berjalan…' : 'Benchmark' }}</button>
    </header>
    <PlaybackPanel v-if="playbackMode && mapLayer" ref="playbackPanel" :map="mapLayer.map" :layer="mapLayer.layer" @close="exitPlayback" />
    <div class="stats-panel" aria-live="polite">
      <div><span>Total</span><strong>{{ stats.totalMarkers.toLocaleString() }}</strong></div>
      <div><span>Di GPU</span><strong>{{ stats.residentMarkers.toLocaleString() }}</strong></div>
      <div><span>Label</span><strong>{{ stats.labels.toLocaleString() }} / {{ stats.labelCandidates.toLocaleString() }}</strong></div>
      <div><span>Draw calls</span><strong>{{ stats.drawCalls }}</strong></div>
      <div><span>Upload/frame</span><strong>{{ (stats.uploadedBytes / 1024).toFixed(1) }} KB</strong></div>
      <div><span>Rebuild</span><strong>{{ stats.rebuilds.toLocaleString() }}</strong></div>
      <div><span>Render CPU</span><strong>{{ stats.renderMs.toFixed(2) }} ms</strong></div>
      <div><span>FPS peta</span><strong>{{ stats.fps ? stats.fps.toFixed(1) : '—' }}</strong></div>
      <div><span>Zoom</span><strong>{{ zoom ?? '—' }}</strong></div>
      <div>
        <span>Label di zoom ini</span>
        <strong>{{ !labelsOn ? 'off' : zoom >= labelMinZoom ? 'tampil' : `mulai ${labelMinZoom}` }}</strong>
      </div>
    </div>
    <div id="map" aria-label="Peta kendaraan WebGL"></div>
    <aside v-if="detail" class="detail-panel" aria-label="Detail kendaraan">
      <header>
        <strong>{{ detail.title }}</strong>
        <button type="button" aria-label="Tutup detail" @click="closeDetail">×</button>
      </header>
      <dl>
        <template v-for="[label, value] in detail.rows" :key="label">
          <dt>{{ label }}</dt>
          <dd>{{ value }}</dd>
        </template>
      </dl>
      <div class="detail-panel__actions">
        <button
          type="button"
          :style="playbackMode ? { gridColumn: '1 / -1' } : null"
          @click="detail.following ? layer.unfollow() : layer.follow(detailId)"
        >
          {{ detail.following ? 'Berhenti mengikuti' : 'Ikuti' }}
        </button>
        <button v-if="!playbackMode" type="button" @click="toggleHistory(detailId)">{{ historyId === detailId ? 'Sembunyikan riwayat' : 'Riwayat' }}</button>
      </div>
    </aside>
    <section v-if="bench.visible" class="bench-panel" aria-live="polite">
      <header>
        <strong>Benchmark</strong>
        <span v-if="bench.running">berjalan… ({{ bench.rows.length }} hasil)</span>
        <button v-else @click="bench.visible = false">Tutup</button>
      </header>
      <div class="bench-panel__scroll">
        <table>
          <thead><tr><th>N</th><th>Skenario</th><th>p50 ms</th><th>p95 ms</th><th>max ms</th><th>Lainnya</th></tr></thead>
          <tbody>
            <tr v-for="(row, i) in bench.rows" :key="i">
              <td>{{ row.N.toLocaleString() }}</td><td>{{ row.scenario }}</td><td>{{ row['p50 ms'] }}</td>
              <td>{{ row['p95 ms'] }}</td><td>{{ row['max ms'] }}</td><td class="extra">{{ row.extra }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <div class="help">
      <strong>Leaflet WebGL Fleet:</strong> dioptimasi untuk 10 ribu–100 ribu kendaraan (tombol <code>Benchmark</code> di mode dev). Klik kendaraan atau labelnya untuk membuka popup, lalu <code>Ikuti kendaraan</code> agar peta mengikutinya
      (berhenti otomatis saat peta di-drag). Label (nama seperti <code>Truck 002</code> atau ID seperti <code>VH-001</code>) tampil mulai zoom
      <code>{{ labelMinZoom }}</code>. VH-001 dan 1.000 kendaraan demo bergerak tiap 80 ms.
    </div>
  </main>
</template>
