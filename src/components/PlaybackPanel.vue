<script setup>
// Demo UI for the playback engine: timeline, speed, vehicle count, selected
// vehicle inspector and diagnostics. History comes from the synthetic source
// (a stand-in for a backend history API) or, in dev, from the HTTP source
// talking to the mock API served by the Vite dev server (dev/mockHistoryApi.js).
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { PlaybackEngine } from '../playback/PlaybackEngine.js'
import { createSyntheticSource } from '../playback/syntheticSource.js'
import { createWorkerSyntheticSource } from '../playback/workerSource.js'
import { createHttpSource, fetchVehicles } from '../playback/httpSource.js'
import { STATE_TEXT, dateFormat, fmtTime } from './playbackText.js'

const props = defineProps({
  layer: { type: Object, required: true },
  map: { type: Object, required: true },
})
const emit = defineEmits(['close'])

const CENTER = [-6.2146, 106.8451]
const DAY_START = Date.UTC(2026, 9, 22, 1, 0, 0) // 22 Okt 2026 08:00 WIB
const DURATIONS = [
  { label: '1 jam', ms: 60 * 60 * 1000 },
  { label: '2 jam', ms: 2 * 60 * 60 * 1000 },
  { label: '6 jam', ms: 6 * 60 * 60 * 1000 },
]
const COUNTS = [1, 10, 100, 1000, 5000, 10000]
const SPEEDS = [1, 2, 5, 10, 30, 60, 300]
const ICONS = [
  { icon: '/icons/car.png', size: [22, 36] },
  { icon: '/icons/truck.png', size: [24, 38] },
  { icon: '/icons/bus.svg', size: [20, 38] },
]
const ICON_BY_TYPE = { car: ICONS[0], truck: ICONS[1], bus: ICONS[2] }
// Where history comes from. The HTTP option needs the dev server's mock API.
const SOURCES = [
  { value: 'worker', label: 'Sintetis (Worker)' },
  { value: 'main', label: 'Sintetis (main thread)' },
  ...(import.meta.env.DEV ? [{ value: 'http', label: 'HTTP /api (mock)' }] : []),
]
const API_BASE = '/api'
const UI_INTERVAL_MS = 150 // refresh the Vue UI a few times per second, not every frame

const vehicleCount = ref(100)
const durationIndex = ref(1)
const speed = ref(10)
const sourceMode = ref('worker')
const sourceError = ref(null)
const diag = ref(null)
const selected = ref(null) // { index, id }
const inspector = ref(null)
// Routes are shown only for the selected vehicle, at full resolution (every
// recorded point, no simplification), so what you see is the real data.
const ROUTE_MODES = [
  { value: 'selected', label: 'Kendaraan terpilih' },
  { value: 'off', label: 'Off' },
]
const routeMode = ref('selected')
// Direction marker drawn at every point of the route.
const MARKERS = [
  { value: 'chevron', label: 'Chevron ›' },
  { value: 'triangle', label: 'Segitiga ▲' },
  { value: 'dot', label: 'Bulatan ●' },
  { value: 'image', label: 'Gambar PNG' },
  { value: 'none', label: 'Off' },
]
const ROUTE_ARROW_ICON = '/icons/route-arrow.png' // points up, like the vehicle icons
const routeMarker = ref('chevron')
const routeStatus = ref({ building: false, stats: null, error: null })

let engine = null
let lastUi = 0


// Aim for ~500k points per chunk (1 Hz data) so one chunk loads quickly at any fleet size.
function chunkMsFor(count) {
  return Math.min(15 * 60 * 1000, Math.max(60 * 1000, Math.round(500000 / count) * 1000))
}

