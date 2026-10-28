# Panduan membaca dokumentasi

Dokumen-dokumen di folder ini saling bergantung. Bacalah **sesuai urutan** supaya setiap
konsep sudah dikenal sebelum dipakai di dokumen berikutnya.

## Prinsip urutannya

```
  gambaran besar  →  dasar-dasar          →  detail cara kerja  →  kontrak dengan backend  →  konteks proyek
  (apa & kenapa)     (alatnya)               (bagaimana persisnya)  (aturan data dari luar)    (kenapa begini & posisi sekarang)
   1 realtime        3 typed array           5 indeks data          6 API history              7 keputusan desain
   2 playback        4 koordinat & WebGL                                                       8 status dan rencana
```

Jangan mulai dari detail. Tanpa gambaran besar, istilah seperti `offsets` atau "slot GPU"
terasa tidak ada tujuannya. Sebaliknya, gambaran besar tanpa dasar-dasarnya akan membuat
detailnya membingungkan.

---

## Urutan lengkap (developer frontend)

| No | Dokumen | Isi | Waktu baca |
| --- | --- | --- | --- |
| 0 | [README utama](../README.md): bagian *Fitur*, *Memulai*, *Penggunaan dasar*, *Update realtime*, *Playback history* | apa aplikasi ini, cara menjalankan, cara memakai layer | ±20 menit |
| 1 | [cara-kerja-realtime.md](cara-kerja-realtime.md) | dari WebSocket sampai tergambar: resident set, geser/zoom tanpa unggah ulang, ikon, label, klik/popup/follow | ±20 menit |
| 2 | [cara-kerja-playback.md](cara-kerja-playback.md) | 5 bagian playback, jam, potongan waktu, interpolasi, satu frame | ±15 menit |
| 3 | [dasar-typed-array.md](dasar-typed-array.md) | byte, typed array, jebakan angka, presisi, `ArrayBuffer`, endianness, referensi objek | ±30 menit |
| 4 | [dasar-koordinat-dan-webgl.md](dasar-koordinat-dan-webgl.md) | lat/lng → piksel, origin, zoom; GPU, shader, uniform, instancing, texture | ±40 menit |
| 5 | [indeks-data.md](indeks-data.md) | cara aplikasi menemukan data setiap kendaraan, di realtime dan playback | ±30 menit |
| 6 | [history-api.md](history-api.md) | endpoint, format biner FLH1 byte demi byte, contoh kode backend | ±30 menit |
| 7 | [keputusan-desain.md](keputusan-desain.md) | 18 keputusan penting: alasan, konsekuensi, dan kapan ditinjau ulang | ±25 menit |
| 8 | [status-dan-rencana.md](status-dan-rencana.md) | yang sudah jadi, bug yang diketahui, yang ditunda, daftar sebelum produksi, urutan kerja berikutnya | ±10 menit |

Dokumen 7 dan 8 juga berguna dibaca **lebih awal sekilas**. Status dan rencana menunjukkan
bagian mana yang masih berubah, dan keputusan desain menjawab pertanyaan "kenapa tidak
memakai X saja?" yang biasanya muncul saat membaca dokumen 1–6.

Setelah itu, baca **kodenya** dengan urutan berikut:

| Urutan | File | Kaitannya dengan dokumen |
| --- | --- | --- |
| 1 | `src/webgl/projection.js` | proyeksi lat/lng (dokumen 4, bagian 3). Hanya ±15 baris. |
| 2 | `src/webgl/markerModel.js` | pemeriksaan data kendaraan (dokumen 1, bagian 3) |
| 3 | `src/webgl/SpatialGrid.js` | grid lokasi (dokumen 5, bagian 3.2) |
| 4 | `src/webgl/InstanceBuffer.js` | slot GPU, stride, dirty (dokumen 5 bagian 3.3–3.4, dokumen 4 bagian 6) |
| 5 | `src/webgl/shaders.js` | shader kendaraan, label, rute (dokumen 4, bagian 12–16) |
| 6 | `src/webgl/WebGLContext.js` | buffer, attribute, instancing, texture (dokumen 4, bagian 10–20) |
| 7 | `src/webgl/WebGLLayer.js` | alur realtime lengkap (dokumen 1). File terbesar, jadi dibaca terakhir di bagian realtime. |
| 8 | `src/playback/clock.js` | jam playback (dokumen 2, bagian 2) |
| 9 | `src/playback/interpolate.js` | status kendaraan dan `seekIndex` (dokumen 5, bagian 4.5) |
| 10 | `src/playback/historyStore.js` | potongan waktu, `offsets`, `prev`/`next`, `sample()` (dokumen 2 bagian 3–4, dokumen 5 bagian 4) |
| 11 | `src/playback/PlaybackEngine.js` | satu frame playback (dokumen 2, bagian 5) |
| 12 | `src/playback/historyFormat.js`, `src/playback/httpSource.js` | format FLH1 dan API (dokumen 6) |

