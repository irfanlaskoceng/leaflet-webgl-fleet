# leaflet-webgl-fleet

Layer Leaflet untuk menampilkan **puluhan ribu kendaraan realtime** dengan WebGL 2: sprite berputar sesuai arah,
label teks, klik/popup, follow, dan update parsial yang efisien. Ditulis dengan WebGL 2 native (tanpa PixiJS atau
`leaflet-webgl-markers`), dengan demo Vue 3.

> **Dokumentasi mendalam** (cara kerja realtime dan playback, dasar typed array, koordinat dan WebGL, indeks data,
> API history, keputusan desain, status dan rencana) ada di folder `docs/`. Bug yang diketahui dan daftar sebelum
> produksi ada di **[docs/status-dan-rencana.md](docs/status-dan-rencana.md)**. Mulailah dari **[docs/README.md](docs/README.md)**, yang menjelaskan urutan baca dan jalur singkat
> untuk developer frontend, backend, dan non-teknis.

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
atlas lalu dipakai ulang. Penjelasan bertahapnya ada di [docs/cara-kerja-realtime.md](docs/cara-kerja-realtime.md),
dan dasar koordinat serta WebGL-nya di [docs/dasar-koordinat-dan-webgl.md](docs/dasar-koordinat-dan-webgl.md).

## Playback history (prototipe)

Memutar ulang history banyak kendaraan sekaligus dengan satu master clock. Saat ini datanya berasal dari sumber
sintetis (`src/playback/syntheticSource.js`) yang meniru API history backend: 1 titik GPS per detik, berhenti berkala,
gap sinyal, dan noise GPS ±3 m yang bergeser perlahan seperti receiver sungguhan (berubah tiap ±20 detik, plus
sedikit jitter per titik). Heading yang dilaporkan adalah arah gerak titik terukur itu (plus noise ±0,8°), jadi di
jalan lurus pun heading berubah sedikit mengikuti posisinya. Setiap kendaraan menyusuri jalan acak pada grid jalan (blok 120 m, belok 90° di
persimpangan dengan radius ±9 m, sesekali putar balik), jadi heading berubah seperti data nyata. Grid ini sintetis:
tidak mengikuti jalan OSM di peta.

```js
import { PlaybackEngine } from './playback/PlaybackEngine.js'

const engine = new PlaybackEngine({ layer, source, vehicles, start, end })
engine.start()        // memasang kendaraan di layer dan menjalankan loop frame
engine.play()         // juga: pause(), toggle(), stop(), seek(time), setSpeed(10)
engine.inspect(index) // { state, lat, lng, heading, speed } kendaraan pada waktu playback
engine.destroy()
```

Cara kerjanya:

- **Master clock**: waktu maju sebesar waktu nyata × kecepatan, jadi playback berjalan sama cepat di FPS berapa pun.
  Waktu saat tab tersembunyi tidak ikut diputar.
- **Data kolom (typed array)** per chunk waktu: ±20 byte per titik (1 juta titik ≈ 20 MB), tanpa parsing JSON.
  Setiap chunk juga membawa *titik GPS terakhir sebelum chunk dimulai* dan *titik pertama sesudah chunk berakhir* per
  kendaraan, jadi setiap chunk bisa dipakai sendiri dan gap panjang tetap tertangani.
- **Pemuatan bertahap**: chunk di sekitar waktu playback dimuat lebih dulu, lookahead bertambah sesuai kecepatan,
  request yang tidak relevan setelah seek dibatalkan, dan anggaran memori (default 256 MB) dijaga dengan LRU.
- **Interpolasi**: cursor per kendaraan (binary search hanya saat seek), heading lewat busur terpendek,
  dan posisi dikunci saat kendaraan berhenti (tanpa getaran GPS). Saat sinyal hilang, kendaraan bergerak lurus
  dari titik GPS terakhir ke titik berikutnya, mulus walaupun titik itu ada di chunk yang belum dimuat.
- **Web Worker**: chunk sintetis dibangun di worker, sehingga peta tidak tersendat saat data baru datang. Respons
  HTTP (FLH1) cukup di-decode di main thread karena hanya memasang view ke byte respons, tanpa parsing.

