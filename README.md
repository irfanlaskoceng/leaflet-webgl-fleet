# leaflet-webgl-fleet

Layer Leaflet untuk menampilkan **puluhan ribu kendaraan realtime** dengan WebGL 2: sprite berputar sesuai arah,
label teks, klik/popup, follow, dan update parsial yang efisien. Ditulis dengan WebGL 2 native (tanpa PixiJS atau
`leaflet-webgl-markers`), dengan demo Vue 3.

## Fitur

- **Rendering cepat**: instanced rendering, proyeksi di GPU (pan tanpa upload ulang), dan hanya kendaraan yang berubah
  yang dikirim ke GPU. Diuji sampai 100 ribu kendaraan.
- **Icon PNG/JPG/WebP/SVG**, berputar sesuai heading, bisa diwarnai per kendaraan tanpa texture baru.
- **Label teks** (nama atau ID) dengan atlas texture, penghindaran tumpukan, batas zoom, dan opsi ikut arah kendaraan.
- **Interaksi**: klik dan hover kendaraan/label, popup yang ikut bergerak, dan mode follow.
- **Tahan banting**: pemulihan otomatis saat WebGL context hilang, animasi zoom mulus, validasi data per kendaraan.

## Memulai

Kebutuhan: Node.js 20+ dan browser dengan WebGL 2.

```bash
npm install
npm run dev       # dev server Vite
npm run build     # build produksi ke dist/
npm run preview   # jalankan hasil build
npm test          # unit test (Vitest)
```

Peta demo memakai tile OpenStreetMap, jadi memerlukan koneksi internet.

## Penggunaan dasar

```js
import L from 'leaflet'
import { WebGLLayer } from './webgl/WebGLLayer.js'

const map = L.map('map').setView([-6.2146, 106.8451], 13)
const layer = new WebGLLayer({ defaultIcon: '/icons/car.png', defaultSize: [26, 42] }).addTo(map)

layer.addMarker({ id: 'VH-049', name: 'Truck 049', lat: -6.2131, lng: 106.7625, heading: 270, icon: '/icons/truck.png', size: [30, 46] })
layer.updateMarker('VH-049', { lat: -6.214, lng: 106.763, heading: 285 })
layer.removeMarker('VH-049')
```

### Data kendaraan

| Field | Keterangan |
| --- | --- |
| `id` | Wajib unik dan tetap. Gunakan tipe yang konsisten: `49` dan `"49"` dianggap berbeda. |
| `lat`, `lng` | Posisi. Alias: `latlng` (objek `{ lat, lng }` atau array `[lat, lng]`). |
| `heading` | Derajat searah jarum jam: `0` utara, `90` timur, `180` selatan, `270` barat. Alias: `rotation`. |
| `icon` | URL PNG/JPG/WebP/SVG atau data URL. Alias: `iconUrl`. Default: opsi `defaultIcon`. |
| `size` | `[lebar, tinggi]` dalam piksel layar, atau satu angka untuk persegi. Tinggi = arah depan kendaraan. |
| `color` | Warna pengali `[r, g, b, a]`, nilai 0–1. Default `[1, 1, 1, 1]` (warna asli icon). |
| `anchor` | Titik posisi pada icon, 0–1. `[0.5, 0.5]` tengah, `[0.5, 1]` tengah-bawah. |
| `name` | Nama yang ditampilkan sebagai label, misalnya `"Truck 049"`. |
| `label` | Teks label eksplisit, `false` untuk menyembunyikan, `null` untuk kembali ke default. |
| `labelPriority` | Angka; label dengan prioritas lebih tinggi menang saat bertumpuk. |

Teks label: `label` → `name` → `id`.

## Update realtime (WebSocket)

Setiap update dicari berdasarkan `id`, dan hanya kendaraan itu yang dikirim ulang ke GPU. Untuk aliran pesan yang padat,
kumpulkan pesan lalu terapkan sekali per frame:

```js
const pending = new Map() // id -> data terbaru
let scheduled = false

socket.onmessage = (event) => {
  const msg = JSON.parse(event.data)
  pending.set(String(msg.id), { ...msg, id: String(msg.id) })
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => {
    scheduled = false
    const updates = [...pending.values()]
    pending.clear()
    const { errors } = layer.updateMarkers(updates)
    for (const u of updates) if (!layer.getMarker(u.id)) layer.addMarker(u) // kendaraan baru
    if (errors.length) console.warn('Update tidak valid:', errors)
  })
}
```

- `updateMarker(id, …)` mengembalikan `false` bila ID tidak ada. `updateMarkers([…])` mengembalikan
  `{ updated, skipped, errors }`. Item tidak valid dilewati tanpa membatalkan item lain.
- Update `{ id, lat, lng, heading }` berupa angka melewati jalur cepat tanpa alokasi.
- Engine menerapkan pesan **terakhir yang diterima**. Buang pesan yang timestamp-nya lebih lama, dan validasi GPS jump
  (lompatan posisi yang mustahil) sebelum memanggil `updateMarker`, idealnya di backend.

## Icon dan warna

- Simpan icon di `public/icons/` dan gunakan URL seperti `/icons/truck.png` atau `/icons/bus.svg`.
  Gambar sebaiknya transparan, tampak atas, dengan bagian depan menghadap ke atas.
- **SVG** dirasterisasi ke canvas dengan sisi terpanjang `svgRasterSize` px (default 128), memakai rasio dari
  `width`/`height` atau `viewBox`. SVG tanpa `width`/`height` didukung.
- **Warna** (`color`) mengalikan warna icon. Gunakan icon **putih** dengan detail gelap agar hasil pewarnaan bersih;
  icon yang sudah berwarna akan menjadi gelap atau keruh. Satu icon putih bisa dipakai untuk semua status dengan warna
  berbeda, tetap satu draw call.
- Mengganti `icon` didukung. Pemakaian pertama sebuah icon menunggu file dimuat; setelah itu tersimpan di cache.
- Icon dari domain lain membutuhkan header CORS. Icon yang gagal dimuat memicu event `textureerror`.

## Label

```js
layer.setLabelOptions({ labelMinZoom: 13 })             // mulai tampil dari zoom 13
layer.setLabelOptions({ labelCollision: false })        // tampilkan semua, walau bertumpuk
layer.setLabelOptions({ labelRotation: 'heading-upright' })
layer.setLabelOptions({ labels: false })                // matikan label
```

| `labelRotation` | Perilaku |
| --- | --- |
| `'none'` (default) | Horizontal di bawah kendaraan, paling tajam |
| `'heading-upright'` | Menempel di belakang kendaraan dan ikut berputar, tidak pernah terbalik |
| `'heading'` | Ikut berputar persis, bisa terbalik |

Kapasitas atlas default sekitar 6–7 ribu teks unik (`labelAtlasSize` × `labelAtlasMaxPages`).

## Klik, popup, dan follow

```js
layer.bindMarkerPopup(
  (marker) => {
    const el = document.createElement('div')
    el.textContent = marker.name ?? marker.id // isi lewat DOM agar data tidak di-parse sebagai HTML
    return el
  },
  { update: (marker, popup) => { /* perbarui isi saat kendaraan bergerak */ }, minWidth: 190 },
)

layer.on('click', ({ id, marker }) => console.log('diklik', id))
layer.follow('VH-049')     // peta mengikuti; berhenti otomatis saat peta di-drag
layer.unfollow()
```

Bila `content` mengembalikan string, string itu dimasukkan sebagai HTML: escape data yang tidak tepercaya.

## Referensi API