---

## Jalur singkat sesuai peran

**Developer backend**, yang membuat API history:
1. [cara-kerja-playback.md](cara-kerja-playback.md) bagian 1, 3, dan 7: kenapa frontend meminta
   data per potongan waktu.
2. [dasar-typed-array.md](dasar-typed-array.md) bagian 1, 4, 5.2, 6, dan 8: angka bulat,
   pembulatan, koordinat ×10⁷, view byte, dan little-endian.
3. [indeks-data.md](indeks-data.md) bagian 4.1, 4.3, 4.4, dan 7: urutan kendaraan, `offsets`,
   `prev`/`next`, dan aturan yang harus dijaga.
4. [history-api.md](history-api.md) **seluruhnya**, termasuk daftar periksa di bagian 9.
5. [keputusan-desain.md](keputusan-desain.md) KD-08 sampai KD-11: alasan di balik format data.

**Developer frontend yang hanya memakai layer realtime** (tanpa playback):
1. README utama, bagian *Penggunaan dasar* sampai *Performa*.
2. [cara-kerja-realtime.md](cara-kerja-realtime.md) seluruhnya.
3. [dasar-koordinat-dan-webgl.md](dasar-koordinat-dan-webgl.md) bagian A (1–8). Bagian B cukup
   kalau ingin mengubah shader.
4. [indeks-data.md](indeks-data.md) bagian 1–3 dan 7.

**Developer yang akan mengubah shader atau rendering:**
1. [cara-kerja-realtime.md](cara-kerja-realtime.md), lalu
   [dasar-koordinat-dan-webgl.md](dasar-koordinat-dan-webgl.md) **seluruhnya**.
2. [dasar-typed-array.md](dasar-typed-array.md) bagian 5 (presisi Float32).
3. [indeks-data.md](indeks-data.md) bagian 3 dan 5 (slot, stride, segmen rute).

**Non-teknis** (product, manajer):
1. README utama, bagian *Fitur* dan *Batasan*.
2. [status-dan-rencana.md](status-dan-rencana.md) seluruhnya.
3. [cara-kerja-realtime.md](cara-kerja-realtime.md) bagian 1 dan 13.
4. [cara-kerja-playback.md](cara-kerja-playback.md) bagian 1, 4, dan ringkasan di akhir.
5. [keputusan-desain.md](keputusan-desain.md) KD-12 dan KD-13: perilaku kendaraan saat sinyal hilang
   dan di akhir data.

---

## Glosarium

Istilah-istilah ini dipakai dengan arti yang **sama** di semua dokumen.

### Data dan playback

| Istilah | Arti | Dijelaskan di |
| --- | --- | --- |
| **Titik GPS** | satu laporan posisi: waktu, lat, lng, heading, speed | cara-kerja-playback, bagian 4 |
| **Heading** | arah hadap dalam derajat. 0 = utara, searah jarum jam. | dasar-koordinat-dan-webgl, bagian 8 |
| **Rentang** | pasangan `from`–`to`. Yang termasuk: waktu ≥ `from` dan < `to`. | history-api, bagian 1 |
| **Potongan** (*chunk*) | satu rentang waktu pendek yang dimuat sekaligus, misalnya 5 menit | cara-kerja-playback, bagian 3 |
| **Nomor potongan** (`k`) | urutan potongan sejak awal playback | indeks-data, bagian 4.2 |
| **id kendaraan** | teks unik, misalnya `'VH-001'`. Tidak pernah berubah. | indeks-data, bagian 2 |
| **Nomor kendaraan** (`v`) | urutan kendaraan di daftar (`GET /vehicles`), mulai 0 | indeks-data, bagian 4.1 |
| **`offsets`** | daftar batas indeks titik milik setiap kendaraan di satu potongan | indeks-data, bagian 4.3 |
| **`prev`** | titik terakhir setiap kendaraan **sebelum** potongan dimulai | indeks-data bagian 4.4, history-api bagian 3.3 |
| **`next`** | titik pertama setiap kendaraan **pada atau sesudah** potongan berakhir | indeks-data bagian 4.4, history-api bagian 3.3 |
| **Interpolasi** | menghitung posisi di antara dua titik GPS | cara-kerja-playback, bagian 4 |
| **Kursor** | indeks hasil pencarian terakhir per kendaraan, supaya frame berikutnya tidak mencari dari nol | indeks-data, bagian 4.5 |
| **FLH1** | format biner respons history dari backend | history-api, bagian 5 |
| **KD-xx** | nomor keputusan desain, misalnya KD-12 = gapMs dimatikan | keputusan-desain |
| **BUG-xx** | nomor bug yang sudah diketahui | status-dan-rencana, bagian 2 |

### Angka dan memori

