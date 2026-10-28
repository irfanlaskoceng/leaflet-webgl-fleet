# Cara kerja playback

> Urutan baca **2 dari 8**. Panduan lengkap ada di [docs/README.md](README.md).

Dokumen ini menjelaskan **gambaran besar** playback: bagian-bagiannya, tugas masing-masing,
dan apa yang terjadi di setiap frame. Detail teknisnya (typed array, indeks, format data)
ada di dokumen-dokumen berikutnya.

Cara paling mudah membayangkannya: **playback itu seperti pemutar video**. Bedanya, yang
diputar bukan gambar, melainkan **posisi GPS ribuan kendaraan**.

Daftar isi:
1. [Lima bagian utama](#1-lima-bagian-utama)
2. [Jam: satu jam untuk semua kendaraan](#2-jam-satu-jam-untuk-semua-kendaraan)
3. [Gudang data: dimuat per potongan waktu](#3-gudang-data-dimuat-per-potongan-waktu)
4. [Inti utamanya: posisi di antara dua titik](#4-inti-utamanya-posisi-di-antara-dua-titik)
5. [Satu frame dari awal sampai akhir](#5-satu-frame-dari-awal-sampai-akhir)
6. [Rute kendaraan yang dipilih](#6-rute-kendaraan-yang-dipilih)
7. [Sumber data: simulasi atau backend asli](#7-sumber-data-simulasi-atau-backend-asli)

---

## 1. Lima bagian utama

```
┌──────────────────┐
│  PlaybackPanel   │  tombol Play/Pause, slider waktu, kecepatan 1×–300×
│  (tampilan)      │
└────────┬─────────┘
         │ perintah: play, seek ke 09:30, speed 10×
┌────────▼─────────┐
│  PlaybackEngine  │  "sutradara": menjalankan semuanya setiap frame
└──┬──────┬──────┬─┘
   │      │      │
┌──▼───┐ ┌▼──────────┐ ┌▼───────────┐
│ Jam  │ │ Gudang    │ │ Layer peta │
│      │ │ data      │ │ WebGL      │
└──────┘ └─────┬─────┘ └────────────┘
               │ minta data per potongan waktu
         ┌─────▼──────┐
         │ Sumber data│  sintetis (simulasi) atau HTTP (backend asli)
         └────────────┘
```

| Bagian | File | Tugasnya |
| --- | --- | --- |
| **Tampilan** | `src/components/PlaybackPanel.vue` | tombol, slider, info. Hanya mengirim perintah ke Engine. |
| **Sutradara** | `src/playback/PlaybackEngine.js` | setiap frame: baca jam → pastikan data ada → hitung posisi → kirim ke peta |
| **Jam** | `src/playback/clock.js` | menyimpan "sekarang jam berapa di dalam playback" |
| **Gudang data** | `src/playback/historyStore.js` | menyimpan titik GPS per potongan waktu, memuat dan membuangnya |
| **Sumber data** | `src/playback/syntheticSource.js`, `src/playback/httpSource.js` | membuat atau mengunduh titik GPS |
| **Layer peta** | `src/webgl/WebGLLayer.js` | menggambar kendaraan dan rute di GPU. Layer yang sama dipakai realtime. |

---

## 2. Jam: satu jam untuk semua kendaraan

Ada **satu jam utama** (`PlaybackClock`). Semua kendaraan membaca jam yang sama, sehingga
semuanya selalu sinkron.

Setiap frame, jam maju sebesar **waktu nyata yang berlalu × kecepatan**:

```
Jarak antar-frame = 16 ms (60 FPS)
Speed 1×  → jam playback maju 16 ms
Speed 10× → jam playback maju 160 ms
Speed 60× → jam playback maju ±1 detik
```

Karena memakai waktu nyata, bukan "+1 langkah per frame", playback berjalan dengan tempo yang
sama di laptop cepat maupun lambat.

- **Pause:** jam berhenti maju.
- **Seek** (geser slider): jam langsung diset ke waktu yang dipilih.
- **Tab disembunyikan:** jam ditahan, supaya tidak melompat saat tab dibuka lagi.
- **Sampai akhir rentang:** Play lagi akan mulai dari awal.

---

## 3. Gudang data: dimuat per potongan waktu

Data 6 jam untuk 1.000 kendaraan berisi ±21 juta titik, terlalu besar untuk dimuat sekaligus.
Karena itu waktu dibagi menjadi **potongan** (*chunk*), misalnya per 5 menit:

```
06:00   06:05   06:10   06:15   06:20   06:25 …
  [ 0 ]  [ 1 ]   [ 2 ]   [ 3 ]   [ 4 ]
             ▲
       jam sekarang 06:07
```

Gudang (`HistoryStore`) hanya memuat potongan **di sekitar jam sekarang**:

- **Duluan:** potongan yang sedang diputar, lalu potongan **berikutnya**, supaya tidak tersendat.
- **Semakin cepat speed-nya, semakin jauh ke depan** yang disiapkan, yaitu setara 30 detik
  playback × kecepatan.
- Paling banyak **2 potongan diunduh bersamaan**.
- Kalau memori melewati batas (bawaan **256 MB**), potongan yang paling lama tidak dipakai
  **dibuang**. Kalau nanti dibutuhkan lagi, potongan itu dimuat ulang.
- Kalau user menggeser slider, unduhan yang sudah tidak dibutuhkan **dibatalkan**.
- Kalau unduhan gagal, dicoba lagi otomatis setelah ±2 detik.

Panjang potongan bergantung pada jumlah kendaraan: 1–15 menit, dengan target ±500 ribu titik
per potongan. Isinya berupa kolom typed array (`ts`, `lat`, `lng`, `heading`, `speed`) dan
`offsets`. Penjelasannya ada di [indeks-data.md bagian 4](indeks-data.md#4-playback).

---

## 4. Inti utamanya: posisi di antara dua titik

GPS hanya mengirim posisi **setiap beberapa detik**, sementara layar menggambar **60× per
detik**. Jadi posisi di antara dua titik harus **dihitung**. Proses ini disebut
**interpolasi**.

Contoh: kendaraan A, jam playback sekarang **08:00:00,25**.

```
titik GPS:   08:00:00               08:00:01
             (-6.21460, 106.84510)  (-6.21455, 106.84515)
                  •───────●──────────────────•
                          ▲
                  jam sekarang 08:00:00,25
```

Langkahnya (`historyStore.sample()`):

1. **Cari dua titik** yang mengapit jam sekarang: 08:00:00 dan 08:00:01.
2. **Hitung seberapa jauh di antaranya:**
   `f = (08:00:00,25 − 08:00:00) / (08:00:01 − 08:00:00) = 0,25`, yaitu 25% perjalanan.
3. **Hitung posisinya:**
   ```
   lat = -6.21460 + (-6.21455 − -6.21460) × 0,25 = -6.2145875
   lng = 106.84510 + (106.84515 − 106.84510) × 0,25 = 106.8451125
   ```
   Heading dihitung dengan cara yang sama, tetapi lewat **jalur terpendek**. Dari 350° ke 10°,
   hasilnya melewati 0°, bukan berputar balik lewat 180°.
4. **Tentukan status kendaraan:**

| Status | Kapan | Tampilan |
| --- | --- | --- |
| Bergerak (`moving`) | ada titik sebelum dan sesudah | posisi hasil interpolasi |
| Berhenti (`stopped`) | kecepatan di kedua titik ≤ 1 km/jam | posisi **ditahan** supaya tidak bergoyang karena noise GPS |
| Selesai (`ended`) | tidak ada titik lagi sampai akhir rentang | diam di titik terakhir, tampil normal |
| Belum muncul (`hidden`) | belum ada titik sama sekali sebelum jam ini | disembunyikan |
| Memuat (`loading`) | potongan datanya belum selesai diunduh | posisi terakhir dipertahankan |

**Kalau sinyal hilang,** kendaraan digerakkan lurus dari titik terakhir sebelum sinyal hilang ke
titik pertama setelah sinyal kembali. Setiap potongan membawa titik terakhir **sebelum** dan titik
pertama **sesudah** potongan itu (`prev` dan `next`), jadi kendaraan selalu tahu dari mana dan
ke mana ia bergerak, walaupun potongan lain belum dimuat.

Cara mencari kedua titik itu dengan cepat (pencarian biner dan kursor per kendaraan)
dijelaskan di [indeks-data.md bagian 4.5](indeks-data.md#45-mencari-titik-di-sekitar-waktu-sekarang-sample).

---

## 5. Satu frame dari awal sampai akhir

Setiap frame (`PlaybackEngine.frame()`, dipanggil lewat `requestAnimationFrame`, ±60× per detik):

```
1. Jam maju                                → t = 08:00:00,25
2. Gudang: "pastikan data sekitar t ada"   → mulai unduh potongan kalau perlu
3. Untuk SETIAP kendaraan:
     posisi = sample(kendaraan, t)         → hitung seperti bagian 4
     kalau posisi/heading berubah → masukkan ke daftar update
4. Kirim daftar update ke peta             → layer.updateMarkers(updates)
5. Peta (WebGL) menggambar ulang
```

Penghematan yang penting:
- **Hanya yang berubah yang dikirim.** Kendaraan yang berhenti tidak dikirim ulang.
- **Objek update dipakai ulang.** Engine tidak membuat objek baru setiap frame, jadi tidak ada
  sampah memori yang membuat animasi patah-patah.
- **Saat pause,** perhitungan dilewati, kecuali setelah seek atau saat ada data baru.

Hasil uji di satu mesin desktop: 10.000 kendaraan dihitung ±1,2 ms dan dikirim ke peta ±1,2 ms
per frame.

---

## 6. Rute kendaraan yang dipilih

Saat Anda mengklik satu kendaraan:

1. **Semua titik GPS** kendaraan itu selama rentang playback diambil. Di mode HTTP, lewat
   `GET /vehicles/{id}/track`.
2. Titik-titik itu disambung menjadi **segmen garis** (`routeBuilder.js`). Setiap segmen
   menyimpan **waktu** di titik awal dan akhirnya.
3. Semua segmen dikirim **sekali** ke GPU.
4. Setiap frame, yang dikirim ke GPU **hanya jam sekarang**. GPU sendiri yang memutuskan bagian
   mana yang sudah dilewati (garis tegas) dan mana yang belum (garis transparan). Karena itu
   rute ribuan titik tetap ringan.

Rute juga diberi **penanda arah** (chevron, segitiga, bulatan, atau gambar PNG) dengan jarak
antar-penanda yang rata di layar. Penjelasannya ada di README bagian "Rute di peta".

---

## 7. Sumber data: simulasi atau backend asli

Engine tidak peduli dari mana datanya, selama sumber datanya punya fungsi yang sama:
"berikan titik GPS semua kendaraan dari jam X sampai Y".

| Sumber | Dipakai untuk |
| --- | --- |
| **Sintetis** (`syntheticSource.js`) | demo. Membuat data palsu kendaraan yang berjalan di grid jalan (blok 120 m, belok 90°), lengkap dengan berhenti, sinyal hilang, dan noise GPS. Dijalankan di Web Worker supaya peta tidak tersendat. |
| **HTTP** (`httpSource.js`) | data asli dari backend lewat API di [history-api.md](history-api.md) |

Saat pindah ke data asli, yang diganti **hanya sumber datanya**. Jam, gudang, interpolasi, dan
peta tetap sama.

---

**Ringkasnya:** jam menentukan "sekarang", dan gudang memastikan data di sekitar "sekarang"
sudah ada. Setiap frame, posisi setiap kendaraan dihitung di antara dua titik GPS terdekat,
lalu hanya yang berubah yang dikirim ke peta.

---

| ← Sebelumnya | Berikutnya → |
| --- | --- |
| [1. Cara kerja realtime](cara-kerja-realtime.md) | [3. Dasar-dasar: byte, angka, dan typed array](dasar-typed-array.md) |
