# Keputusan desain

> Urutan baca **7 dari 8**. Panduan lengkap ada di [docs/README.md](README.md).

Dokumen ini mencatat **keputusan penting** yang sudah diambil, beserta **alasan** dan
**konsekuensinya**. Tujuannya:
- developer baru tidak mengusulkan ulang hal yang sudah dipertimbangkan;
- kalau keputusan ingin diubah, akibatnya sudah jelas dari awal;
- setiap keputusan punya kondisi kapan sebaiknya ditinjau ulang.

Setiap keputusan ditulis dengan format yang sama:

> **Keputusan** · **Alasan** · **Konsekuensi** (termasuk kekurangannya) · **Tinjau ulang kalau**

Daftar isi:

**Realtime**
- [KD-01 WebGL 2 native, bukan marker HTML atau library](#kd-01-webgl-2-native-bukan-marker-html-atau-library)
- [KD-02 Resident set dan posisi relatif terhadap origin](#kd-02-resident-set-dan-posisi-relatif-terhadap-origin)
- [KD-03 Data dinamis dan statis dipisah, perubahan < 0,25 px dilewati](#kd-03-data-dinamis-dan-statis-dipisah-perubahan--025-px-dilewati)
- [KD-04 Label lewat atlas, tumpukan dicek berkala](#kd-04-label-lewat-atlas-tumpukan-dicek-berkala)
- [KD-05 Klik dihitung di CPU](#kd-05-klik-dihitung-di-cpu)
- [KD-06 Clustering ditunda](#kd-06-clustering-ditunda)

**Playback**
- [KD-07 Satu jam utama untuk semua kendaraan](#kd-07-satu-jam-utama-untuk-semua-kendaraan)
- [KD-08 Data per kolom (typed array) + offsets, tanpa id](#kd-08-data-per-kolom-typed-array--offsets-tanpa-id)
- [KD-09 Potongan waktu 1–15 menit dan batas memori 256 MB](#kd-09-potongan-waktu-115-menit-dan-batas-memori-256-mb)
- [KD-10 Format biner FLH1, bukan JSON](#kd-10-format-biner-flh1-bukan-json)
- [KD-11 Setiap potongan membawa titik sebelum dan sesudahnya (prev, next)](#kd-11-setiap-potongan-membawa-titik-sebelum-dan-sesudahnya-prev-next)
- [KD-12 Tidak ada status "tidak ada sinyal" (gapMs dimatikan)](#kd-12-tidak-ada-status-tidak-ada-sinyal-gapms-dimatikan)
- [KD-13 Kendaraan setelah titik terakhir tampil normal](#kd-13-kendaraan-setelah-titik-terakhir-tampil-normal)
- [KD-14 Rute hanya kendaraan terpilih, dari titik asli](#kd-14-rute-hanya-kendaraan-terpilih-dari-titik-asli)
- [KD-15 Penanda arah berjarak rata di layar](#kd-15-penanda-arah-berjarak-rata-di-layar)

**Data demo dan pengembangan**
- [KD-16 Data sintetis dibuat di Web Worker](#kd-16-data-sintetis-dibuat-di-web-worker)
- [KD-17 Simulator memakai grid jalan, bukan jalan OSM](#kd-17-simulator-memakai-grid-jalan-bukan-jalan-osm)
- [KD-18 Mock API hanya untuk mode dev](#kd-18-mock-api-hanya-untuk-mode-dev)

---

## Realtime

### KD-01 WebGL 2 native, bukan marker HTML atau library

**Keputusan:** kendaraan digambar langsung dengan WebGL 2 (`WebGLContext.js`, `shaders.js`),
tanpa `L.marker`, tanpa PixiJS, dan tanpa `leaflet-webgl-markers`.

**Alasan:**
- Marker HTML berarti satu elemen per kendaraan. Di ribuan kendaraan, geser peta dan update
  posisi sudah terasa berat.
- Dengan kode sendiri, susunan data di GPU bisa diatur persis untuk kebutuhan armada:
  slot tetap, unggah sebagian, posisi relatif origin, label atlas, dan rute dengan pemisah
  waktu di GPU. Library umum menambah lapisan objek per sprite yang tidak dibutuhkan di sini.
- Tidak ada dependensi rendering tambahan. Dependensi aplikasi hanya Leaflet dan Vue.

**Konsekuensi:**
- Tim harus memahami WebGL untuk mengubah tampilan
  (lihat [dasar-koordinat-dan-webgl.md](dasar-koordinat-dan-webgl.md)).
- **WebGL 2 wajib.** Belum ada cadangan untuk browser tanpa WebGL 2.
- Fitur yang biasanya "gratis" dari Leaflet harus dibuat sendiri, misalnya klik, popup, dan
  follow.

**Tinjau ulang kalau:** banyak pengguna memakai perangkat tanpa WebGL 2, atau dibutuhkan efek
grafis rumit yang lebih mudah dibuat dengan library.

### KD-02 Resident set dan posisi relatif terhadap origin

**Keputusan:** hanya kendaraan di area layar ditambah margin 50% yang dikirim ke GPU. Posisinya
disimpan sebagai piksel relatif terhadap titik tengah peta saat itu.

**Alasan:**
- Mengirim 100 ribu kendaraan yang tidak terlihat itu sia-sia.
- Dengan posisi relatif, geser peta dan zoom di bawah 1 level hanya mengubah 1–2 angka
  (uniform), tanpa mengunggah ulang data. Hasilnya geser peta ±0,2 ms per frame.
- Angka relatif yang kecil tetap teliti di Float32 GPU
  (lihat [dasar-typed-array.md bagian 5.3](dasar-typed-array.md#53-gpu-float32-tapi-relatif-terhadap-titik-tengah)).

**Konsekuensi:**
- Ada **rebuild** sesekali (±10–40 ms untuk 100 ribu kendaraan): saat peta digeser jauh atau
  zoom berubah ≥ 1 level.
- Slot GPU bisa berubah setiap rebuild, jadi slot tidak boleh dipakai sebagai identitas.

**Tinjau ulang kalau:** rebuild terasa tersendat di perangkat target. Pilihannya: memperbesar
`residentPadding`, atau memindahkan rebuild ke worker.

### KD-03 Data dinamis dan statis dipisah, perubahan < 0,25 px dilewati

**Keputusan:** posisi dan heading (dinamis, 12 byte) disimpan terpisah dari ukuran, warna, dan
anchor (statis, 32 byte). Perubahan yang menggeser kendaraan kurang dari 0,25 piksel
(`updateEpsilonPx`) tidak diunggah.

**Alasan:** sebagian besar update hanya mengubah posisi. Kendaraan yang sedang diam atau
bergeser karena noise GPS tidak perlu dikirim ulang.

**Konsekuensi:** posisi di layar boleh meleset paling banyak 0,25 piksel, dan itu tidak
terlihat. Perubahan kecil tetap dikumpulkan sampai melewati batas.

**Tinjau ulang kalau:** dibutuhkan posisi yang persis untuk keperluan non-visual. Set
`updateEpsilonPx: 0` untuk mengunggah setiap perubahan.

### KD-04 Label lewat atlas, tumpukan dicek berkala

**Keputusan:** teks label digambar sekali ke atlas (lembar gambar 2048 px, maksimal 4 lembar).
Pengecekan label yang bertumpukan diulang paling sering setiap 300 ms (`labelRefreshMs`),
bukan setiap frame.

**Alasan:** menggambar teks dan mengecek tumpukan itu mahal. Dengan atlas, setiap label
hanyalah satu quad di GPU.

**Konsekuensi:**
- Saat kendaraan bergerak, label bisa sebentar bertumpukan (paling lama 300 ms) sebelum
  dirapikan.
- Label yang miring sedikit kurang tajam daripada label horizontal.
- Label hanya tampil mulai zoom 15 (bisa diatur), karena di zoom jauh terlalu padat.

**Tinjau ulang kalau:** butuh label di zoom jauh. Clustering (KD-06) lebih cocok untuk itu.

### KD-05 Klik dihitung di CPU

**Keputusan:** kendaraan yang diklik dicari di JavaScript (grid lokasi + uji bentuk ikon),
bukan dengan membaca piksel dari GPU.

**Alasan:** membaca balik dari GPU lambat dan membuat GPU menunggu. Grid lokasi sudah ada,
jadi pencarian kandidat sangat cepat.

**Konsekuensi:** klik diuji terhadap **kotak** ikon yang diputar, bukan bentuk piksel ikon.
Klik di sudut transparan ikon tetap dianggap mengenai kendaraan.

**Tinjau ulang kalau:** ikon berbentuk sangat tidak kotak dan klik yang salah sasaran menjadi
masalah.

### KD-06 Clustering ditunda

**Keputusan:** belum ada pengelompokan (cluster) kendaraan di zoom jauh.

**Alasan:** belum dibutuhkan untuk tahap ini. Rancangannya sudah didiskusikan: grid layar yang
dihitung ulang berkala, karena library clustering umum (Supercluster) dibuat untuk titik diam,
bukan kendaraan yang bergerak terus.

**Konsekuensi:** di zoom jauh, ribuan ikon bisa bertumpukan menjadi satu gumpalan.

**Tinjau ulang kalau:** pengguna perlu melihat kepadatan armada di zoom kota atau provinsi.

---

## Playback

### KD-07 Satu jam utama untuk semua kendaraan

**Keputusan:** satu `PlaybackClock` untuk semua kendaraan. Waktu maju sebesar waktu nyata ×
kecepatan.

**Alasan:** semua kendaraan selalu sinkron, dan tempo playback sama di FPS berapa pun.

**Konsekuensi:** tidak bisa memutar kendaraan berbeda pada waktu berbeda di layar yang sama.

**Tinjau ulang kalau:** dibutuhkan perbandingan dua hari berdampingan.

### KD-08 Data per kolom (typed array) + offsets, tanpa id

**Keputusan:** titik GPS disimpan per kolom (`ts`, `lat`, `lng`, `heading`, `speed`) di typed
array. Kepemilikan titik ditandai oleh `offsets` dan nomor urut kendaraan, bukan id per titik.

**Alasan:**
- ±20 byte per titik, dibandingkan ±70–100 byte untuk objek JavaScript.
- Tidak membebani *garbage collector*, sehingga animasi tidak patah-patah.
- Bisa dipindahkan ke worker atau dibaca langsung dari respons server tanpa disalin.
- Menyimpan id di setiap titik akan menambah ±4 MB per potongan, hanya untuk mengulang teks
  yang sama.

**Konsekuensi:**
- Kode internal memakai indeks (`lat[i] / 1e7`), sehingga kurang enak dibaca.
- **Urutan kendaraan di data history wajib sama dengan daftar kendaraan.** Kalau tertukar,
  rute kendaraan tertukar diam-diam, tanpa error. Jumlah yang berbeda sudah terdeteksi,
  tetapi urutan yang berbeda belum (lihat
  [status-dan-rencana.md](status-dan-rencana.md)).

**Tinjau ulang kalau:** tidak ada. Ini fondasi playback.

### KD-09 Potongan waktu 1–15 menit dan batas memori 256 MB

**Keputusan:** panjang potongan dipilih otomatis dengan target ±500 ribu titik (1–15 menit,
bergantung jumlah kendaraan). Memori dibatasi 256 MB; potongan yang paling lama tidak dipakai
dibuang.

**Alasan:**
- Data 6 jam untuk ribuan kendaraan bisa berukuran beberapa GB, sehingga tidak mungkin dimuat
  sekaligus.
- ±500 ribu titik (±10 MB) cukup cepat diunduh dan diproses per potongan.

**Konsekuensi:** menggeser slider ke waktu yang belum dimuat membuat kendaraan menunggu
sebentar (status "memuat"). Kembali ke waktu yang sudah dibuang juga memuat ulang.

**Tinjau ulang kalau:** perangkat target bermemori kecil (turunkan `budgetBytes`), atau
jaringan lambat (perkecil target per potongan).

### KD-10 Format biner FLH1, bukan JSON

**Keputusan:** respons history dari backend memakai format biner buatan sendiri, FLH1
([history-api.md](history-api.md)).

**Alasan:**
- ±20 byte per titik, dibandingkan ±75 byte di JSON.
- Byte respons langsung menjadi typed array tanpa parse dan tanpa salin.
- Parse JSON untuk ratusan ribu titik bisa memakan ratusan milidetik di thread utama, sehingga
  animasi berhenti setiap potongan baru masuk.

**Konsekuensi:**
- Tim backend harus menulis encoder. Untuk Node.js tinggal menyalin `historyFormat.js`; untuk
  bahasa lain sekitar 50–100 baris kode, dan dokumen API memberi contoh 184 byte untuk
  mengeceknya.
- Tidak bisa dibaca langsung seperti JSON saat debugging.

**Alternatif yang dipertimbangkan:** JSON (cukup untuk armada kecil, ±100 kendaraan) dan
Apache Arrow (standar, tetapi library-nya ±200 KB dan lebih rumit untuk 5 kolom angka).

**Tinjau ulang kalau:** tim backend lebih mudah memakai JSON di tahap awal. Frontend bisa
dibuat menerima keduanya (dipilih dari `Content-Type`). Usulan ini belum dikerjakan.

### KD-11 Setiap potongan membawa titik sebelum dan sesudahnya (prev, next)

**Keputusan:** setiap potongan menyertakan, untuk setiap kendaraan, titik terakhir **sebelum**
potongan dimulai (`prev`) dan titik pertama **pada atau sesudah** potongan berakhir (`next`).
Ini format FLH1 versi 2.

**Alasan:**
- Tanpa `prev`, kendaraan yang sinyalnya hilang sebelum potongan dimulai akan hilang dari peta
  sampai titik berikutnya muncul.
- Tanpa `next`, kendaraan yang sinyalnya hilang melewati potongan yang belum dimuat akan
  **diam lalu melompat** (BUG-01 di versi 1). Pada speed tinggi dengan potongan pendek, ia
  bahkan bisa tampil redup "tidak ada sinyal".
- Dengan keduanya, setiap potongan bisa dipakai **sendiri**, tanpa menunggu potongan lain.

**Konsekuensi:**
- Backend menjalankan dua query tambahan per potongan (titik terakhir sebelum `from` dan titik
  pertama sesudah `to`), keduanya memakai index `(vehicle_id, ts)`.
- Ukuran respons bertambah 44 byte per kendaraan, kecil dibanding isi potongan.
- Kalau sumber data tidak menyertakan `prev`/`next`, potongan ditolak (dicatat sebagai gagal),
  bukan diam-diam membuat kendaraan diam.

**Alternatif yang dipertimbangkan:** memuat potongan lebih jauh ke depan setiap kali ada
kendaraan yang menunggu titik berikutnya. Cara ini tidak mengubah API, tetapi menambah unduhan
dan memori, dan kendaraan tetap sempat diam selama potongannya diunduh.

### KD-12 Tidak ada status "tidak ada sinyal" (gapMs dimatikan)

**Keputusan:** `gapMs` bawaannya `Infinity`. Saat sinyal hilang, kendaraan digerakkan lurus dari
titik terakhir ke titik berikutnya, dan rute disambung lurus.

**Alasan:** ambang "tidak ada sinyal" harus disesuaikan dengan interval kirim setiap perangkat,
yang berbeda-beda, sehingga terlalu rumit untuk diatur. Kendaraan yang redup atau rute yang
terputus juga membingungkan pengguna.

**Konsekuensi:**
- **Garis lurus saat sinyal hilang adalah tebakan.** Kalau sinyal hilang lama, kendaraan
  terlihat melaju lurus menembus gedung. Titik GPS-nya sendiri tetap asli.
- Opsi `gapMs` masih ada di kode (`PlaybackEngine`, `HistoryStore`, `buildVehicleRoute`),
  tetapi mati secara default.

**Tinjau ulang kalau:** pengguna salah menafsirkan garis lurus panjang sebagai jalur sebenarnya.
Pilihannya: mengaktifkan `gapMs`, atau menggambar bagian itu dengan garis putus-putus tanpa
mengubah status kendaraan.

### KD-13 Kendaraan setelah titik terakhir tampil normal

**Keputusan:** setelah titik GPS terakhirnya, kendaraan diam di titik itu dengan tampilan normal
(status `ended`), tidak diredupkan.

**Alasan:** kendaraan yang diparkir atau mesinnya mati di akhir hari adalah hal biasa, bukan
kondisi yang perlu ditandai.

**Konsekuensi:** tidak terlihat bedanya dengan kendaraan yang berhenti sementara, kecuali dari
status di popup atau Detail.

### KD-14 Rute hanya kendaraan terpilih, dari titik asli

**Keputusan:** rute hanya digambar untuk kendaraan yang diklik, memakai **semua** titik GPS-nya
tanpa penyederhanaan. Pemisah "sudah/belum dilewati" dihitung di GPU dari waktu sekarang.

**Alasan:**
- Rute semua kendaraan sekaligus terlalu padat untuk dibaca.
- Rute harus sesuai data asli. Penyederhanaan bisa memotong tikungan.
- Dengan pemisah di GPU, setiap frame hanya mengirim satu angka waktu.

**Konsekuensi:** 6 jam data 1 detik ≈ 21.600 titik ≈ ±0,7 MB di GPU per kendaraan. Ini kecil
untuk satu kendaraan. Kode untuk rute banyak kendaraan (dengan penyederhanaan) masih ada
(`buildRoutes`), tetapi tidak dipakai di panel.

### KD-15 Penanda arah berjarak rata di layar

**Keputusan:** penanda arah di rute (chevron, segitiga, bulatan, atau PNG) diletakkan dengan
jarak minimum di layar (12 px, untuk PNG ukuran ikon + 4 px), dihitung dari jarak kumulatif
sepanjang rute.

**Alasan:** di zoom jauh, ribuan titik GPS saling bertumpuk. Penanda di setiap titik hanya akan
menjadi garis tebal.

**Konsekuensi:** **jumlah penanda berubah saat zoom.** Makin jauh zoom, makin sedikit penanda.
Ini disengaja, dan dijelaskan di README bagian "Kenapa jumlah penanda berubah saat zoom".

---

## Data demo dan pengembangan

### KD-16 Data sintetis dibuat di Web Worker

**Keputusan:** potongan data sintetis dibuat di Web Worker. Respons HTTP (FLH1) di-decode di
thread utama.

**Alasan:** membuat ±500 ribu titik sintetis butuh ±150–180 ms, dan di thread utama itu
membuat frame tersendat. Decode FLH1 hanya memasang view ke byte respons, jadi cukup cepat
untuk thread utama.

**Konsekuensi:** ada dua jalur kode untuk sumber sintetis (worker dan thread utama), yang bisa
dipilih di panel untuk perbandingan.

### KD-17 Simulator memakai grid jalan, bukan jalan OSM

**Keputusan:** kendaraan sintetis berjalan di grid jalan buatan (blok 120 m, belok 90° dengan
radius ±9 m), bukan di jalan OpenStreetMap yang sebenarnya.

**Alasan:** yang dibutuhkan adalah heading yang berubah seperti data nyata (belokan,
persimpangan, putar balik), tanpa mengunduh dan memproses data jalan.

**Konsekuensi:** di peta, kendaraan demo terlihat berjalan menembus gedung dan sungai. Ini hanya
untuk demo, data asli tidak terpengaruh.

### KD-18 Mock API hanya untuk mode dev

**Keputusan:** server API tiruan (`dev/mockHistoryApi.js`) adalah plugin Vite dengan
`apply: 'serve'`.

**Alasan:** frontend dan tim backend bisa mencoba kontrak API sebelum backend asli ada, tanpa
risiko kode mock ikut ke produksi.

**Konsekuensi:** pilihan sumber "HTTP" di panel hanya muncul saat `npm run dev`. Sudah dicek:
kode mock tidak ada di hasil `npm run build`.

---

| ← Sebelumnya | Berikutnya → |
| --- | --- |
| [6. Kontrak API history](history-api.md) | [8. Status dan rencana](status-dan-rencana.md) |
