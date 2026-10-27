# Kontrak API history playback

Dokumen ini untuk tim backend: endpoint dan format data yang dibutuhkan frontend
(`src/playback/httpSource.js`) agar playback dan rute memakai data GPS asli. Contoh
servernya ada di `dev/mockHistoryApi.js` (hanya untuk `npm run dev`).

Semua endpoint di bawah `baseUrl` (misalnya `/api` atau `https://api.example.com/v1`).
Autentikasi lewat **header** (misalnya `Authorization: Bearer …`), bukan query string.
Parameter filter armada (misalnya `fleet`) bebas ditentukan backend dan dikirim apa adanya
oleh frontend lewat opsi `query` di semua request.

## 1. `GET /vehicles`

Daftar kendaraan yang boleh dilihat user, dalam **urutan tetap**. Urutan ini menentukan
urutan kendaraan di setiap respons history.

```json
[
  { "id": "B-1234-XY", "name": "Truck 12", "type": "truck" },
  { "id": "B-5678-ZZ", "name": null, "type": "car" }
]
```

| Field | Tipe | Keterangan |
| --- | --- | --- |
| `id` | string, wajib | unik |
| `name` | string \| null | label di peta (opsional) |
| `type` | `car` \| `truck` \| `bus` | menentukan ikon (opsional) |

## 2. `GET /history?from={ms}&to={ms}`

Titik GPS **semua kendaraan** dari `GET /vehicles` dalam rentang `[from, to)`.
`from`/`to` adalah waktu Unix dalam milidetik (UTC). Frontend meminta potongan waktu
pendek (1–15 menit, tergantung jumlah kendaraan) sesuai posisi playback.

Respons: `Content-Type: application/octet-stream`, format **FLH1** (bagian 4).

Wajib:
- Kendaraan dalam urutan yang sama dengan `GET /vehicles`, jumlahnya sama (kendaraan tanpa
  data tetap ada, dengan 0 titik).
- Titik per kendaraan **urut waktu naik**, tanpa duplikat.
- Untuk setiap kendaraan, sertakan **titik terakhir sebelum `from`** (`prev`). Ini membuat
  kendaraan yang sinyalnya hilang lama tetap tampil di posisi terakhirnya. Kalau tidak ada,
  isi `prevTs` dengan `NaN`.

## 3. `GET /vehicles/{id}/track?from={ms}&to={ms}`

Semua titik GPS **satu kendaraan** dalam rentang (untuk menggambar rutenya). Format sama
(FLH1) dengan `vehicleCount = 1`. Rentang bisa panjang (sampai seluruh rentang playback,
misalnya 6 jam ≈ 20 ribu titik untuk data 1 detik).

## 4. Format biner FLH1

Little-endian. Setiap array dimulai di offset yang sejajar dengan ukuran elemennya,
sehingga frontend membacanya langsung sebagai typed array tanpa menyalin.
`n` = jumlah kendaraan, `N` = jumlah titik.

**Header (32 byte)**

| Offset | Tipe | Isi |
| --- | --- | --- |
| 0 | 4 byte ASCII | `FLH1` |
| 4 | u16 | versi = `1` |
| 6 | u16 | flags = `0` |
| 8 | u32 | `n` (jumlah kendaraan) |
| 12 | u32 | `N` (jumlah titik) |
| 16 | f64 | `from` (ms) |
| 24 | f64 | `to` (ms) |

**Body (berurutan, tanpa celah kecuali padding perataan)**

| Array | Tipe | Panjang | Isi |
| --- | --- | --- | --- |
| `ts` | f64 | N | waktu titik (ms, UTC) |
| `prevTs` | f64 | n | waktu titik terakhir sebelum `from` (`NaN` = tidak ada) |
| `offsets` | u32 | n + 1 | titik kendaraan `v` ada di indeks `offsets[v]` … `offsets[v+1]-1`; `offsets[0]=0`, `offsets[n]=N` |
| `lat`, `lng` | i32 | N, N | derajat × 10⁷ |
| `prevLat`, `prevLng` | i32 | n, n | derajat × 10⁷ |
| `heading`, `speed` | u16 | N, N | derajat × 100 (0–35999), km/jam × 100 |
| `prevHeading`, `prevSpeed` | u16 | n, n | sama |

Nilai **`0xFFFF`** di `heading`/`speed` = tidak dikirim perangkat. Frontend menghitungnya
dari gerakan antar-titik (`fillUnknown` di `historyFormat.js`).

Encoder referensi: `encodeHistory()` di `src/playback/historyFormat.js` (JavaScript,
bisa dipakai langsung di backend Node.js atau dijadikan acuan untuk bahasa lain).
Kompresi gzip/brotli di level HTTP sangat disarankan.

## 5. Validasi di frontend

Respons ditolak dengan pesan error yang jelas (bukan crash) bila: magic/versi salah,
ukuran tidak sesuai header, `offsets` tidak konsisten, waktu tidak urut atau bukan angka,
`prev` tidak sebelum `from`, koordinat di luar ±90/±180, heading di luar 0–359,99, atau jumlah
kendaraan berbeda dari `GET /vehicles`. Chunk yang gagal dicoba ulang otomatis.

## 6. Kualitas data yang diharapkan backend

- Simpan waktu dalam UTC; tampilan WIB diurus frontend.
- Urutkan per kendaraan, buang duplikat, dan saring **GPS jump** (lompatan yang tidak masuk akal)
  sebelum dikirim.
- Satuan kecepatan km/jam (konversi dari m/s atau knot di backend).
- Beri tahu tim frontend interval kirim perangkat: `gapMs` (batas "tidak ada sinyal", default
  30 detik) harus 3–5× interval itu, kalau tidak hampir semua kendaraan tampil "tidak ada sinyal".