| Istilah | Arti | Dijelaskan di |
| --- | --- | --- |
| **Typed array** | array yang hanya berisi angka satu tipe, rapat di memori | dasar-typed-array, bagian 3 |
| **`ArrayBuffer` / view** | byte mentah / "kacamata" untuk membacanya sebagai angka | dasar-typed-array, bagian 6 |
| **Stride** | jumlah angka per item dalam array selang-seling | indeks-data, bagian 1.4 |
| **Little-endian** | urutan byte "kecil dulu" | dasar-typed-array, bagian 8 |

### Koordinat dan tampilan

| Istilah | Arti | Dijelaskan di |
| --- | --- | --- |
| **Proyeksi** (Web Mercator) | rumus mengubah lat/lng di bola bumi menjadi bidang datar | dasar-koordinat-dan-webgl, bagian 2 |
| **Koordinat dunia** (`wx`, `wy`) | hasil proyeksi, 0–1 untuk seluruh dunia | dasar-koordinat-dan-webgl, bagian 3 |
| **Container point** | posisi piksel di dalam kotak peta, (0, 0) = pojok kiri atas | dasar-koordinat-dan-webgl, bagian 5 |
| **Origin** | titik acuan; posisi untuk GPU disimpan sebagai selisih darinya | dasar-koordinat-dan-webgl, bagian 6 |
| **Resident set** | kendaraan di sekitar layar yang datanya ada di GPU | cara-kerja-realtime, bagian 5 |
| **Rebuild** | menyusun ulang resident set dan semua slot (misalnya saat zoom berubah ≥ 1 level) | cara-kerja-realtime, bagian 5 |
| **Slot GPU** | nomor posisi kendaraan di buffer GPU. **Bisa berubah**, jadi bukan identitas. | indeks-data, bagian 3.3 |
| **Dirty** | slot yang berubah dan perlu dikirim ulang ke GPU | indeks-data, bagian 3.4 |
| **Atlas label** | lembaran gambar berisi teks semua label, digambar sekali lalu dipakai ulang | cara-kerja-realtime, bagian 9 |

### GPU dan WebGL

| Istilah | Arti | Dijelaskan di |
| --- | --- | --- |
| **GPU** | kartu grafis: ribuan inti untuk pekerjaan sama yang diulang banyak kali | dasar-koordinat-dan-webgl, bagian 9 |
| **Buffer** | data (typed array) yang sudah diunggah ke memori GPU | dasar-koordinat-dan-webgl, bagian 11 |
| **Shader** (vertex / fragment) | program kecil di GPU: menghitung letak sudut / warna piksel | dasar-koordinat-dan-webgl, bagian 12 |
| **Attribute / uniform / varying** | masukan per kendaraan / masukan sama untuk semua / nilai yang diteruskan antar-shader | dasar-koordinat-dan-webgl, bagian 13 |
| **Clip space** | koordinat versi GPU, −1 sampai 1 | dasar-koordinat-dan-webgl, bagian 14 |
| **Quad** | persegi dari 2 segitiga; setiap kendaraan, label, dan segmen rute adalah quad | dasar-koordinat-dan-webgl, bagian 15 |
| **Instancing** | satu perintah menggambar quad yang sama N kali dengan data slot berbeda | dasar-koordinat-dan-webgl, bagian 16 |
| **Texture** | gambar di GPU (ikon, atlas label) | dasar-koordinat-dan-webgl, bagian 17 |
| **Tint** | warna kendaraan yang dikalikan dengan warna ikon | dasar-koordinat-dan-webgl, bagian 17 |
| **Draw call** | satu perintah "gambar" ke GPU; satu per ikon atau lembar atlas | dasar-koordinat-dan-webgl, bagian 18 |
| **Context lost** | browser mencabut akses GPU; semua data GPU hilang dan dibuat ulang otomatis | dasar-koordinat-dan-webgl, bagian 20 |

---

## Tips membaca

- **Coba contohnya.** Semua contoh kode dan angka di dokumen 3, 4, dan 5 sudah dijalankan
  dengan kode asli. Salin ke Console browser (F12) dan bandingkan hasilnya.
- **Lihat data aslinya.** Jalankan `npm run dev`, buka playback, lalu ikuti
  [indeks-data.md bagian 8](indeks-data.md#8-melihatnya-sendiri-di-browser). Untuk realtime,
  `__webglLayer.getStats()` di Console menampilkan jumlah kendaraan di GPU, draw call, dan
  byte yang diunggah.
- **Kalau bingung di tengah,** cari istilahnya di glosarium di atas, lalu buka bagian yang
  disebutkan.
- **Setiap dokumen** punya tautan *Sebelumnya / Berikutnya* di bagian bawah.

| Mulai membaca → |
| --- |
| [1. Cara kerja realtime](cara-kerja-realtime.md) |