// Synthetic source and vehicle list, generated locally.
function syntheticSetup(count, start) {
  const sourceOptions = { vehicleCount: count, seed: 2026, center: CENTER, startTime: start }
  // Build chunks in a Web Worker so the map never stalls (or on the main thread to compare).
  const source = sourceMode.value === 'worker' && typeof Worker !== 'undefined'
    ? createWorkerSyntheticSource(sourceOptions)
    : createSyntheticSource(sourceOptions)
  const vehicles = Array.from({ length: count }, (_, i) => ({
    id: `PB-${String(i + 1).padStart(5, '0')}`,
    ...ICONS[i % ICONS.length],
  }))
  return { source, vehicles }
}

// HTTP source: vehicle list from GET /vehicles, history from the API. The mock
// API takes `count` as its fleet filter; a real backend would take e.g. a fleet id.
async function httpSetup(count) {
  const query = { count }
  const list = await fetchVehicles({ baseUrl: API_BASE, query })
  const source = createHttpSource({ baseUrl: API_BASE, vehicleIds: list.map((v) => v.id), query })
  const vehicles = list.map((v) => ({
    id: v.id,
    ...(typeof v.name === 'string' && v.name ? { name: v.name } : {}),
    ...(ICON_BY_TYPE[v.type] ?? ICONS[0]),
  }))
  return { source, vehicles }
}

let buildToken = 0
async function build() {
  const token = ++buildToken
  const wasPlaying = engine?.clock.playing ?? false
  const time = engine?.clock.time
  engine?.destroy()
  engine = null
  selected.value = null
  inspector.value = null
  routeStatus.value = { building: false, stats: null, error: null }
  sourceError.value = null
  const count = vehicleCount.value
  const start = DAY_START
  const end = DAY_START + DURATIONS[durationIndex.value].ms
  let setup
  try {
    setup = sourceMode.value === 'http' ? await httpSetup(count) : syntheticSetup(count, start)
  } catch (error) {
    if (token === buildToken) sourceError.value = error.message
    return
  }
  if (token !== buildToken) { setup.source.destroy?.(); return } // superseded while loading
  const { source, vehicles } = setup
  engine = new PlaybackEngine({
    layer: props.layer, source, vehicles, start, end,
    chunkMs: chunkMsFor(count),
    onFrame: onFrame,
  })
  engine.setSpeed(speed.value)
  if (time != null) engine.seek(Math.min(time, end))
  engine.start({ lat: CENTER[0], lng: CENTER[1] })
  if (wasPlaying) engine.play()
  if (import.meta.env.DEV) window.__playback = engine
}

// Loads the selected vehicle's exact route (every point over the range).
async function syncRoute() {
  const forEngine = engine
  if (!forEngine) return
  if (routeMode.value === 'off' || !selected.value) {
    forEngine.clearVehicleRoute()
    routeStatus.value = { building: false, stats: null, error: null }
    return
  }
  routeStatus.value = { building: true, stats: null, error: null }
  try {
    const stats = await forEngine.showVehicleRoute(selected.value.index, { origin: { lat: CENTER[0], lng: CENTER[1] } })
    if (forEngine !== engine || !stats) return // superseded (rebuild or another selection)
    routeStatus.value = { building: false, stats, error: null }
  } catch (error) {
    if (forEngine !== engine || error?.name === 'AbortError') return
    routeStatus.value = { building: false, stats: null, error: error.message }
  }
}

function onFrame(d) {
  const now = performance.now()
  if (now - lastUi < UI_INTERVAL_MS) return
  lastUi = now
  diag.value = {
    ...d, counts: { ...d.counts }, route: props.layer.getRouteStats(),
    selectedPoints: selected.value ? engine.pointProgress(selected.value.index) : null,
  }
  if (selected.value) inspector.value = engine.inspect(selected.value.index)
}

function onSlider(event) {
  engine?.seek(Number(event.target.value))
}

function selectVehicle({ id }) {
  const index = engine?.vehicles.findIndex((v) => v.id === id) ?? -1
  if (index < 0) return
  selected.value = { index, id }
  inspector.value = engine.inspect(index)
}

function clearSelection() {
  selected.value = null
}

function toggleFollow() {
  if (!selected.value) return
  if (props.layer.getFollowing() === selected.value.id) props.layer.unfollow()
  else props.layer.follow(selected.value.id)
}