Penjelasan bertahap dengan contoh angka ada di [docs/cara-kerja-playback.md](docs/cara-kerja-playback.md).

Status kendaraan: `moving`, `stopped`, `ended` (normal, diam di titik GPS terakhir), `hidden` (belum ada data), `loading`.

**Jumlah titik GPS per kendaraan.** Data sintetis berisi 1 titik GPS per detik, jadi rentang 1/2/6 jam berisi paling
banyak 3.600/7.200/21.600 titik per kendaraan. Gap sinyal mengurangi ±8% (contoh 6 jam: 17.760–21.051, rata-rata
±19.800), dan ±19% titik tercatat saat kendaraan berhenti. Di demo, popup dan Detail kendaraan yang diklik
menampilkan *titik dilewati / total titik dalam rentang* (`engine.pointProgress(index)`, tersedia setelah rutenya
dimuat). "Titik di memori" di panel adalah total semua kendaraan yang sedang dimuat, bukan per kendaraan.

**Kebutuhan memori.** Satu titik ±20 byte (data kolom), jadi:

| Rentang | Titik per kendaraan (±) | 1 kendaraan | 1.000 kendaraan | 10.000 kendaraan |
| --- | --- | --- | --- | --- |
| 1 jam | 3.300 | ±66 KB | ±66 MB | ±660 MB |
| 2 jam | 6.600 | ±130 KB | ±130 MB | ±1,3 GB |
| 6 jam | 19.800 | ±0,4 MB | ±0,4 GB | ±4 GB |

Karena itu history **tidak pernah dimuat sekaligus**: hanya potongan waktu (chunk) di sekitar posisi playback yang
ada di memori, dengan batas default 256 MB; chunk lama dibuang otomatis (LRU) dan dimuat ulang bila slider digeser
kembali. Rute kendaraan terpilih adalah data terpisah: semua titik dalam rentang (±19.800 untuk 6 jam) disimpan di
GPU sebagai segmen 36 byte, ±0,7 MB per kendaraan.

Hasil uji pada satu mesin desktop: 10.000 kendaraan diputar dengan interpolasi ±1,2 ms dan apply ±1,2 ms per frame;
membangun chunk ±500 ribu titik makan ±150–180 ms, yang tanpa worker menjadi frame tersendat, dan dengan worker
tidak ada lagi main thread yang terblokir.

### Data asli dari backend

`createHttpSource()` mengambil history dari API HTTP dengan format biner FLH1. Kontrak lengkapnya
(endpoint, format, aturan data) untuk tim backend ada di **[docs/history-api.md](docs/history-api.md)**.
Cara aplikasi menemukan data milik setiap kendaraan (id, nomor kendaraan, `offsets`, slot GPU)
dijelaskan dengan contoh di **[docs/indeks-data.md](docs/indeks-data.md)**. Dasar-dasarnya
(byte, typed array, presisi angka, `ArrayBuffer`, endianness) ada di
**[docs/dasar-typed-array.md](docs/dasar-typed-array.md)**.

```js
import { createHttpSource, fetchVehicles } from './playback/httpSource.js'

const headers = () => ({ Authorization: `Bearer ${token}` })   // token lewat header, bukan URL
const list = await fetchVehicles({ baseUrl: '/api', query: { fleet: 'jakarta-1' }, headers })
const source = createHttpSource({ baseUrl: '/api', vehicleIds: list.map((v) => v.id), query: { fleet: 'jakarta-1' }, headers })
const engine = new PlaybackEngine({ layer, source, vehicles: list, start, end })
```

- Respons divalidasi; data rusak ditolak dengan pesan error (chunk dicoba ulang), tidak membuat aplikasi crash.
- Heading/kecepatan yang tidak dikirim perangkat (`0xFFFF`) dihitung dari gerakan antar-titik.
- **Mencoba tanpa backend:** `npm run dev` menyediakan API tiruan di `/api` (`dev/mockHistoryApi.js`, data
  sintetis). Di panel playback pilih **Sumber data → HTTP /api (mock)**. API tiruan dan pilihan itu tidak
  ikut ke `npm run build`.

