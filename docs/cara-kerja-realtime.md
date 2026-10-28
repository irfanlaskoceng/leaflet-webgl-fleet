# Cara kerja realtime

> Urutan baca **1 dari 6**. Panduan lengkap ada di [docs/README.md](README.md).

Dokumen ini menjelaskan **gambaran besar** mode realtime: bagaimana posisi kendaraan dari
server sampai tergambar di peta, dan kenapa tetap ringan untuk puluhan ribu kendaraan. Istilah
teknisnya (proyeksi, shader, buffer, slot) dijelaskan lebih dalam di dokumen-dokumen
berikutnya. Di sini cukup dipahami tujuannya.

Daftar isi:
1. [Masalahnya: kenapa tidak memakai marker Leaflet biasa](#1-masalahnya-kenapa-tidak-memakai-marker-leaflet-biasa)
2. [Bagian-bagiannya](#2-bagian-bagiannya)
3. [Data masuk](#3-data-masuk)
4. [Banyak update, satu kali menggambar](#4-banyak-update-satu-kali-menggambar)
5. [Hanya kendaraan di sekitar layar (resident set)](#5-hanya-kendaraan-di-sekitar-layar-resident-set)
6. [Geser dan zoom tanpa mengirim ulang data](#6-geser-dan-zoom-tanpa-mengirim-ulang-data)
7. [Hanya yang berubah yang dikirim](#7-hanya-yang-berubah-yang-dikirim)
8. [Ikon dan warna](#8-ikon-dan-warna)
9. [Label](#9-label)
10. [Urutan menggambar satu frame](#10-urutan-menggambar-satu-frame)
11. [Klik, popup, dan follow](#11-klik-popup-dan-follow)
12. [Kalau terjadi masalah](#12-kalau-terjadi-masalah)
13. [Ringkasan alur dan angka performa](#13-ringkasan-alur-dan-angka-performa)

---

## 1. Masalahnya: kenapa tidak memakai marker Leaflet biasa

Marker Leaflet biasa (`L.marker`) adalah **satu elemen HTML per kendaraan**. Setiap kali
kendaraan bergerak, browser harus menghitung ulang letak elemen itu dan menggambar ulang
halaman.

| Jumlah kendaraan | Marker Leaflet biasa (HTML) | Layer ini (WebGL) |
| --- | --- | --- |
| 100 | lancar | lancar |
| 5.000 | mulai berat, geser peta tersendat | lancar |
| 100.000 | browser praktis macet | lancar (diuji) |

Layer ini tidak membuat elemen HTML per kendaraan. Semua kendaraan digambar oleh **GPU**
(kartu grafis) di **satu `<canvas>`**, dengan beberapa perintah gambar saja, berapa pun jumlah
kendaraannya. GPU dirancang untuk menggambar jutaan bentuk sekaligus, jadi pekerjaan ini
sangat cocok untuknya.

Layer ini adalah layer Leaflet biasa (`L.Layer`). Ia ditambahkan ke peta dengan `addTo(map)`,
dan canvas-nya ada di *overlay pane* Leaflet, di atas peta dasar (tile OpenStreetMap).

---

## 2. Bagian-bagiannya

```
  sumber data (WebSocket / demo)
          │  { id, lat, lng, heading }
          ▼
┌──────────────────────────────────────────────────────────┐
│ WebGLLayer  (API publik: setMarkers, updateMarkers, …)   │
│                                                          │
│   _markers (Map id → marker)     SpatialGrid (lokasi)    │
│          │                               │               │
│          ▼                               ▼               │
│   InstanceBuffer (slot GPU)  ◄──  pilih kendaraan di     │
│   LabelAtlas (teks label)         sekitar layar          │
└──────────┬───────────────────────────────────────────────┘
           │ unggah data yang berubah
           ▼
┌──────────────────────────────┐
│ WebGLContext + shaders  (GPU)│ → canvas di atas peta
└──────────────────────────────┘
```

| Bagian | File | Tugasnya |
| --- | --- | --- |
| **Sumber data** | `src/App.vue` (demo) | di demo, menggerakkan kendaraan palsu setiap 80 ms. Di aplikasi asli, diganti WebSocket. |
| **Layer** | `src/webgl/WebGLLayer.js` | API publik, mengatur semua bagian lain, menangani klik/popup/follow |
| **Model marker** | `src/webgl/markerModel.js` | memeriksa dan merapikan data kendaraan (warna, ukuran, heading 0–360) |
| **Grid lokasi** | `src/webgl/SpatialGrid.js` | menjawab "kendaraan mana saja di area ini?" dengan cepat |
| **Slot GPU** | `src/webgl/InstanceBuffer.js` | menyiapkan data gambar setiap kendaraan dalam bentuk yang dimengerti GPU |
| **Label** | `src/webgl/LabelAtlas.js`, `declutter.js`, `labelLayout.js` | menggambar teks sekali ke "lembar stiker", menyembunyikan label yang bertumpukan |
| **GPU** | `src/webgl/WebGLContext.js`, `shaders.js` | mengirim data ke GPU dan memerintahkannya menggambar |
| **Proyeksi** | `src/webgl/projection.js` | mengubah lat/lng menjadi koordinat datar (piksel) |

---

## 3. Data masuk

Ada tiga cara memasukkan data kendaraan:

```js
layer.setMarkers([...])        // ganti semua kendaraan sekaligus (misalnya saat awal)
layer.addMarker({ ... })       // tambah satu
layer.updateMarkers([          // update banyak sekaligus (paling sering dipakai)
  { id: 'VH-001', lat: -6.2146, lng: 106.8451, heading: 90 },
  { id: 'VH-002', lat: -6.2200, lng: 106.8500, heading: 180 },
])
```

Setiap update melewati langkah-langkah ini:

1. **Cari kendaraannya** berdasarkan id di `_markers` (Map). Id yang tidak dikenal dilewati
   dan dihitung sebagai `skipped`.
2. **Jalur cepat atau jalur umum:**
   - kalau update hanya berisi `id`, `lat`, `lng`, `heading` (kasus paling umum), dipakai
     **jalur cepat**: angkanya diperiksa, lalu objek marker diubah di tempat, tanpa membuat
     objek baru;
   - kalau ada perubahan lain (ikon, warna, label), dipakai **jalur umum**: semua data
     diperiksa ulang lewat `markerModel.js`.
3. **Ubah lat/lng menjadi koordinat datar** (proyeksi). Ini dihitung **sekali** setiap posisi
   berubah, bukan setiap frame. Hasilnya disimpan di marker sebagai `wx`, `wy`.
4. **Perbarui grid lokasi**, kalau kendaraan pindah kotak.
5. **Perbarui slot GPU**, kalau kendaraan ada di sekitar layar (bagian 5).
6. **Jadwalkan gambar ulang** (bagian 4).

Update yang salah (misalnya `lat` bukan angka) tidak membatalkan update lain dalam satu
panggilan. Update itu dilewati dan dilaporkan di hasil `updateMarkers()` sebagai `errors`.

---

## 4. Banyak update, satu kali menggambar

Data dari WebSocket bisa datang ratusan kali per detik, sedangkan layar hanya diperbarui
±60 kali per detik. Menggambar ulang setiap ada update akan sia-sia.

Karena itu layer hanya **menjadwalkan** penggambaran dengan `requestAnimationFrame`, yaitu
"gambar sebelum layar diperbarui berikutnya". Kalau sudah ada jadwal, update berikutnya tidak
menambah jadwal baru:

```
update A ─┐
update B ─┼─→ satu jadwal gambar ─→ frame berikutnya: gambar SEKALI (A, B, C sekaligus)
update C ─┘
```

Kirim update dalam satu panggilan `updateMarkers([...])` sebanyak mungkin, jangan satu per
satu, supaya pekerjaan per update sekecil mungkin.

---

## 5. Hanya kendaraan di sekitar layar (resident set)

Dari 100 ribu kendaraan, yang terlihat di layar mungkin hanya beberapa ratus. Mengirim semuanya
ke GPU sia-sia.

Layer hanya menyiapkan kendaraan di **area layar ditambah margin** (bawaan: 50% ukuran layar di
setiap sisi, `residentPadding`). Kumpulan kendaraan ini disebut **resident set**. Masing-masing
mendapat satu **slot** di buffer GPU.

```
┌─────────────────────────────────────┐
│          area resident              │  ← kendaraan di sini disiapkan di GPU
│     ┌─────────────────────┐         │
│     │     layar (peta)    │         │
│     │   •   •    •        │         │
│     └─────────────────────┘    •    │  ← sudah siap sebelum terlihat saat peta digeser
│  •                                  │
└─────────────────────────────────────┘
       •   ← di luar: tidak dikirim ke GPU, tapi tetap disimpan dan diupdate di memori
```

Grid lokasi (`SpatialGrid`) dipakai untuk mencari kendaraan di area ini **tanpa memeriksa
semua kendaraan satu per satu**.

**Saat zoom jauh (misalnya melihat seluruh kota):** kalau area resident sudah memuat ≥ 30%
dari semua kendaraan (dan totalnya ≤ 250 ribu), **semua** kendaraan langsung dijadikan
resident. Dengan begitu, menggeser peta tidak pernah memicu penyusunan ulang.

**Resident set disusun ulang (rebuild) kalau:**
- peta digeser sampai layar mendekati tepi area resident;
- zoom berubah 1 level atau lebih;
- label harus mulai atau berhenti tampil (melewati `labelMinZoom`);
- kendaraan baru masuk area tapi slot cadangannya habis.

Rebuild butuh ±10–40 ms untuk 100 ribu kendaraan, dan hanya terjadi sesekali.

Kendaraan yang **masuk atau keluar** area tanpa rebuild cukup mengambil atau melepas satu slot.
Detail slot ada di [indeks-data.md bagian 3.3](indeks-data.md#33-slot-gpu-instancebuffer-di-mana-data-gambar-kendaraan-ini).

---

## 6. Geser dan zoom tanpa mengirim ulang data

Ini salah satu kunci kecepatannya.

Posisi setiap kendaraan di GPU disimpan **relatif terhadap satu titik acuan** (*origin*,
yaitu titik tengah peta saat resident set disusun), dalam piksel pada zoom saat itu.

- **Saat peta digeser:** yang dikirim ke GPU hanya **satu pasang angka**, yaitu letak origin di
  layar sekarang. GPU menambahkan angka itu ke posisi semua kendaraan.
- **Saat zoom berubah sedikit** (di bawah 1 level): yang dikirim hanya **satu angka skala**,
  misalnya 1,41× untuk setengah level.
- **Saat animasi zoom** (scroll mouse): canvas diperbesar atau diperkecil dengan CSS seperti
  layer Leaflet lainnya, lalu digambar ulang sekali saat animasi selesai.

Jadi menggeser peta berisi 100 ribu kendaraan hanya butuh ±0,2 ms per frame. Penjelasan
koordinat dan origin ada di [dasar-koordinat-dan-webgl.md](dasar-koordinat-dan-webgl.md).

---

## 7. Hanya yang berubah yang dikirim

Mengirim data ke GPU butuh waktu, jadi layer berusaha mengirim **sesedikit mungkin**:

1. **Data dipisah menjadi dua aliran.** *Dinamis* berisi posisi dan heading (3 angka, 12 byte),
   dan hampir selalu berubah. *Statis* berisi ukuran, warna, dan anchor (8 angka), dan jarang
   berubah. Kendaraan yang hanya bergerak cukup mengirim 12 byte.
2. **Perubahan yang tidak terlihat dilewati.** Kalau kendaraan bergeser **kurang dari
   0,25 piksel** di layar dan berputar sangat sedikit (`updateEpsilonPx`), datanya tidak
   dikirim ulang. Perubahan kecil tetap dikumpulkan: setelah totalnya melewati 0,25 piksel,
   barulah dikirim, jadi posisinya tidak pernah meleset lebih dari itu.
3. **Hanya slot yang berubah yang dikirim.** Slot yang berubah ditandai (*dirty*). Saat
   menggambar, hanya rentang slot itu yang diunggah, dan slot yang berdekatan digabung menjadi
   satu unggahan.

Hasilnya: dengan 10 ribu kendaraan bergerak per tick, yang diunggah ke GPU hanya ±117 KB per
frame.

---

## 8. Ikon dan warna

- **Ikon dimuat sekali per URL**, berapa pun jumlah kendaraan yang memakainya. PNG, JPG, dan
  WebP dimuat sebagai gambar biasa. SVG digambar dulu ke canvas pada ukuran 128 piksel
  (`svgRasterSize`) supaya tetap tajam.
- Ikon yang sudah dimuat menjadi **texture** di GPU, yaitu gambar yang siap ditempelkan ke
  bentuk.
- **Warna per kendaraan tidak butuh texture baru.** Warna (`color: [r, g, b, a]`) dikalikan
  dengan warna ikon di GPU. Di demo, cara ini dipakai untuk menandai GPS jump dengan warna merah.
- **Ikon diputar sesuai heading** di GPU: 0° = menghadap utara (atas), 90° = timur (kanan).
- Kendaraan dengan **ikon yang sama dikelompokkan**. Satu kelompok digambar dengan **satu
  perintah** ke GPU (*draw call*), jadi 3 jenis ikon = 3 perintah, berapa pun jumlah
  kendaraannya.
- Kalau ikon gagal dimuat, layer mengirim event `textureerror` berisi URL-nya. Kendaraan
  dengan ikon itu tidak digambar sampai ikonnya tersedia.

---

## 9. Label

Menggambar teks itu mahal. Karena itu teks label **digambar sekali** ke lembaran gambar besar
(*atlas*, 2048×2048 piksel, maksimal 4 lembar), mirip lembar stiker. Setiap label yang tampil
di peta hanyalah **potongan dari lembar stiker itu** yang ditempelkan di bawah kendaraan.

- **Teks label:** `marker.label`, kalau tidak ada `marker.name`, kalau tidak ada `marker.id`.
- **Mulai tampil di zoom 15** (`labelMinZoom`). Di zoom jauh, label terlalu padat untuk dibaca.
- **Label yang bertumpukan disembunyikan** (`labelCollision`). Label diurutkan menurut
  prioritas: kendaraan yang popup-nya terbuka atau sedang di-follow selalu didahulukan, lalu
  `labelPriority` yang lebih tinggi. Label yang menabrak label berprioritas lebih tinggi tidak
  ditampilkan.
- **Saat kendaraan bergerak,** label ikut bergeser setiap frame, tetapi pengecekan tumpukannya
  hanya diulang paling sering setiap **300 ms** (`labelRefreshMs`), karena pengecekan ini cukup
  berat.
- **Arah label** (`labelRotation`): `'none'` (selalu mendatar), `'heading'` (ikut arah
  kendaraan), atau `'heading-upright'` (ikut arah tetapi tidak pernah terbalik).
- Label yang tidak berputar diselaraskan ke grid piksel layar supaya teksnya tajam.

---

## 10. Urutan menggambar satu frame

```
1. follow/popup: geser peta atau popup ke posisi terbaru (kalau aktif)
2. perlu rebuild resident set?  ya → susun ulang slot  │  tidak → perbarui label kalau perlu
3. unggah slot yang berubah ke GPU (kendaraan, lalu label)
4. bersihkan canvas
5. gambar RUTE        (playback saja)        ← paling bawah
6. gambar KENDARAAN   (satu perintah per ikon)
7. gambar LABEL       (satu perintah per lembar atlas)   ← paling atas
8. kirim event 'render' berisi statistik (getStats())
```

Yang digambar belakangan tampil di atas, jadi label tidak pernah tertutup kendaraan.

---

## 11. Klik, popup, dan follow

### Klik dan hover

Klik tidak memakai elemen HTML per kendaraan, jadi layer **menghitung sendiri** kendaraan mana
yang diklik:

1. Grid lokasi memberikan kendaraan di sekitar titik klik.
2. Untuk setiap kandidat, dihitung apakah titik klik ada di dalam ikon (yang sudah diputar)
   atau labelnya. Toleransinya 3 piksel untuk mouse dan 10 piksel untuk sentuhan
   (`hitTolerance`).
3. Kalau beberapa kendaraan kena, yang dipilih adalah yang tergambar paling atas. Label
   menang atas ikon.

Hasilnya dikirim sebagai event `click` (`{ id, marker, latlng }`). Saat mouse bergerak, cara
yang sama dipakai untuk event `mouseover`/`mouseout` dan kursor berbentuk tangan.

### Popup

```js
layer.bindMarkerPopup(buatIsiPopup, { update: perbaruiIsiPopup })
```

Saat kendaraan diklik, popup Leaflet dibuka di atas ikonnya. Setiap kali kendaraan itu
bergerak, popup **ikut pindah** dan fungsi `update` dipanggil supaya isinya (kecepatan,
waktu, dan sebagainya) ikut diperbarui. Pembaruan ini dilakukan sekali per frame, berapa pun
jumlah update yang masuk.

### Follow

```js
layer.follow('VH-001')
```

Peta digeser mengikuti kendaraan, dengan animasi 0,25 detik ke setiap posisi baru
(`followDuration`). Follow berhenti otomatis kalau user menyeret peta atau kendaraannya
dihapus, dan layer mengirim event `followend` dengan alasannya.

---

## 12. Kalau terjadi masalah

| Kejadian | Yang dilakukan layer |
| --- | --- |
| Browser tidak mendukung WebGL 2 | event `error` berisi pesan "WebGL 2 tidak tersedia di browser ini." Peta dasar tetap tampil, tapi kendaraan tidak. |
| GPU di-reset oleh browser (*context lost*, misalnya driver crash atau terlalu banyak tab) | event `contextlost`. Setelah browser memulihkannya, semua texture dan buffer dibuat ulang otomatis, lalu event `contextrestored`. |
| Ikon gagal dimuat | event `textureerror` berisi URL |
| Web font selesai dimuat setelah label digambar | atlas label digambar ulang dengan font yang benar |
| Data kendaraan tidak valid | `addMarker`/`setMarkers` melempar error yang jelas; `updateMarkers` melewati item yang salah dan melaporkannya |

---

## 13. Ringkasan alur dan angka performa

```
WebSocket ──► updateMarkers([...])
                 │  Map id → marker, ubah di tempat, proyeksi sekali
                 │  grid lokasi: pindah kotak kalau perlu
                 │  slot GPU: tulis 12 byte kalau berubah > 0,25 px
                 ▼
            jadwal gambar (sekali per frame)
                 ▼
            unggah slot yang berubah → GPU menggambar rute, kendaraan, label
```

Hasil benchmark pada satu mesin desktop (dari README), 100 ribu kendaraan dengan 10 ribu
bergerak per tick:

| Skenario | Hasil |
| --- | --- |
| Menggambar satu frame saat update realtime (p50 / p95) | 0,6 / 1,1 ms |
| Menerapkan 10 ribu update | 2,5 ms |
| Diunggah ke GPU per frame | ±117 KB |
| Geser peta | 0,2 ms per frame, tanpa rebuild |
| Rebuild saat zoom berubah | ±10–40 ms |

Satu frame pada 60 FPS punya waktu 16,7 ms, jadi pekerjaan layer hanya memakai sebagian kecil
dari waktu itu.

---

| ← Sebelumnya | Berikutnya → |
| --- | --- |
| [Panduan membaca](README.md) | [2. Cara kerja playback](cara-kerja-playback.md) |
