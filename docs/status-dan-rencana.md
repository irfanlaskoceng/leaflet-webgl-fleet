# Status dan rencana

> Urutan baca **8 dari 8**. Panduan lengkap ada di [docs/README.md](README.md).

Dokumen ini mencatat **posisi proyek saat ini**: apa yang sudah jadi, bug yang sudah diketahui,
apa yang ditunda, dan apa yang perlu dilakukan sebelum produksi. Perbarui dokumen ini setiap
kali ada perubahan status.

*Terakhir diperbarui: 28 Oktober 2026 (versi `package.json`: 0.8.0).*

Daftar isi:
1. [Sudah jadi](#1-sudah-jadi)
2. [Bug yang diketahui](#2-bug-yang-diketahui)
3. [Ditunda](#3-ditunda)
4. [Batasan yang disengaja](#4-batasan-yang-disengaja)
5. [Sebelum produksi](#5-sebelum-produksi)
6. [Urutan kerja berikutnya](#6-urutan-kerja-berikutnya)

---

## 1. Sudah jadi

| Bagian | Status | Catatan |
| --- | --- | --- |
| Layer realtime WebGL 2 | ✅ | diuji sampai 100 ribu kendaraan ([cara-kerja-realtime.md](cara-kerja-realtime.md)) |
| Ikon PNG/JPG/WebP/SVG, warna per kendaraan | ✅ | |
| Label (atlas, prioritas, tumpukan, arah) | ✅ | |
| Klik, hover, popup yang ikut bergerak, follow | ✅ | |
| Pemulihan setelah *context lost* | ✅ | |
| Simulator GPS jump (demo) | ✅ | |
| Playback history: jam, potongan waktu, interpolasi, status | ✅ | [cara-kerja-playback.md](cara-kerja-playback.md) |
| Rute kendaraan terpilih + penanda arah (chevron, segitiga, bulatan, PNG) | ✅ | |
| Sumber data sintetis (grid jalan, di Web Worker) | ✅ | |
| Sumber data HTTP + format FLH1 versi 2 (`prev` + `next`) + validasi | ✅ | belum diuji dengan backend asli |
| Mock API untuk `npm run dev` | ✅ | tidak ikut build produksi |
| Dokumentasi (`docs/`) | ✅ | 8 dokumen + panduan baca |
| Unit test | ✅ | 158 test di 12 file, semua lulus (`npm test`) |

---

## 2. Bug yang diketahui

Saat ini **tidak ada bug terbuka** yang diketahui. Bug yang sudah diperbaiki tetap dicatat di
bawah sebagai riwayat.

### BUG-01 Kendaraan diam lalu melompat saat sinyal hilang lama ✅ diperbaiki

**Status:** **diperbaiki dengan FLH1 versi 2** (28 Oktober 2026). Setiap potongan sekarang
membawa `next`. Sudah diuji dengan unit test (gerakan lurus dan merata selama sinyal hilang,
dengan hanya potongan yang sedang diputar yang dimuat) dan di browser. Contohnya kendaraan
dengan sinyal hilang 166 detik melewati batas potongan bergerak 0 → 152 → 304 → 456 m tanpa
diam, dengan potongan sesudahnya belum dimuat.

Catatan di bawah ini menjelaskan bugnya di versi 1.

**Gejala:** kendaraan yang sinyalnya hilang beberapa potongan waktu:
1. **diam** di titik terakhirnya, tetapi statusnya "bergerak" dan kecepatan yang tampil masih
   kecepatan terakhir;
2. lalu **melompat** ke tengah garis lurus menuju titik berikutnya, begitu potongan yang berisi
   titik itu selesai dimuat.

Contoh, dengan potongan 5 menit dan sinyal hilang 12 menit:

```
potongan:   [ k: titik terakhir ] [ k+1: kosong ] [ k+2: kosong ] [ k+3: titik berikutnya ]
menit 0–10: potongan k+3 belum dimuat   → kendaraan DIAM di titik terakhir
menit ±10:  potongan k+3 selesai dimuat → kendaraan MELOMPAT ke ±2/3 garis
```

**Gejala kedua:** pencarian titik berikutnya dibatasi 16 potongan ke depan. Pada **speed tinggi
dengan potongan pendek** (armada besar memakai potongan 1 menit, dan speed tinggi memuat jauh ke
depan), 16 potongan kosong bisa sudah dimuat semua. Akibatnya kendaraan tampil **redup "tidak ada
sinyal"**, padahal status itu sudah dimatikan (lihat
[keputusan-desain.md KD-12](keputusan-desain.md#kd-12-tidak-ada-status-tidak-ada-sinyal-gapms-dimatikan)).

**Penyebab:** gudang data hanya memuat potongan di sekitar waktu sekarang. Titik **sesudah**
sinyal hilang ada di potongan yang belum dimuat, sehingga kendaraan tidak tahu tujuannya.

**Perbaikan (FLH1 versi 2):** setiap potongan juga membawa **titik pertama sesudah
potongan** (`next`) untuk setiap kendaraan, sebagai pasangan dari `prev`. Dengan begitu
kendaraan selalu tahu tujuannya tanpa memuat potongan lain, gerakannya mulus tanpa lompatan, dan
batas 16 potongan tidak dipakai lagi.

- Frontend: `historyFormat.js` (versi 2), `historyStore.js` (memakai `next`, pencarian 16
  potongan dihapus), sumber sintetis, worker, mock API, dan test.
- Backend: satu query tambahan per potongan, kebalikan dari query `prev`
  ([history-api.md bagian 6.2](history-api.md#62-contoh-query-database-postgresql)).
- Diperbaiki **sebelum** tim backend mulai membuat encoder, jadi tidak ada masa peralihan
  versi 1 ke versi 2.

---

## 3. Ditunda

| Item | Kenapa ditunda | Catatan |
| --- | --- | --- |
| **Clustering** kendaraan di zoom jauh | belum dibutuhkan | rancangan: grid layar dihitung ulang berkala ([KD-06](keputusan-desain.md#kd-06-clustering-ditunda)) |
| **Cadangan tanpa WebGL 2** | belum ada data perangkat target | saat ini layer mengirim event `error`; aplikasi perlu menampilkan pesan sendiri |
| **Integrasi backend history asli** | backend belum ada | kontrak sudah siap di [history-api.md](history-api.md) |
| **Integrasi WebSocket realtime asli** | backend belum ada | demo memakai simulator di `App.vue` |
| **Header `X-Vehicle-List`** (opsional) | menunggu keputusan | mendeteksi urutan kendaraan yang tertukar antara `/vehicles` dan `/history` ([KD-08](keputusan-desain.md#kd-08-data-per-kolom-typed-array--offsets-tanpa-id)) |
| **Frontend menerima JSON selain FLH1** (opsional) | menunggu keputusan | memudahkan tim backend di tahap awal ([KD-10](keputusan-desain.md#kd-10-format-biner-flh1-bukan-json)) |
| **Resep (`resep.md`) dan troubleshooting (`masalah-umum.md`)** | lebih baik ditulis saat integrasi asli | supaya langkahnya sesuai sistem yang sebenarnya |

---

## 4. Batasan yang disengaja

Ini bukan bug, tetapi akibat dari keputusan desain:

- **Garis lurus saat sinyal hilang** adalah tebakan, bukan jalur sebenarnya ([KD-12](keputusan-desain.md#kd-12-tidak-ada-status-tidak-ada-sinyal-gapms-dimatikan)).
- **Tumpukan label dicek berkala** (300 ms), bukan setiap frame ([KD-04](keputusan-desain.md#kd-04-label-lewat-atlas-tumpukan-dicek-berkala)).
- **Klik diuji terhadap kotak ikon**, bukan bentuk pikselnya ([KD-05](keputusan-desain.md#kd-05-klik-dihitung-di-cpu)).
- **Kendaraan tidak diulang di salinan dunia** (saat peta digeser melewati garis 180°).
- **Label miring** sedikit kurang tajam daripada label horizontal.
- **Kendaraan demo menembus gedung**, karena grid jalan sintetis tidak mengikuti jalan OSM ([KD-17](keputusan-desain.md#kd-17-simulator-memakai-grid-jalan-bukan-jalan-osm)).

---

## 5. Sebelum produksi

- [x] **Perbaiki BUG-01** (sebelum backend membuat encoder): selesai, FLH1 versi 2.
- [ ] **Kunci versi Leaflet.** README menyebut `~1.9.4` karena animasi zoom memakai API internal
      Leaflet, tetapi `package.json` masih `^1.9.4` (boleh naik ke 1.10 dan seterusnya). Ubah
      menjadi `~1.9.4`.
- [ ] **Tangani browser tanpa WebGL 2**: tampilkan pesan, atau sediakan cadangan.
- [ ] **Uji di browser dan perangkat target:** Safari/iOS, Firefox, Android, dan laptop dengan
      GPU terintegrasi.
- [ ] **Ganti server tile.** Tile OpenStreetMap tidak boleh dipakai untuk trafik berat atau
      komersial. Gunakan penyedia sendiri atau berbayar, dan pertahankan atribusi.
- [ ] **Batasi jumlah ikon berbeda.** Setiap ikon = satu draw call. Hindari URL ikon unik per
      kendaraan.
- [ ] **Validasi data GPS di backend:** urutan pesan, duplikat, dan GPS jump.
- [ ] **Backend history** lulus daftar periksa di [history-api.md bagian 9](history-api.md#9-daftar-periksa-untuk-backend).
- [ ] **Ukur ulang performa** di perangkat target dengan tombol Benchmark (mode dev).

---

## 6. Urutan kerja berikutnya

Rekomendasi urutan, dari yang paling mendesak:

| No | Pekerjaan | Alasan urutannya |
| --- | --- | --- |
| ~~1~~ | ~~Perbaiki **BUG-01** (FLH1 versi 2)~~ | ✅ selesai |
| 2 | Putuskan `X-Vehicle-List` dan dukungan JSON | juga memengaruhi kontrak API |
| 3 | Serahkan [history-api.md](history-api.md) ke tim backend | kontraknya final setelah nomor 2 |
| 4 | Kunci versi Leaflet, tangani browser tanpa WebGL 2 | kecil, bisa sambil menunggu backend |
| 5 | Integrasi WebSocket dan backend history asli | setelah backend siap |
| 6 | Tulis `resep.md` dan `masalah-umum.md` | dari pengalaman integrasi nomor 5 |
| 7 | Uji perangkat target dan ukur performa | dengan data asli |
| 8 | Clustering, kalau dibutuhkan | setelah melihat pemakaian nyata |

---

| ← Sebelumnya | Kembali → |
| --- | --- |
| [7. Keputusan desain](keputusan-desain.md) | [Panduan membaca](README.md) |