### Rute di peta

Demo menampilkan rute **hanya untuk kendaraan yang dipilih**, dengan **data asli**: setiap titik GPS dalam rentang
playback menjadi titik rute, tanpa penyederhanaan atau sampling. Ujung setiap segmen identik dengan titik GPS yang
tercatat (diuji di `tests/routes.test.js`).

```js
await engine.showVehicleRoute(vehicleIndex, { origin: { lat, lng } }) // dibangun di Worker, diunggah ke GPU
engine.clearVehicleRoute()
```

- **Lewat / belum lewat** dihitung di shader dari waktu playback: bagian yang sudah dilewati solid, sisanya garis
  polos transparan, dengan penanda arah di setiap titik GPS. Karena titiknya sama persis dengan data playback, batasnya tepat di posisi kendaraan
  (terukur ±0,06 cm; dengan penyederhanaan 6 m sebelumnya bisa meleset hingga ±5,7 m).
- **Sinyal hilang:** garis disambung lurus dari titik GPS terakhir ke titik berikutnya, sama seperti gerak kendaraan
  di playback.
- **Ringan**: 2 jam data 1 Hz (±6.900 titik GPS) ≈ 240 KB GPU dan dibangun ±11 ms di Worker. Memilih kendaraan lain saat
  rute sebelumnya masih dibangun membuang hasil yang usang.
- Pilihan rute di demo: **Kendaraan terpilih** (default) atau **Off**.
- **Penanda arah** di titik GPS: chevron `›` (default, kecil dan tidak menutupi garis), segitiga, bulatan, atau **gambar
  sendiri** (PNG/JPG/WebP/SVG). Warna bentuk bawaan kontras dengan garis di bawahnya: di bagian yang sudah dilewati
  putih dengan tepi gelap, di bagian yang belum dilewati berwarna kendaraan dengan tepi putih. Gambar dipakai apa
  adanya dan harus **menghadap ke atas** (seperti ikon kendaraan di heading 0°); layer memutarnya searah perjalanan.
- **Jarak antar-penanda rata** di layar: penanda selalu diletakkan tepat di titik GPS asli, kira-kira setiap `arrowMinPx`
  piksel di sepanjang rute. Bila titik GPS lebih renggang dari itu (zoom dekat), setiap titik GPS mendapat penanda; saat zoom
  jauh atau kendaraan pelan, sebagian titik GPS dilewati agar tidak menumpuk. Atur lewat:

  ```js
  layer.setRouteOptions({
    arrows: 'all',          // 'all' | 'future' (hanya yang belum dilewati) | 'none'
    arrowShape: 'chevron',  // 'chevron' | 'triangle' | 'dot' | 'image'
    arrowSize: 7,           // px (bentuk bawaan)
    arrowMinPx: 12,         // jarak antar-penanda di layar; 0 = semua titik GPS
    arrowIcon: null,        // URL gambar untuk 'image', mis. '/icons/route-arrow.png'
    arrowIconSize: 14,      // px (gambar); jaraknya minimal arrowIconSize + 4 agar tidak menumpuk
    futureAlpha: 0.35,      // opasitas garis yang belum dilewati
  })
  ```

  Contoh gambar ada di `public/icons/route-arrow.png` (96×96, transparan, menghadap ke atas). Gambar penanda harus
  berlatar **transparan**; latar putih akan tampil sebagai kotak putih di setiap titik.

#### Kenapa jumlah penanda berubah saat zoom

Penanda berukuran tetap di layar, sedangkan jarak antar-titik GPS di layar berlipat dua setiap naik satu level zoom.
Contoh: data 1 Hz, kendaraan 51 km/jam (±14 m antar-titik GPS), di Jakarta, penanda gambar (jarak minimal 18 px):

| Zoom | 1 px ≈ | Jarak antar-titik GPS di layar | Titik GPS yang diberi penanda |
| --- | --- | --- | --- |
| 12 | 38 m | ±0,4 px (±3 titik GPS per piksel) | ±1 dari 49 |
| 14 | 9,5 m | ±1,5 px | ±1 dari 12 |
| 16 | 2,4 m | ±6 px | ±1 dari 3 |
| 17 | 1,2 m | ±12 px | ±2 dari 3 |
| 18–19 | 0,6–0,3 m | ±24–48 px | semua |

