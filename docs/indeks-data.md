# Indeks data: bagaimana aplikasi tahu data ini milik kendaraan yang mana

> Urutan baca **5 dari 8**. Panduan lengkap ada di [docs/README.md](README.md).

Dokumen ini menjelaskan cara aplikasi **menemukan dan menyimpan data setiap kendaraan**, baik
di mode **realtime** maupun **playback**. Penjelasannya bertahap, dari konsep dasar sampai
yang terjadi di kode, lengkap dengan contoh angka. Semua contoh angka diambil dari kode asli.

> Belum familiar dengan byte, typed array, `ArrayBuffer`, atau presisi Float32/Float64? Baca
> dulu **[dasar-typed-array.md](dasar-typed-array.md)**. Untuk koordinat, origin, slot, dan
> instancing GPU, baca **[dasar-koordinat-dan-webgl.md](dasar-koordinat-dan-webgl.md)**.

Daftar isi:
1. [Konsep dasar](#1-konsep-dasar)
2. [Tiga "alamat" sebuah kendaraan](#2-tiga-alamat-sebuah-kendaraan)
3. [Realtime](#3-realtime)
4. [Playback](#4-playback)
5. [Rute kendaraan](#5-rute-kendaraan)
6. [Jembatan playback ke peta](#6-jembatan-playback-ke-peta)
7. [Aturan yang harus dijaga](#7-aturan-yang-harus-dijaga)
8. [Melihatnya sendiri di browser](#8-melihatnya-sendiri-di-browser)

---

## 1. Konsep dasar

### 1.1 Indeks

**Indeks** adalah nomor urut di dalam array, mulai dari **0**.

```js
const warna = ['merah', 'hijau', 'biru']
//    indeks:    0        1        2
warna[1]   // 'hijau'
```

### 1.2 Map: mencari dengan nama

**Map** menyimpan pasangan *kunci → nilai*. Mencarinya memakai kunci (misalnya id kendaraan),
bukan nomor urut.

```js
const kendaraan = new Map()
kendaraan.set('VH-001', { lat: -6.2146, lng: 106.8451 })
kendaraan.get('VH-001')   // { lat: -6.2146, lng: 106.8451 }
```

Map cepat untuk mencari satu kendaraan berdasarkan id. Tapi setiap isinya adalah objek
JavaScript, sehingga boros memori kalau jumlahnya jutaan.

### 1.3 Typed array

**Typed array** adalah array khusus yang isinya **hanya angka** dengan tipe tetap. Contohnya
`Float64Array` (8 byte per angka), `Float32Array` (4 byte), `Int32Array` (4 byte), dan
`Uint16Array` (2 byte). Semua angka berderet rapat di memori, jadi hemat dan cepat dibaca.
GPU (WebGL) juga hanya menerima typed array.

### 1.4 Dua cara menyusun banyak nilai per item

Misalnya setiap titik punya `lat` dan `lng`. Ada dua cara menyimpannya di typed array.

**Cara A: selang-seling (interleaved).** Semua nilai satu item disimpan berdampingan.

```js
data = [ lat0, lng0,   lat1, lng1,   lat2, lng2 ]
//       ── item 0 ──  ── item 1 ──  ── item 2 ──
// item i mulai di indeks  i × 2   (2 = "stride", jumlah nilai per item)
data[1 * 2]       // lat1
data[1 * 2 + 1]   // lng1
```

**Cara B: per kolom.** Setiap jenis nilai punya array sendiri.

```js
lat = [ lat0, lat1, lat2 ]
lng = [ lng0, lng1, lng2 ]
// item i = lat[i], lng[i]   (indeksnya sama, tidak dikali apa-apa)
```

Aplikasi ini memakai **keduanya**:

| Tempat | Cara | Alasan |
| --- | --- | --- |
| Buffer GPU (marker, label, rute) | A, selang-seling | GPU membaca semua nilai satu item sekaligus |
| Data history playback | B, per kolom | tipe tiap kolom berbeda, dan pencarian waktu hanya perlu kolom `ts` |

---

## 2. Tiga "alamat" sebuah kendaraan

Satu kendaraan bisa ditemukan lewat tiga macam "alamat". Masing-masing dipakai di tempat
yang berbeda.

| Alamat | Contoh | Dipakai di | Berubah? |
| --- | --- | --- | --- |
| **id** (teks) | `'VH-001'`, `'PB-00042'` | data dari server, popup, follow, `updateMarkers()` | tidak pernah |
| **nomor kendaraan** (`v`) | `0`, `1`, `41` | data history playback (urutan daftar kendaraan) | tetap selama satu sesi playback |
| **slot GPU** | `0`, `11` | buffer WebGL (posisi gambar di GPU) | bisa berubah saat peta digeser atau di-zoom |

Gambaran keseluruhannya:

```
           REALTIME                                   PLAYBACK
  WebSocket/API: { id:'VH-001', lat, lng }     data history: nomor kendaraan v
                    │                                     │
                    │                         vehicles[v].id → 'PB-00042'
                    ▼                                     │
          ┌───────────────────────────────────────────────▼──┐
          │ WebGLLayer._markers   Map  id → objek marker      │  ← alamat "id"
          └───────────────┬──────────────────────────────────┘
                          │ marker._spriteSlot
                          ▼
          ┌──────────────────────────────────────────────────┐
          │ InstanceBuffer        Float32Array per slot       │  ← alamat "slot GPU"
          └──────────────────────────────────────────────────┘
                          │ diunggah ke GPU
                          ▼
                      digambar di layar
```

---

## 3. Realtime

Di mode realtime, data datang terus-menerus. Di demo, posisi semua kendaraan diperbarui
tiap 80 ms. Setiap update berbentuk:

```js
{ id: 'VH-001', lat: -6.2146, lng: 106.8451, heading: 90 }
```

Update ini diproses lewat **4 struktur indeks** di `src/webgl/WebGLLayer.js`.

### 3.1 Map id → marker (`_markers`)

Semua kendaraan disimpan di satu `Map`, dengan id sebagai kuncinya:

```js
_markers = Map {
  'VH-001' → { id: 'VH-001', lat: -6.2146, lng: 106.8451, heading: 90, icon: '/icons/car.png', … },
  'VH-002' → { id: 'VH-002', … },
  …
}
```

Saat update `{ id: 'VH-001', … }` datang, layer memanggil `_markers.get('VH-001')`. Hasilnya
langsung objek marker kendaraan itu, tanpa perlu memeriksa satu per satu.

Penting: **objek marker diubah di tempat** (`m.lat = …`), bukan diganti dengan objek baru.
Alasannya, struktur indeks lain (grid dan slot GPU) menyimpan **referensi ke objek yang
sama**. Kalau objeknya diganti, referensi di struktur lain akan menunjuk ke objek lama.

### 3.2 Grid lokasi (`SpatialGrid`): "kendaraan mana saja yang ada di area ini?"

Untuk menggambar, layer perlu tahu kendaraan mana yang ada **di layar**. Memeriksa 100 ribu
kendaraan satu per satu setiap kali peta digeser terlalu lambat. Karena itu peta dibagi
menjadi **kotak-kotak**, dengan ukuran bawaan 0,01° ≈ 1,1 km (`gridCellSize`).

```
       lng 106.83   106.84   106.85   106.86
lat     ┌────────┬────────┬────────┬────────┐
-6.21   │        │        │  •VH-1 │        │
        ├────────┼────────┼────────┼────────┤
-6.22   │   •    │ • •    │        │   •    │
        └────────┴────────┴────────┴────────┘
```

**Nomor kotak** dihitung dari lat/lng:

```js
latCell = Math.floor(lat / 0.01)    // -6.2146  → Math.floor(-621.46)  = -622
lngCell = Math.floor(lng / 0.01)    // 106.8451 → Math.floor(10684.51) = 10684
key     = latCell × 2²¹ + lngCell   // -622 × 2.097.152 + 10684 = -1.304.417.860
```

Kedua nomor digabung menjadi **satu angka** sebagai kunci. Angka lebih cepat dicari daripada
teks seperti `"-622,10684"`.

Isi grid:

```js
_cells = Map {
  -1304417860 → Set { markerVH001, markerVH007, … },   // semua kendaraan di kotak itu
  …
}
```

- **Mencari area layar:** cukup ambil kotak-kotak yang bersinggungan dengan layar, tanpa
  memeriksa semua kendaraan.
- **Saat kendaraan bergerak** (`grid.move()`): nomor kotak dihitung ulang. Nomor kotak
  terakhir disimpan di marker (`m._gridKey`), jadi kalau kendaraan **masih di kotak yang
  sama**, tidak ada yang perlu diubah. Pindah 50 meter ke lat -6.2142 hasilnya tetap
  -1.304.417.860. Baru saat melewati batas kotak (misalnya ke lat -6.2201, `latCell` = -623)
  kendaraan dipindah dari Set kotak lama ke Set kotak baru.

### 3.3 Slot GPU (`InstanceBuffer`): "di mana data gambar kendaraan ini?"

Kendaraan di sekitar layar, termasuk margin 50% di setiap sisi (disebut *resident set*),
datanya disalin ke **typed array yang dikirim ke GPU**. Setiap kendaraan mendapat satu
**slot**, yaitu nomor urutnya di buffer GPU.

Data gambar dipecah menjadi dua aliran, dan keduanya selang-seling (cara A):

| Aliran | Stride | Isi per slot | Kapan berubah |
| --- | --- | --- | --- |
| dinamis | 3 | `x`, `y`, `heading` | hampir setiap update |
| statis | 8 | `lebar`, `tinggi`, `r`, `g`, `b`, `a`, `anchorX`, `anchorY` | jarang (ganti ikon atau warna) |

Dengan pemisahan ini, kendaraan yang hanya bergerak cukup mengirim 3 angka (12 byte) ke GPU,
bukan 11 angka (44 byte).

**Slot dikelompokkan per ikon.** Setiap ikon digambar dengan satu perintah ke GPU, jadi
kendaraan dengan ikon yang sama harus berdampingan. Setiap kelompok juga diberi **slot
cadangan** (25% + 8) untuk kendaraan yang baru masuk layar.

Contoh nyata dari kode, untuk 3 kendaraan (2 mobil dan 1 truk):

```
kelompok mobil (slot 0–10)                           kelompok truk (slot 11–20)
┌────────┬────────┬───┬───┬───┬───┬───┬───┬───┬───┬───┬────────┬───┬───┬ … ┬───┐
│ VH-001 │ VH-003 │   │   │   │   │   │   │   │   │   │ VH-002 │   │   │   │   │
└────────┴────────┴───┴───┴───┴───┴───┴───┴───┴───┴───┴────────┴───┴───┴ … ┴───┘
  slot 0   slot 1   ← 9 slot cadangan →                 slot 11
```

Letak data di aliran dinamis (stride 3):

```js
dinamis[slot × 3 + 0] = x
dinamis[slot × 3 + 1] = y
dinamis[slot × 3 + 2] = heading

// VH-001 (slot 0)  → indeks 0, 1, 2     → [100, 200, 90]
// VH-003 (slot 1)  → indeks 3, 4, 5     → [120, 220, 90]
// VH-002 (slot 11) → indeks 33, 34, 35
```

`x`/`y` bukan lat/lng. Nilainya adalah posisi dalam piksel relatif terhadap titik tengah peta
saat buffer dibuat. Dengan angka kecil seperti itu, `Float32Array` tetap presisi di zoom
tinggi. Penjelasannya ada di
[dasar-koordinat-dan-webgl.md bagian 6](dasar-koordinat-dan-webgl.md#6-titik-acuan-origin).

**Dari marker ke slot, dan sebaliknya:**

```js
marker._spriteSlot   // marker → slot      (VH-003 → 1)
_items[slot]         // slot   → marker    (1 → objek VH-003)
```

Nomor slot ditulis langsung di objek marker, jadi tidak perlu Map tambahan. Untuk berjaga-jaga,
`slotOf()` selalu memeriksa ulang bahwa `_items[slot]` memang marker yang sama. Kalau
tidak, nomor slot itu dianggap kadaluarsa.

**Saat kendaraan keluar layar,** slotnya diisi 0 sehingga menjadi "lubang" (ukuran 0 = tidak
tergambar). Kendaraan berikutnya yang masuk memakai lubang itu. Pada contoh di kode: VH-003
dihapus dari slot 1, lalu VH-004 masuk dan **mendapat slot 1**.

**Kapan semua slot disusun ulang (rebuild)?**
- peta digeser keluar dari area resident;
- zoom berubah 1 level atau lebih;
- kelompok ikon kehabisan slot cadangan;
- lebih dari separuh slot berupa lubang.

Setelah rebuild, **nomor slot setiap kendaraan bisa berubah**. Karena itu slot tidak pernah
dipakai sebagai identitas kendaraan; identitasnya tetap **id**.

### 3.4 Slot yang berubah (dirty) dan unggahan ke GPU

Saat VH-001 bergerak, hanya slot 0 yang ditandai berubah (*dirty*). Saat menggambar, yang
dikirim ke GPU hanya rentang slot yang berubah:

```js
// hasil nyata setelah VH-001 bergerak:
takeDirtyRanges() → [{ start: 0, end: 1 }]   // hanya slot 0 yang dikirim
```

Kalau banyak slot berdekatan berubah (jaraknya ≤ 32 slot), rentangnya digabung menjadi satu
unggahan. Satu unggahan besar lebih cepat daripada ratusan unggahan kecil.

### 3.5 Label

Label (teks nama kendaraan) memakai **buffer kedua** dengan cara yang sama. Nomor slotnya
disimpan di `marker._labelSlot`, dengan stride 11: posisi, offset, ukuran, koordinat teks di
atlas, dan rotasi. Slot label bisa berbeda dari slot gambar kendaraan, karena tidak semua
kendaraan punya label (label yang bertumpukan disembunyikan).

### 3.6 Klik kendaraan (picking)

Saat peta diklik:
1. **Grid** memberikan kendaraan di sekitar titik klik (kandidat).
2. Untuk setiap kandidat, dicek apakah titik klik ada di dalam gambar atau labelnya.
3. Kalau ada beberapa yang kena, yang dipilih adalah yang **slotnya paling besar**. GPU
   menggambar slot sesuai urutan, jadi slot yang lebih besar tergambar paling atas. Label
   selalu menang atas gambar kendaraan.
4. Hasilnya **id** kendaraan, yang dipakai untuk membuka popup.

### 3.7 Contoh lengkap: satu update realtime

Update `{ id: 'VH-001', lat: -6.2142, lng: 106.8455, heading: 92 }` datang:

```
1. _markers.get('VH-001')              → objek marker              (Map id → marker)
2. m.lat = -6.2142, m.lng = 106.8455   → ubah di tempat
   m.heading = 92
3. grid.move(m)                        → masih di kotak -1304417860, tidak ada perubahan
4. masih di area layar?  ya
   slot = m._spriteSlot                → 0
5. tulis ke dinamis[0], [1], [2]       → x, y, heading baru
   tandai slot 0 berubah
6. frame berikutnya: unggah slot 0 saja ke GPU (12 byte), gambar ulang
```

Tidak ada pencarian satu per satu dan tidak ada objek baru yang dibuat. Karena itu ribuan
update per detik tetap ringan.

---

## 4. Playback

Di playback, datanya **jauh lebih banyak**: semua titik GPS selama berjam-jam, untuk ribuan
kendaraan. Indeksnya disusun berbeda: **nomor kendaraan + kolom + `offsets`**.

### 4.1 Nomor kendaraan (`v`)

Saat playback dibuka, aplikasi mengambil daftar kendaraan (`GET /vehicles`, atau daftar
sintetis di demo). **Urutan di daftar itu menjadi nomor kendaraan:**

```js
vehicles = [
  { id: 'PB-00001', … },   // v = 0
  { id: 'PB-00002', … },   // v = 1
  { id: 'PB-00003', … },   // v = 2
]
```

Di data history **tidak ada id sama sekali**, hanya nomor `v`. Untuk menerjemahkan nomor
menjadi id, dipakai `vehicles[v].id`.

Semua data per kendaraan di playback juga memakai `v` sebagai indeks, dengan typed array
sepanjang jumlah kendaraan:

| Array | File | Isi untuk kendaraan `v` |
| --- | --- | --- |
| `_states[v]` | `PlaybackEngine.js` | status terakhir: bergerak, berhenti, … |
| `_lastLat[v]`, `_lastLng[v]`, `_lastHeading[v]` | `PlaybackEngine.js` | posisi terakhir yang dikirim ke peta (untuk melewati yang tidak berubah) |
| `_visual[v]` | `PlaybackEngine.js` | tampilan: normal, redup, atau tersembunyi |
| `_moves[v]` | `PlaybackEngine.js` | objek update yang dipakai ulang setiap frame |
| `_cursorChunk[v]`, `_cursorIndex[v]` | `historyStore.js` | posisi pencarian terakhir (bagian 4.5) |
| `_anchorLat[v]`, `_anchorLng[v]` | `historyStore.js` | posisi yang ditahan saat kendaraan berhenti |

### 4.2 Potongan waktu (chunk) dan nomornya (`k`)

Rentang playback dibagi menjadi potongan dengan panjang yang sama, misalnya 5 menit. Nomor
potongan untuk waktu `t`:

```js
k = Math.floor((t - start) / chunkMs)

// start = 06:00, chunkMs = 5 menit, t = 06:12
// k = Math.floor(12 menit / 5 menit) = 2   → potongan 06:10–06:15
```

Potongan yang sudah dimuat disimpan di `Map` dengan `k` sebagai kunci:

```js
_chunks = Map {
  2 → { k: 2, data: {…isi potongan…}, bytes, points, lastUsed },
  3 → { k: 3, data: {…}, … },
}
```

### 4.3 Isi satu potongan: kolom + `offsets`

Ini potongan **asli** dari sumber data sintetis: 3 kendaraan, 08:10:00–08:10:05 WIB. Supaya
singkat, `ts` hanya ditulis 6 digit terakhirnya (aslinya `1792631400231`, dan seterusnya).

```js
offsets = Uint32Array  [0, 5, 10, 15]

//  indeks:     0       1       2       3       4   |   5   …   9   |  10   …  14
//  milik :     ─────── kendaraan 0 ───────────────  |  kendaraan 1  |  kendaraan 2
ts      = [ 400231, 401231, 402231, 403231, 404231,   400118 … 404118,   400526 … 404526 ]
lat     = [ -62566499, -62566489, -62566486, -62566466, -62566454,   -62189208 …,   -62372208 … ]
lng     = [ 1068153267, 1068154475, 1068155761, 1068157026, 1068158359,   1068532616 …,   1068666570 … ]
heading = [ 8995, 8972, 8977, 8961, 8949,   27000 …,   9037 … ]
speed   = [ 5089, 5089, 5089, 5089, 5089,   0 …,   5260 … ]
```

**Aturan 1: titik ke-`i` adalah `ts[i]`, `lat[i]`, `lng[i]`, `heading[i]`, `speed[i]`.**
Indeksnya sama di semua kolom.

**Aturan 2: titik kendaraan `v` ada di indeks `offsets[v]` sampai `offsets[v+1] - 1`.**

`offsets` itu seperti **daftar isi buku**: setiap bab (kendaraan) mulai di halaman berapa.

| Kendaraan `v` | `offsets[v]` | `offsets[v+1]` | Indeks miliknya | Jumlah titik |
| --- | --- | --- | --- | --- |
| 0 | 0 | 5 | 0, 1, 2, 3, 4 | 5 |
| 1 | 5 | 10 | 5, 6, 7, 8, 9 | 5 |
| 2 | 10 | 15 | 10, 11, 12, 13, 14 | 5 |

- Panjang `offsets` selalu **jumlah kendaraan + 1**. Elemen terakhir adalah jumlah semua titik.
- Kendaraan tanpa titik ditandai dengan dua angka berturut-turut yang sama. Contoh:
  `offsets = [0, 3, 3, 7]` berarti kendaraan 1 punya **0 titik**.

**Mengubah ke satuan biasa:**

| Kolom | Disimpan | Bagi dengan | Contoh |
| --- | --- | --- | --- |
| `lat`, `lng` | Int32 | 10.000.000 | `-62566499` → -6.2566499 |
| `heading` | Uint16 | 100 | `8995` → 89,95° |
| `speed` | Uint16 | 100 | `5089` → 50,89 km/jam |
| `ts` | Float64 | (sudah ms) | `1792631400231` → 08:10:00.231 WIB |

**Kode untuk membaca semua titik satu kendaraan:**

```js
const v = 1
for (let i = c.offsets[v]; i < c.offsets[v + 1]; i++) {
  console.log(new Date(c.ts[i]), c.lat[i] / 1e7, c.lng[i] / 1e7, c.heading[i] / 100, c.speed[i] / 100)
}
```

### 4.4 Titik sebelum dan sesudah potongan (`prev`, `next`): indeksnya langsung `v`

Setiap potongan juga membawa, untuk setiap kendaraan:
- **`prev`**: titik terakhir **sebelum** potongan dimulai;
- **`next`**: titik pertama **pada atau sesudah** potongan berakhir.

Di sini tidak perlu `offsets`, karena setiap kendaraan pasti punya tepat satu nilai:

```js
prev.ts  = [ 399231, 399118, 399526 ]      // indeks = v langsung
prev.lat = [ -62566463, -62189162, -62372156 ]
next.ts  = [ 405231, 405118, 405526 ]      // potongan berakhir di 405000
next.lat = [ -62566438, -62189198, -62372188 ]

prev.lat[2]   // titik sebelum potongan milik kendaraan 2
next.lat[2]   // titik sesudah potongan milik kendaraan 2
```

Kalau kendaraan tidak punya titik sebelumnya, `prev.ts[v]` bernilai `NaN`. Kalau tidak punya
titik sesudahnya, `next.ts[v]` bernilai `NaN`.

### 4.5 Mencari titik di sekitar waktu sekarang (`sample`)

Setiap frame, untuk **setiap kendaraan `v`**, `historyStore.sample(v, t)` mencari dua titik
yang mengapit waktu `t`:

```
1. k = nomor potongan untuk t                 → potongan mana
2. a = offsets[v],  b = offsets[v + 1]        → batas indeks kendaraan v
3. i = titik terakhir dengan ts[i] ≤ t        → dicari hanya di antara a … b-1
4. titik sesudahnya = i + 1
```

Contoh: kendaraan 1, `t` = 402500 (08:10:02.500). Di potongan tadi, `a` = 5 dan `b` = 10.

```
indeks:   5        6        7        8        9
ts    : 400118   401118   402118   403118   404118
                            ↑   t = 402500   ↑
                          i = 7            i + 1 = 8
```

Posisi kendaraan dihitung di antara titik 7 dan 8: `f = (402500 − 402118) / 1000 = 0,382`,
yaitu 38,2% perjalanan dari titik 7 ke titik 8.

**Kasus khusus: `t` sebelum titik pertama kendaraan di potongan ini.**
Contohnya `t` = 400000. Hasil pencarian adalah `a - 1` = 4, yang **bukan** milik kendaraan 1.
Itu tanda untuk memakai titik `prev[1]` (399118) sebagai titik awal, dan indeks 5 sebagai
titik sesudahnya.

**Kasus khusus: titik terakhir kendaraan di potongan ini.**
Titik sesudahnya adalah `next[v]` (titik pertama sesudah potongan). Contohnya kendaraan 1 di
`t` = 404500: `i` = 9 (404118), dan titik sesudahnya `next.ts[1]` = 405118. Potongan berikutnya
tidak perlu dimuat, jadi kendaraan yang sinyalnya hilang melewati beberapa potongan tetap
bergerak mulus.

**Kasus khusus: kendaraan tanpa titik sama sekali di potongan ini** (`a` = `b`, misalnya sinyal
hilang sepanjang potongan). Titik awalnya `prev[v]` dan titik sesudahnya `next[v]`.

**Kursor: supaya tidak mencari dari nol setiap frame.**
Playback berjalan maju sedikit demi sedikit, jadi titik yang dicari biasanya **sama atau
beberapa langkah setelah** frame sebelumnya. Hasil pencarian terakhir disimpan per kendaraan:

```js
_cursorChunk[v] = k    // potongan terakhir yang dicari
_cursorIndex[v] = i    // indeks terakhir yang ditemukan
```

Frame berikutnya mulai dari `_cursorIndex[v]` dan maju paling banyak 8 langkah. Kalau belum
ketemu (misalnya setelah user menggeser slider), barulah dipakai pencarian biner di antara
`a` dan `b`. Saat seek, semua kursor direset.

---

## 5. Rute kendaraan

Rute disimpan sebagai **potongan garis (segmen)** dalam satu `Float32Array` selang-seling
dengan **stride 9** (`ROUTE_STRIDE`):

| Indeks dalam segmen | Isi |
| --- | --- |
| 0, 1 | titik awal (x, y) |
| 2, 3 | titik akhir (x, y) |
| 4, 5 | waktu di titik awal dan akhir (detik sejak awal playback) |
| 6, 7 | jarak kumulatif di titik awal dan akhir (untuk jarak antar-penanda arah) |
| 8 | **nomor kendaraan `v`** |

```js
segments[s × 9 + 0]   // x awal segmen s
segments[s × 9 + 4]   // waktu awal segmen s
segments[s × 9 + 8]   // milik kendaraan nomor berapa
```

Rute yang tampil di panel playback hanya rute **kendaraan yang dipilih**. Rute itu dibangun
khusus dari titik-titik kendaraan tersebut (`showVehicleRoute`), jadi semua segmennya memiliki
`v` yang sama.

Indeks 8 menjadi penting kalau rute **banyak kendaraan** dimuat sekaligus (`buildRoutes`).
Dalam mode `selected`, layer menyalin segmen yang indeks 8-nya sama dengan `v` terpilih ke
buffer GPU kecil tersendiri (`_selectedRouteSegments`), jadi GPU hanya menggambar segmen
kendaraan itu.

**Pemisah sudah/belum dilewati:** setiap frame, yang dikirim ke GPU hanya **waktu sekarang**.
GPU membandingkannya dengan waktu segmen (indeks 4 dan 5): yang sebelum waktu sekarang
digambar tegas, sisanya transparan.

**Hitungan titik yang sudah dilewati:** rute juga menyimpan `pointTimes`, yaitu waktu setiap
titik GPS yang urut naik. Jumlah titik sampai waktu `t` dicari dengan pencarian biner, lalu
ditampilkan di panel dan popup sebagai "Sudah dilewati".

---

## 6. Jembatan playback ke peta

Playback **tidak** menggambar sendiri. Ia memakai layer yang sama dengan realtime. Dari nomor
`v` sampai ke layar, jalurnya:

```
nomor kendaraan v = 41
      │  vehicles[41].id
      ▼
id 'PB-00042'
      │  layer.updateMarkers([{ id: 'PB-00042', lat, lng, heading }])
      ▼
_markers.get('PB-00042')   → objek marker               (bagian 3.1)
      │  marker._spriteSlot
      ▼
slot GPU, misalnya 17      → tulis dinamis[51], [52], [53]  (bagian 3.3)
      ▼
digambar
```

Dua penghematan di jembatan ini:
- **Hanya yang berubah dikirim.** Kalau posisi dan heading sama dengan `_lastLat[v]`,
  `_lastLng[v]`, `_lastHeading[v]`, kendaraan itu dilewati.
- **Objek update dipakai ulang.** `_moves[v]` sudah berisi `{ id }` sejak awal. Setiap frame
  hanya lat/lng/heading-nya yang diganti, jadi tidak ada objek baru yang membebani memori.

---

## 7. Aturan yang harus dijaga

| Aturan | Akibat kalau dilanggar |
| --- | --- |
| Urutan dan jumlah kendaraan di data history **sama persis** dengan daftar kendaraan | jumlah berbeda: potongan ditolak dengan pesan error. **Urutan berbeda: rute dan posisi kendaraan tertukar diam-diam, tanpa error.** |
| Titik setiap kendaraan **urut waktu naik** | pencarian (bagian 4.5) memberi hasil salah; frontend menolak data yang tidak urut |
| `offsets` naik, mulai dari 0, dan elemen terakhirnya = jumlah titik | ditolak frontend |
| id kendaraan **unik** | `addMarker`/`setMarkers` melempar error "ID sudah digunakan" |
| Objek marker **diubah di tempat**, tidak diganti | grid dan slot GPU menunjuk ke objek lama; posisi di peta tidak ikut berubah |
| Jangan menyimpan **slot GPU** sebagai identitas kendaraan | slot bisa berubah setiap rebuild; selalu gunakan id |

---

## 8. Melihatnya sendiri di browser

Saat `npm run dev`, buka playback, lalu jalankan di **Console** DevTools:

```js
const s = __playback.store                    // HistoryStore
const [k, chunk] = [...s._chunks][0]          // potongan pertama yang dimuat
const c = chunk.data
c.offsets.slice(0, 4)                         // batas indeks 3 kendaraan pertama

// titik kendaraan nomor 0
for (let i = c.offsets[0]; i < c.offsets[1] && i < c.offsets[0] + 5; i++) {
  console.log(new Date(c.ts[i]).toLocaleTimeString(), c.lat[i] / 1e7, c.lng[i] / 1e7)
}

__playback.vehicles[0].id                     // nomor 0 → id
s._cursorIndex[0]                             // kursor pencarian kendaraan 0
```

`__playback` hanya tersedia di mode dev.

### Peta file

| Topik | File |
| --- | --- |
| Map id → marker, update realtime, picking | `src/webgl/WebGLLayer.js` |
| Grid lokasi | `src/webgl/SpatialGrid.js` |
| Slot GPU, stride, dirty | `src/webgl/InstanceBuffer.js` |
| Potongan, `offsets`, `prev`/`next`, kursor, `sample` | `src/playback/historyStore.js` |
| Pencarian titik (`seekIndex`) | `src/playback/interpolate.js` |
| Array per kendaraan, jembatan ke layer | `src/playback/PlaybackEngine.js` |
| Segmen rute, `pointTimes` | `src/playback/routeBuilder.js` |
| Format data dari backend | [`docs/history-api.md`](history-api.md) |

---

| ← Sebelumnya | Berikutnya → |
| --- | --- |
| [4. Dasar-dasar: koordinat peta dan WebGL](dasar-koordinat-dan-webgl.md) | [6. Kontrak API history](history-api.md) |