| Fungsi | Keterangan |
| --- | --- |
| `addMarker(data)` | Tambah kendaraan; error bila ID sudah ada. Mengembalikan `id`. |
| `updateMarker(id, changes)` | Update satu kendaraan; `false` bila ID tidak ada. |
| `updateMarkers(list)` | Update banyak sekaligus; `{ updated, skipped, errors }`. |
| `removeMarker(id)` | Hapus kendaraan; popup/follow kendaraan itu ikut berhenti. |
| `setMarkers(list)` | Ganti semua kendaraan; seluruh data divalidasi lebih dulu. |
| `clearMarkers()` | Hapus semua kendaraan. |
| `getMarker(id)` | Salinan data kendaraan. |
| `getMarkerCount()` | Jumlah kendaraan. |
| `setLabelOptions(options)` | Ubah opsi label saat runtime. |
| `pickAt({ x, y })` | ID kendaraan/label teratas di titik layar, atau `null`. |
| `bindMarkerPopup(content, options)` / `unbindMarkerPopup()` | Pasang/lepas popup kendaraan. |
| `openMarkerPopup(id)` / `closeMarkerPopup()` / `getPopupMarkerId()` | Kendali popup lewat kode. |
| `follow(id, { zoom, animate })` / `unfollow()` / `getFollowing()` | Mode follow. |
| `getStats()` | Statistik render (lihat di bawah). |
| `isReady()` | `true` bila WebGL siap dan tidak sedang context loss. |
| `redraw()` | Render sinkron sekarang (biasanya tidak perlu). |

Fungsi bawaan Leaflet tetap berlaku: `addTo`, `remove`, `on`, `off`, `once`.

### Event

| Event | Payload / kapan |
| --- | --- |
| `ready` | WebGL siap |
| `render` | Setiap frame selesai, berisi statistik |
| `click`, `mouseover`, `mouseout` | `{ id, marker?, latlng?, containerPoint, originalEvent }` |
| `popupopen`, `popupclose` | `{ id }` |
| `followstart` / `followend` | `{ id }` / `{ id, reason }` dengan `reason`: `drag`, `removed`, `replaced`, `api` |
| `textureload` / `textureerror` | `{ url }` / `{ url, error }` |
| `contextlost`, `contextrestored` | GPU reset dan pulih |
| `error` | `{ error }` |

### Opsi

| Opsi | Default | Keterangan |
| --- | --- | --- |
| `defaultIcon` | `'/icons/car.png'` | Icon bila kendaraan tidak menyebut `icon` |
| `defaultSize` | `[26, 42]` | Ukuran bila kendaraan tidak menyebut `size` |
| `svgRasterSize` | `128` | Resolusi rasterisasi SVG (sisi terpanjang, px) |
| `labels` | `true` | Tampilkan label |
| `labelMinZoom` | `15` | Zoom minimum label |
| `labelCollision` | `true` | Sembunyikan label yang bertumpuk |
| `labelRotation` | `'none'` | `'none'`, `'heading'`, atau `'heading-upright'` |
| `labelOffset` | `[0, 2]` | `[x, y]` px; `y` = jarak dari bawah kendaraan |
| `labelFont` | `600 11px system-ui, …` | Font CSS label |
| `labelColor` / `labelHaloColor` / `labelHaloWidth` | `#0f172a` / putih 95% / `2.5` | Warna teks dan garis tepinya |
| `labelRefreshMs` | `300` | Jeda minimum penataan ulang label saat kendaraan bergerak |
| `labelAtlasSize` / `labelAtlasMaxPages` | `2048` / `4` | Kapasitas atlas label |
| `interactive` | `true` | Aktifkan klik/hover |
| `hitTolerance` | `3` | Toleransi klik (px); input sentuh minimal 10 |
| `followDuration` | `0.25` | Durasi animasi pan saat follow (detik); `0` = langsung |
| `updateEpsilonPx` | `0.25` | Pergeseran di bawah nilai ini tidak dikirim ulang ke GPU |
| `residentPadding` | `0.5` | Area di sekitar layar yang disiapkan di GPU (fraksi layar) |
| `residentAllRatio` / `residentAllMax` | `0.3` / `250000` | Di zoom rendah, semua kendaraan disiapkan di GPU agar pan tidak memicu rebuild |
| `gridCellSize` / `maxGridCellsPerQuery` | `0.01` / `20000` | Indeks spasial (derajat) |
| `gpuTiming` | `false` | Ukur waktu GPU (`getStats().gpuMs`), bila browser mendukung |
| `crs` | `L.CRS.EPSG3857` | Proyeksi sebelum layer ditambahkan; setelahnya mengikuti peta |
| `clearColor`, `canvasClassName`, `pane` | — | Pengaturan canvas |