- **Zoom jauh:** seluruh rute muat di layar dan banyak titik GPS bertumpuk di piksel yang sama. Kalau semuanya diberi
  penanda, hasilnya gumpalan yang menutupi garis, jadi hanya kira-kira satu titik GPS setiap `arrowMinPx` piksel yang
  diberi penanda (tetap di titik GPS asli).
- **Zoom dekat:** semakin di-zoom, semakin banyak titik GPS yang ditandai, sampai semuanya mendapat penanda. Penanda di
  layar justru terlihat makin jarang, karena di antara dua titik GPS memang tidak ada data GPS. Penanda tidak pernah dibuat
  di posisi tebakan (interpolasi).
- **Kendaraan berhenti atau sangat pelan:** titik GPS-nya berdekatan (hanya bergeser karena noise GPS), jadi sebagian tetap
  tidak ditandai bahkan di zoom 19.

Penanda lebih rapat di zoom jauh: kecilkan `arrowMinPx` (dan `arrowIconSize` untuk gambar), dengan risiko penanda
mulai saling menempel.

API rute seluruh armada yang disederhanakan tetap tersedia untuk keperluan lain (misalnya ringkasan armada):
`engine.buildRoutes()` dengan Douglas–Peucker sadar waktu (SED, toleransi 6 m), piramida LOD 6/24/96/384 m, tile
spasial, dan anggaran segmen per frame. Demo sengaja tidak memakainya karena mengorbankan akurasi.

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
detail, jejak riwayat, benchmark (mode dev), dan **Playback history** (play/pause/stop, slider waktu, kecepatan
1×–300×, 1–10.000 kendaraan, rentang 1–6 jam, inspector kendaraan, follow, dan diagnostics).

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
  components/PlaybackPanel.vue   UI playback (demo)
  playback/
    PlaybackEngine.js   master clock + history + render ke WebGLLayer
    clock.js            clock playback
    historyStore.js     chunk typed array, prefetch, cache, interpolasi
    interpolate.js      binary search, interpolasi heading, berhenti
    syntheticSource.js  data history sintetis (pengganti API backend)
    httpSource.js       sumber data dari API HTTP (backend asli)
    historyFormat.js    format biner FLH1: encode, decode + validasi, isi heading/kecepatan kosong
    workerSource.js, syntheticWorker.js   pembuatan chunk dan rute di Web Worker
    routeBuilder.js     rute: data asli per kendaraan, LOD, tile spasial
    routeSimplify.js    penyederhanaan rute sadar waktu (SED)
  sim/gpsJump.js        simulator GPS jump (demo)
  bench/benchmark.js    benchmark (dimuat hanya di mode dev)
dev/mockHistoryApi.js   API history tiruan untuk `npm run dev` (tidak ikut build)
docs/README.md          panduan membaca: urutan dokumen, jalur per peran, glosarium
docs/cara-kerja-realtime.md        gambaran besar realtime (1)
docs/cara-kerja-playback.md        gambaran besar playback (2)
docs/dasar-typed-array.md          dasar byte, typed array, dan presisi angka (3)
docs/dasar-koordinat-dan-webgl.md  dasar koordinat peta, proyeksi, dan WebGL (4)
docs/indeks-data.md                cara data setiap kendaraan diindeks, realtime dan playback (5)
docs/history-api.md                kontrak API history untuk tim backend (6)
docs/keputusan-desain.md           keputusan penting, alasan, dan konsekuensinya (7)
docs/status-dan-rencana.md         yang sudah jadi, bug, yang ditunda, sebelum produksi (8)
tests/                  unit test Vitest
```

## Batasan

- Penghindaran tumpukan label dihitung berkala (`labelRefreshMs`), bukan setiap frame.
- Hit-test memakai kotak sprite, bukan bentuk piksel icon.
- Kendaraan tidak diulang di salinan dunia (antimeridian / world copy).
- Teks label miring sedikit kurang tajam daripada label horizontal.