watch(speed, (v) => engine?.setSpeed(v))
watch(routeMarker, (v) => props.layer.setRouteOptions(
  v === 'none' ? { arrows: 'none' } : { arrows: 'all', arrowShape: v, arrowIcon: ROUTE_ARROW_ICON },
), { immediate: true })
watch([routeMode, selected], syncRoute)
watch([vehicleCount, durationIndex, sourceMode], build)

onMounted(() => {
  build()
  props.layer.on('click', selectVehicle)
})

onBeforeUnmount(() => {
  props.layer.off('click', selectVehicle)
  props.layer.unfollow()
  engine?.destroy()
  engine = null
  props.layer.clearRoutes()
})

// Playback state of one vehicle at the current playback time, for the vehicle
// popup/detail outside this panel: { state, stateText, speed (km/h | null), time } or null.
let indexById = null
let indexFor = null
function vehicleInfo(id) {
  if (!engine) return null
  if (indexFor !== engine) {
    indexById = new Map(engine.vehicles.map((v, i) => [v.id, i]))
    indexFor = engine
  }
  const index = indexById.get(id)
  if (index == null) return null
  const info = engine.inspect(index)
  return {
    state: info.state, stateText: STATE_TEXT[info.state] ?? '—', speed: info.speed ?? null, time: engine.clock.time,
    points: engine.pointProgress(index), // { total, passed } once this vehicle's route is loaded, else null
  }
}

defineExpose({ engine: () => engine, vehicleInfo })
</script>