### Statistik (`getStats()`)

`totalMarkers`, `residentMarkers` (kendaraan di GPU), `candidateMarkers`, `labels`, `labelCandidates`, `atlasPages`,
`drawCalls`, `uploadedBytes` (frame terakhir), `rebuilds`, `rebuildMs`, `lastRebuildMs`, `renderMs`, `gpuMs`, `fps`.

## Performa

Hasil benchmark pada satu mesin desktop (Chrome, Windows), 100 ribu kendaraan dengan 10 ribu bergerak per tick:

| Skenario | Hasil |
| --- | --- |
| Render frame saat update realtime (p50 / p95) | 0,6 / 1,1 ms |
| Menerapkan 10 ribu update | 2,5 ms |
| Upload ke GPU per frame | ±117 KB |
| Pan peta | 0,2 ms per frame, tanpa rebuild |
| Rebuild saat zoom berubah | ±10–40 ms (sekali per perubahan zoom) |
| Load awal 100 ribu kendaraan | ±80 ms |

Angka ini bergantung pada perangkat; ukur ulang di perangkat target. Pada mode dev, tombol **Benchmark** di demo
menjalankan skenario deterministik untuk 10 ribu, 50 ribu, dan 100 ribu kendaraan.

Prinsip utamanya: posisi diproyeksikan di GPU, setiap kendaraan punya slot tetap (dengan cadangan untuk kendaraan
yang masuk area), data dinamis (posisi/heading) dipisah dari data statis (ukuran/warna), dan label dirender sekali ke
atlas lalu dipakai ulang.

## Sebelum produksi

- **WebGL 2 wajib.** Belum ada fallback: di browser tanpa WebGL 2 layer memicu `error` dan kendaraan tidak tampil.
  Tampilkan pesan atau fallback sendiri untuk kasus ini.
- **Uji di browser dan perangkat target** (Safari/iOS, Firefox, Android, GPU terintegrasi).
- **Tile peta**: server tile OpenStreetMap tidak boleh dipakai untuk trafik berat/komersial. Gunakan penyedia tile
  sendiri atau berbayar, dan pertahankan atribusi.
- **Kunci versi Leaflet** (`~1.9.4`); animasi zoom memakai API internal Leaflet.
- **Jumlah icon**: setiap icon berbeda = satu draw call dan disimpan di cache. Hindari URL icon unik per kendaraan.
- **Validasi data GPS** (urutan pesan dan lompatan posisi) sebaiknya dilakukan di backend.

## Demo

Aplikasi demo (`src/App.vue`) menyediakan: tambah 5.000 kendaraan, ganti icon, pengaturan label (on/off, mulai zoom
1–19, rapi/semua, arah), simulasi GPS jump, simulasi context loss, popup dengan tombol Ikuti/Riwayat/Detail, panel
detail, jejak riwayat, dan benchmark (mode dev).

## Struktur proyek

```text
public/icons/           icon contoh (car.png, truck.png, bus.svg)
src/
  App.vue               aplikasi demo
  main.js, style.css
  webgl/
    WebGLLayer.js       layer Leaflet (API publik)
    WebGLContext.js     program, buffer, dan texture WebGL
    shaders.js          shader sprite dan label
    InstanceBuffer.js   slot instance, upload parsial
    SpatialGrid.js      indeks spasial lat/lng
    markerModel.js      validasi dan normalisasi data kendaraan
    projection.js       proyeksi Web Mercator
    picking.js          hit-test klik
    LabelAtlas.js, ShelfPacker.js, declutter.js, labelLayout.js   label
    svgIcon.js          rasterisasi SVG
  sim/gpsJump.js        simulator GPS jump (demo)
  bench/benchmark.js    benchmark (dimuat hanya di mode dev)
tests/                  unit test Vitest
```

## Batasan

- Penghindaran tumpukan label dihitung berkala (`labelRefreshMs`), bukan setiap frame.
- Hit-test memakai kotak sprite, bukan bentuk piksel icon.
- Kendaraan tidak diulang di salinan dunia (antimeridian / world copy).
- Teks label miring sedikit kurang tajam daripada label horizontal.