<template>
  <section class="playback" aria-label="Playback history kendaraan">
    <div class="playback__row">
      <button class="primary playback__play" type="button" @click="engine?.toggle()">
        {{ diag?.playing ? '⏸ Pause' : '▶ Play' }}
      </button>
      <button type="button" @click="engine?.stop()">⏹ Stop</button>
      <div class="playback__time">
        <strong>{{ diag ? fmtTime(diag.time) : '--:--:--' }}</strong>
        <span>{{ diag ? dateFormat.format(diag.time) : '' }} WIB</span>
      </div>
      <input
        class="playback__slider"
        type="range"
        :min="diag?.start ?? 0"
        :max="diag?.end ?? 1"
        step="1000"
        :value="diag?.time ?? 0"
        aria-label="Waktu playback"
        @input="onSlider"
      >
      <span class="playback__range">{{ diag ? `${fmtTime(diag.start)} – ${fmtTime(diag.end)}` : '' }}</span>
    </div>

    <div class="playback__row playback__controls">
      <label>Kecepatan
        <select v-model.number="speed">
          <option v-for="s in SPEEDS" :key="s" :value="s">{{ s }}×</option>
        </select>
      </label>
      <label>Kendaraan
        <select v-model.number="vehicleCount">
          <option v-for="c in COUNTS" :key="c" :value="c">{{ c.toLocaleString('id-ID') }}</option>
        </select>
      </label>
      <label>Rentang
        <select v-model.number="durationIndex">
          <option v-for="(d, i) in DURATIONS" :key="d.label" :value="i">{{ d.label }}</option>
        </select>
      </label>
      <label>Rute
        <select v-model="routeMode">
          <option v-for="m in ROUTE_MODES" :key="m.value" :value="m.value">{{ m.label }}</option>
        </select>
      </label>
      <label>Penanda arah
        <select v-model="routeMarker">
          <option v-for="m in MARKERS" :key="m.value" :value="m.value">{{ m.label }}</option>
        </select>
      </label>
      <label title="Sumber history: sintetis (Worker atau main thread), atau API HTTP (mock di server dev)">Sumber data
        <select v-model="sourceMode">
          <option v-for="s in SOURCES" :key="s.value" :value="s.value">{{ s.label }}</option>
        </select>
      </label>
      <span v-if="sourceError" class="playback__loading">sumber data gagal: {{ sourceError }}</span>
      <span v-if="routeStatus.building" class="playback__loading">membangun rute…</span>
      <span v-else-if="routeStatus.error" class="playback__loading">rute gagal: {{ routeStatus.error }}</span>
      <span v-if="diag?.pending" class="playback__loading">memuat history… ({{ diag.pending }} chunk)</span>
      <span v-if="diag?.failures" class="playback__loading">gagal memuat chunk: {{ diag.failures }}× (dicoba ulang)</span>
      <button class="playback__close" type="button" @click="emit('close')">Keluar playback</button>
    </div>

    <div v-if="selected" class="playback__inspector">
      <strong>{{ selected.id }}</strong>
      <span>{{ STATE_TEXT[inspector?.state] ?? '—' }}</span>
      <span v-if="inspector?.speed != null">{{ inspector.speed.toFixed(0) }} km/jam</span>
      <span v-if="inspector?.heading != null">{{ inspector.heading.toFixed(1) }}°</span>
      <span v-if="inspector?.lat != null">{{ inspector.lat.toFixed(5) }}, {{ inspector.lng.toFixed(5) }}</span>
      <button type="button" @click="toggleFollow">{{ layer.getFollowing() === selected.id ? 'Berhenti ikuti' : 'Ikuti' }}</button>
      <button type="button" @click="clearSelection">×</button>
    </div>
    <div v-else class="playback__hint">
      Klik kendaraan di peta untuk melihat detail dan rute aslinya (semua titik GPS, tanpa penyederhanaan).
    </div>

    <dl v-if="diag" class="playback__diag">
      <div><dt>Bergerak / berhenti</dt><dd>{{ diag.counts.moving.toLocaleString('id-ID') }} / {{ diag.counts.stopped.toLocaleString('id-ID') }}</dd></div>
      <div><dt>Tanpa sinyal / berakhir</dt><dd>{{ diag.counts.gap }} / {{ diag.counts.ended }}</dd></div>
      <div><dt>Belum ada data / memuat</dt><dd>{{ diag.counts.hidden }} / {{ diag.counts.loading }}</dd></div>
      <div title="Jumlah titik history semua kendaraan yang sedang ada di memori (hanya potongan waktu di sekitar playback)"><dt>Titik di memori (semua kendaraan)</dt><dd>{{ diag.points.toLocaleString('id-ID') }}</dd></div>
      <div><dt>Memori history</dt><dd>{{ diag.memoryMB.toFixed(1) }} / {{ diag.budgetMB.toFixed(0) }} MB</dd></div>
      <div><dt>Chunk dimuat</dt><dd>{{ diag.chunksLoaded }} / {{ diag.chunksTotal }}</dd></div>
      <div><dt>Interpolasi / apply</dt><dd>{{ diag.sampleMs.toFixed(2) }} / {{ diag.applyMs.toFixed(2) }} ms</dd></div>
      <div><dt>Load / abort / evict</dt><dd>{{ diag.loads }} / {{ diag.aborts }} / {{ diag.evictions }}</dd></div>
      <template v-if="routeStatus.stats">
        <div><dt>Titik GPS {{ selected?.id }}</dt><dd>{{ routeStatus.stats.points.toLocaleString('id-ID') }} dalam rentang</dd></div>
        <div><dt>Sudah dilewati</dt><dd>{{ diag.selectedPoints ? `${diag.selectedPoints.passed.toLocaleString('id-ID')} / ${diag.selectedPoints.total.toLocaleString('id-ID')}` : '—' }}</dd></div>
        <div><dt>Segmen / putus (gap)</dt><dd>{{ routeStatus.stats.segments.toLocaleString('id-ID') }} / {{ routeStatus.stats.gaps }}</dd></div>
        <div><dt>Memori GPU rute</dt><dd>{{ (routeStatus.stats.bytes / 1024).toFixed(0) }} KB</dd></div>
        <div><dt>Bangun rute</dt><dd>{{ routeStatus.stats.buildMs }} ms</dd></div>
      </template>
    </dl>
  </section>
</template>
