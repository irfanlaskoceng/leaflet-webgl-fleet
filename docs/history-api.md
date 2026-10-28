# Kontrak API history playback

> Urutan baca **6 dari 6**. Panduan lengkap ada di [docs/README.md](README.md). Developer backend
> cukup membaca jalur singkat untuk backend di panduan itu.

Dokumen ini untuk **tim backend**. Isinya: endpoint apa saja yang harus dibuat, data apa
yang dikirim, dan bentuk datanya, supaya fitur playback (memutar ulang perjalanan
kendaraan) dan rute kendaraan di frontend memakai data GPS asli.

Kode frontend yang memakai API ini: `src/playback/httpSource.js`.
Contoh server yang sudah jalan (data palsu): `dev/mockHistoryApi.js`. Contoh ini hanya aktif saat
`npm run dev`, cara mencobanya ada di [bagian 8](#8-mencoba-dengan-server-contoh-mock).

---

## 1. Gambaran besar

Frontend butuh **tiga endpoint**:

| No | Endpoint | Untuk apa | Format respons |
| --- | --- | --- | --- |
| 1 | `GET /vehicles` | daftar kendaraan yang boleh dilihat user | JSON |
| 2 | `GET /history?from=…&to=…` | titik GPS **semua** kendaraan dalam rentang waktu pendek (untuk menggerakkan kendaraan di peta) | biner FLH1 |
| 3 | `GET /vehicles/{id}/track?from=…&to=…` | titik GPS **satu** kendaraan dalam rentang panjang (untuk menggambar rutenya) | biner FLH1 |

Alur saat user membuka playback:

```
1. Frontend  → GET /vehicles                       ← [kendaraan A, kendaraan B, …]
2. User menekan Play di jam 08:00
   Frontend  → GET /history?from=08:00&to=08:05     ← titik GPS semua kendaraan 08:00–08:05
   Frontend  → GET /history?from=08:05&to=08:10     ← (diminta duluan supaya tidak tersendat)
   … terus berlanjut mengikuti posisi playback …
3. User mengklik kendaraan B
   Frontend  → GET /vehicles/B/track?from=06:00&to=12:00   ← seluruh titik B, untuk rute
```

### Istilah

| Istilah | Arti |
| --- | --- |
| **Titik GPS** | satu laporan posisi dari perangkat: waktu, lat, lng, heading (arah), speed (kecepatan) |
| **Rentang** | pasangan `from`–`to`. Titik yang diminta adalah yang waktunya **≥ `from` dan < `to`**. Titik tepat di `to` tidak ikut; titik itu masuk rentang berikutnya. |
| **Potongan (chunk)** | satu rentang pendek yang diminta lewat `GET /history` |
| **Titik sebelumnya (`prev`)** | titik terakhir sebuah kendaraan **sebelum** `from`, dijelaskan di [bagian 3.3](#33-titik-sebelumnya-prev-kenapa-perlu) |
| **Waktu (ms)** | waktu Unix dalam **milidetik**, zona **UTC**. Contoh: `1792630800000` = 22 Okt 2026 01:00:00 UTC = 08:00:00 WIB. |

---

## 2. `GET /vehicles`: daftar kendaraan

### Contoh request

```http
GET /api/vehicles?fleet=jakarta-1
Accept: application/json
Authorization: Bearer eyJhbGciOi…
```

`fleet=jakarta-1` hanya contoh. Nama dan isi parameter filter armada **bebas ditentukan
backend**. Frontend menyalin parameter yang sama ke **semua** request (`/vehicles`,
`/history`, `/track`), jadi backend selalu tahu armada mana yang dimaksud.

### Contoh respons

```json
[
  { "id": "B-1234-XY", "name": "Truck 12", "type": "truck" },
  { "id": "B-5678-ZZ", "name": null,       "type": "car" },
  { "id": "B-9012-AB", "name": "Bus Rute 3" }
]
```

| Field | Tipe | Wajib? | Keterangan |
| --- | --- | --- | --- |
| `id` | string | wajib | unik, tidak kosong |
| `name` | string atau `null` | tidak | label di peta. Kalau kosong, frontend menampilkan `id`. |
| `type` | `"car"`, `"truck"`, atau `"bus"` | tidak | menentukan ikon. Kalau kosong, memakai ikon mobil. |

### Aturan penting: urutan

**Urutan array ini dipakai sebagai nomor kendaraan** di semua respons history. Pada contoh
di atas, kendaraan ke-0 = `B-1234-XY`, ke-1 = `B-5678-ZZ`, dan ke-2 = `B-9012-AB`.

Karena itu:
- Urutan harus **tetap** selama user membuka playback. Urutkan dengan sesuatu yang stabil,
  misalnya `id`.
- Respons `GET /history` dengan parameter filter yang sama harus memuat kendaraan **yang
  sama, dalam urutan yang sama, dengan jumlah yang sama**.

---

## 3. `GET /history?from={ms}&to={ms}`: titik GPS semua kendaraan

### 3.1 Contoh request

```http
GET /api/history?fleet=jakarta-1&from=1792630800000&to=1792631100000
Accept: application/octet-stream
Authorization: Bearer eyJhbGciOi…
```

Artinya: "kirim semua titik GPS armada `jakarta-1` dari 08:00:00 WIB sampai sebelum
08:05:00 WIB".

### 3.2 Seberapa panjang rentangnya?

Frontend memilih panjang potongan dari jumlah kendaraan. Targetnya sekitar 500 ribu titik
per potongan (dengan asumsi perangkat mengirim tiap 1 detik), supaya satu respons cepat
diunduh:

| Jumlah kendaraan | Panjang potongan | Titik per potongan (data 1 detik) |
| --- | --- | --- |
| ≤ 555 | 15 menit (maksimum) | sampai 500 ribu |
| 1.000 | 8 menit 20 detik | ~500 ribu |
| 5.000 | 1 menit 40 detik | ~500 ribu |
| ≥ 8.265 | 1 menit (minimum) | 500 ribu atau lebih |

Potongan dihitung dari awal playback dan tidak bertumpuk. Contohnya, playback mulai 06:00
dengan potongan 5 menit: 06:00–06:05, 06:05–06:10, dan seterusnya. Satu titik tidak pernah
masuk di dua potongan.

Hal lain yang perlu diketahui backend:
- Frontend meminta sampai **2 potongan bersamaan**.
- Request yang sudah tidak dibutuhkan (misalnya user menggeser slider ke jam lain)
  **dibatalkan** di tengah jalan. Backend sebaiknya menghentikan query saat koneksi terputus,
  supaya database tidak terbebani.
- Kalau request gagal, frontend **mencoba lagi** otomatis setelah ±2 detik.

### 3.3 Titik sebelumnya (`prev`): kenapa perlu?

Selain titik-titik dalam rentang, untuk **setiap** kendaraan kirim juga **satu titik
terakhirnya sebelum `from`**.

Contoh: frontend meminta potongan 08:00:00–08:05:00. Kendaraan B sinyalnya hilang sejak
07:52 dan baru muncul lagi 08:03:10.

```
waktu      07:50      07:52                08:00   08:03:10        08:05
             |----------•  (sinyal hilang)    |--------•--•--•--•----|
                       ↑                      ↑ from                ↑ to
                     prev                    potongan yang diminta
```

Tanpa `prev`, frontend tidak tahu posisi B antara 08:00 dan 08:03:10. Akibatnya kendaraan B
**hilang dari peta** selama 3 menit. Dengan `prev` (07:52), frontend tahu posisi terakhirnya
dan bisa menggerakkan B dari titik itu ke titik 08:03:10.

Aturan `prev`:
- Waktunya **harus sebelum `from`** (tidak boleh sama dengan `from`).
- Boleh jauh ke belakang (jam sebelumnya, bahkan hari sebelumnya).
- Kalau kendaraan **belum pernah** punya titik sebelum `from`, isi waktunya dengan `NaN`.
  Nilai lat/lng/heading/speed-nya bebas (isi 0).

### 3.4 Contoh isi respons (sebelum dijadikan biner)

Supaya mudah dibayangkan, ini isi satu respons dalam bentuk tabel. Contohnya 2 kendaraan
dan rentang 08:00:00–08:01:00 WIB (`from = 1792630800000`, `to = 1792630860000`):

**Titik dalam rentang** (dikelompokkan per kendaraan, lalu urut waktu):

| # | Kendaraan | Waktu (WIB) | ts (ms) | lat | lng | heading | speed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | ke-0 `B-1234-XY` | 08:00:00.0 | 1792630800000 | -6.2146000 | 106.8451000 | 45,00° | 32,50 km/j |
| 1 | ke-0 `B-1234-XY` | 08:00:01.0 | 1792630801000 | -6.2145500 | 106.8451500 | 45,20° | 33,00 km/j |
| 2 | ke-1 `B-5678-ZZ` | 08:00:00.5 | 1792630800500 | -6.2200000 | 106.8500000 | tidak dikirim | tidak dikirim |

**Titik sebelumnya (`prev`)** (satu baris per kendaraan, urutan sama dengan `/vehicles`):

| Kendaraan | Waktu (WIB) | ts (ms) | lat | lng | heading | speed |
| --- | --- | --- | --- | --- | --- | --- |
| ke-0 `B-1234-XY` | 07:59:58 | 1792630798000 | -6.2146600 | 106.8450400 | 44,80° | 32,00 km/j |
| ke-1 `B-5678-ZZ` | tidak ada | `NaN` | 0 | 0 | 0 | 0 |

Data inilah yang dikodekan ke format biner FLH1. Hasil bytenya ada di
[bagian 5.5](#55-contoh-lengkap-byte-demi-byte).

### 3.5 Aturan data `GET /history`

1. Kendaraan **sama dan urutannya sama** dengan `GET /vehicles`. Kendaraan yang tidak punya
   titik di rentang ini **tetap dihitung**, hanya dengan 0 titik.
2. Titik setiap kendaraan **urut waktu naik** dan **tanpa duplikat** (dua titik dengan waktu
   yang sama).
3. Hanya titik dengan `from ≤ ts < to`.
4. Setiap kendaraan punya `prev` (atau `NaN`), seperti di bagian 3.3.

---

## 4. `GET /vehicles/{id}/track?from={ms}&to={ms}`: titik GPS satu kendaraan

Endpoint ini dipakai saat user mengklik satu kendaraan. Frontend lalu menggambar rute
lengkapnya selama rentang playback.

### Contoh request

```http
GET /api/vehicles/B-1234-XY/track?fleet=jakarta-1&from=1792623600000&to=1792645200000
Accept: application/octet-stream
```

`id` di URL di-*encode* (`encodeURIComponent`). Contohnya `B 12/X` menjadi `B%2012%2FX`.

### Isi respons

Formatnya **sama persis** dengan `/history` (FLH1), tapi:
- jumlah kendaraan = **1**;
- isinya semua titik kendaraan itu dalam rentang;
- `prev` boleh diisi atau `NaN`, karena tidak dipakai untuk rute.

Rentangnya bisa panjang, sampai seluruh durasi playback. Contoh: 6 jam data 1 detik ≈ 21.600
titik ≈ 430 KB sebelum dikompres.

Kalau `id` tidak dikenal atau user tidak berhak melihatnya, kirim `404` atau `403`.

---

## 5. Format biner FLH1

### 5.1 Kenapa biner, bukan JSON?

Satu potongan bisa berisi **500 ribu titik**. Sebagai JSON, ukurannya sekitar 40–60 MB, dan
parsingnya membuat browser macet beberapa detik. Dalam FLH1, ukurannya sekitar **10 MB**
(bisa lebih kecil lagi dengan gzip), dan frontend bisa langsung membacanya tanpa parsing.

### 5.2 Konsep: kolom, bukan baris

JSON biasanya menyimpan data **per baris**: `[{ts, lat, lng, …}, {ts, lat, lng, …}]`.
FLH1 menyimpan data **per kolom**: semua `ts` berderet, lalu semua `lat`, lalu semua `lng`,
dan seterusnya. Titik ke-*i* adalah gabungan `ts[i]`, `lat[i]`, `lng[i]`, `heading[i]`,
`speed[i]`.

Titik milik kendaraan mana? Itu ditandai oleh array **`offsets`**: titik kendaraan ke-*v*
ada di indeks `offsets[v]` sampai `offsets[v+1] − 1`.

Contoh dari bagian 3.4: `offsets = [0, 2, 3]`.
- Kendaraan ke-0: indeks 0 sampai 1 (2 titik).
- Kendaraan ke-1: indeks 2 sampai 2 (1 titik).
- Elemen terakhir (`3`) = jumlah semua titik.

Kendaraan tanpa titik punya dua nilai `offsets` berturut-turut yang sama. Contoh:
`offsets = [0, 2, 2, 5]` berarti kendaraan ke-1 punya 0 titik.

### 5.3 Satuan: semua angka bulat

Supaya hemat tempat, lat/lng/heading/speed dikirim sebagai **bilangan bulat** yang sudah
dikali:

| Data | Disimpan sebagai | Rumus | Contoh |
| --- | --- | --- | --- |
| waktu | f64 (desimal 8 byte) | ms UTC apa adanya | `1792630800000` |
| lat, lng | i32 (bulat bertanda, 4 byte) | derajat × 10.000.000, dibulatkan | -6.2146 → `-62146000` |
| heading | u16 (bulat 0–65535, 2 byte) | derajat × 100. 0 = utara, searah jarum jam, 0–35999. | 45,2° → `4520` |
| speed | u16 | km/jam × 100 (maks. 655,34 km/jam) | 33 km/jam → `3300` |

- Ketelitian lat/lng ×10⁷ adalah ±1 cm, lebih teliti dari GPS mana pun.
- Heading 360° harus ditulis sebagai 0.

**Nilai khusus `65535` (`0xFFFF`)** di heading atau speed berarti **"perangkat tidak
mengirim nilai ini"**. Jangan mengisinya dengan 0, karena 0 berarti "menghadap utara" atau
"diam". Frontend menghitung sendiri nilai yang tidak dikirim dari gerakan antar-titik
(fungsi `fillUnknown` di `src/playback/historyFormat.js`).

### 5.4 Susunan byte

Semua angka **little-endian**, yaitu byte kecil dulu. Ini bawaan x86/ARM, Node.js
`Buffer.writeXxxLE`, Go `binary.LittleEndian`, dan Java `ByteBuffer.order(LITTLE_ENDIAN)`.

`n` = jumlah kendaraan, `N` = jumlah titik.

**Header, 32 byte pertama:**

| Posisi byte | Tipe | Isi |
| --- | --- | --- |
| 0–3 | 4 huruf ASCII | `F` `L` `H` `1` |
| 4–5 | u16 | versi = `1` |
| 6–7 | u16 | flags = `0` (cadangan) |
| 8–11 | u32 | `n` |
| 12–15 | u32 | `N` |
| 16–23 | f64 | `from` (ms) |
| 24–31 | f64 | `to` (ms) |

**Badan:** array-array berikut ditulis **berurutan tanpa celah**, mulai byte 32:

| Urutan | Array | Tipe (ukuran) | Jumlah elemen |
| --- | --- | --- | --- |
| 1 | `ts` | f64 (8 byte) | N |
| 2 | `prevTs` | f64 (8 byte) | n |
| 3 | `offsets` | u32 (4 byte) | n + 1 |
| 4 | `lat` | i32 (4 byte) | N |
| 5 | `lng` | i32 (4 byte) | N |
| 6 | `prevLat` | i32 (4 byte) | n |
| 7 | `prevLng` | i32 (4 byte) | n |
| 8 | `heading` | u16 (2 byte) | N |
| 9 | `speed` | u16 (2 byte) | N |
| 10 | `prevHeading` | u16 (2 byte) | n |
| 11 | `prevSpeed` | u16 (2 byte) | n |

Urutannya dari elemen terbesar (8 byte) ke terkecil (2 byte). Dengan urutan ini, setiap
array otomatis mulai di posisi yang rapi, jadi **tidak perlu byte pengisi (padding)**
sama sekali.

**Ukuran total** = header 32
+ per titik (8 + 4 + 4 + 2 + 2 = 20 byte) × N
+ per kendaraan (8 + 4 + 4 + 2 + 2 = 20 byte, ditambah 4 byte `offsets`) × n
+ 4 byte `offsets` terakhir
= **32 + 20·N + 24·n + 4** byte.

Ukuran ini harus **persis** sama. Kalau berbeda, frontend menolak respons. Contoh: 1.000
kendaraan dan 500.000 titik = 10.024.036 byte ≈ 10 MB.

### 5.5 Contoh lengkap byte demi byte

Ini hasil `encodeHistory()` untuk data di [bagian 3.4](#34-contoh-isi-respons-sebelum-dijadikan-biner)
(n = 2, N = 3). Ukurannya 32 + 60 + 48 + 4 = **144 byte**.

| Byte | Isi | Nilai |
| --- | --- | --- |
| 0–31 | header | `FLH1`, versi 1, flags 0, n = 2, N = 3, from = 1792630800000, to = 1792630860000 |
| 32–55 | `ts` (3 × 8) | 1792630800000, 1792630801000, 1792630800500 |
| 56–71 | `prevTs` (2 × 8) | 1792630798000, NaN |
| 72–83 | `offsets` (3 × 4) | 0, 2, 3 |
| 84–95 | `lat` (3 × 4) | -62146000, -62145500, -62200000 |
| 96–107 | `lng` (3 × 4) | 1068451000, 1068451500, 1068500000 |
| 108–115 | `prevLat` (2 × 4) | -62146600, 0 |
| 116–123 | `prevLng` (2 × 4) | 1068450400, 0 |
| 124–129 | `heading` (3 × 2) | 4500, 4520, 65535 (tidak dikirim) |
| 130–135 | `speed` (3 × 2) | 3250, 3300, 65535 (tidak dikirim) |
| 136–139 | `prevHeading` (2 × 2) | 4480, 0 |
| 140–143 | `prevSpeed` (2 × 2) | 3200, 0 |

Byte mentahnya (heksadesimal, 16 byte per baris; angka di kiri = posisi byte). Hasil
encoder backend lain bisa dicocokkan dengan dump ini:

```
  0  46 4c 48 31 01 00 00 00 02 00 00 00 03 00 00 00   "FLH1" versi=1 flags=0 n=2 N=3
 16  00 00 e8 f3 11 16 7a 42 00 00 8e 02 12 16 7a 42   from, to
 32  00 00 e8 f3 11 16 7a 42 00 80 26 f4 11 16 7a 42   ts[0], ts[1]
 48  00 40 07 f4 11 16 7a 42 00 00 6b f3 11 16 7a 42   ts[2], prevTs[0]
 64  00 00 00 00 00 00 f8 7f 00 00 00 00 02 00 00 00   prevTs[1]=NaN, offsets[0..1]
 80  03 00 00 00 30 ba 4b fc 24 bc 4b fc 40 e7 4a fc   offsets[2], lat[0..2]
 96  b8 44 af 3f ac 46 af 3f 20 04 b0 3f d8 b7 4b fc   lng[0..2], prevLat[0]
112  00 00 00 00 60 42 af 3f 00 00 00 00 94 11 a8 11   prevLat[1], prevLng[0..1], heading[0..1]
128  ff ff b2 0c e4 0c ff ff 80 11 00 00 80 0c 00 00   heading[2], speed[0..2], prevHeading, prevSpeed
```

Cara membaca satu angka, misalnya `heading[0]` di byte 124–125 = `94 11`. Karena
little-endian, bacanya dibalik: `0x1194` = 4500 = 45,00°.

### 5.6 HTTP

- `Content-Type: application/octet-stream`
- Sangat disarankan mengaktifkan **kompresi gzip atau brotli** di server atau reverse proxy
  (nginx, dan sebagainya). Data GPS mengecil 2–4×, dan browser membukanya otomatis.

---

## 6. Contoh kode backend

### 6.1 Node.js: pakai encoder yang sudah ada

Salin `src/playback/historyFormat.js` ke backend. Isinya JavaScript murni tanpa dependensi.
Fungsi `encodeHistory()` menerima objek kolom dan mengembalikan byte FLH1.

```js
import express from 'express'
import { encodeHistory, UNKNOWN } from './historyFormat.js'

const app = express()

app.get('/api/history', async (req, res) => {
  const from = Number(req.query.from)
  const to = Number(req.query.to)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) {
    return res.status(400).json({ error: 'from/to harus angka ms dan from <= to' })
  }
  const ids = await vehicleIdsFor(req)        // daftar id, URUTAN SAMA dengan GET /vehicles
  const rows = await queryPoints(ids, from, to) // urut per kendaraan (sesuai ids), lalu per waktu
  const prevRows = await queryPrev(ids, from)   // Map id -> titik terakhir sebelum from
  const chunk = toChunk(ids, rows, prevRows, from, to)
  res.type('application/octet-stream').send(Buffer.from(encodeHistory(chunk)))
})

// heading/speed: null (tidak dikirim perangkat) -> 0xFFFF
const scaled = (value, factor) => (value == null ? UNKNOWN : Math.round(value * factor))

function toChunk(ids, rows, prevRows, from, to) {
  const n = ids.length
  const N = rows.length
  const position = new Map(ids.map((id, v) => [id, v]))

  // offsets: hitung jumlah titik per kendaraan, lalu jumlahkan berurutan
  const offsets = new Uint32Array(n + 1)
  for (const r of rows) offsets[position.get(r.vehicle_id) + 1]++
  for (let v = 0; v < n; v++) offsets[v + 1] += offsets[v]

  const ts = new Float64Array(N)
  const lat = new Int32Array(N)
  const lng = new Int32Array(N)
  const heading = new Uint16Array(N)
  const speed = new Uint16Array(N)
  rows.forEach((r, i) => {
    ts[i] = r.ts_ms
    lat[i] = Math.round(r.lat * 1e7)
    lng[i] = Math.round(r.lng * 1e7)
    heading[i] = r.heading == null ? UNKNOWN : Math.round(r.heading * 100) % 36000
    speed[i] = scaled(r.speed_kmh, 100)
  })

  const prev = {
    ts: new Float64Array(n).fill(NaN),
    lat: new Int32Array(n), lng: new Int32Array(n),
    heading: new Uint16Array(n), speed: new Uint16Array(n),
  }
  ids.forEach((id, v) => {
    const p = prevRows.get(id)
    if (!p) return // tidak ada titik sebelumnya: ts tetap NaN
    prev.ts[v] = p.ts_ms
    prev.lat[v] = Math.round(p.lat * 1e7)
    prev.lng[v] = Math.round(p.lng * 1e7)
    prev.heading[v] = p.heading == null ? UNKNOWN : Math.round(p.heading * 100) % 36000
    prev.speed[v] = scaled(p.speed_kmh, 100)
  })

  return { start: from, end: to, vehicleCount: n, offsets, ts, lat, lng, heading, speed, prev }
}
```

Endpoint `/vehicles/:id/track` sama saja, dengan `ids = [id]`.

### 6.2 Contoh query database (PostgreSQL)

Misalkan tabel `gps_points(vehicle_id, ts, lat, lng, heading, speed_kmh)` dengan **index
`(vehicle_id, ts)`**. Index ini wajib; tanpa index kedua query di bawah akan lambat.

**Titik dalam rentang**, diurutkan sesuai urutan `GET /vehicles`:

```sql
SELECT p.vehicle_id,
       extract(epoch FROM p.ts) * 1000 AS ts_ms,
       p.lat, p.lng, p.heading, p.speed_kmh
FROM unnest($1::text[]) WITH ORDINALITY AS v(id, ord)
JOIN gps_points p ON p.vehicle_id = v.id
WHERE p.ts >= to_timestamp($2 / 1000.0)
  AND p.ts <  to_timestamp($3 / 1000.0)
ORDER BY v.ord, p.ts;
```

**Titik terakhir sebelum `from`**, satu per kendaraan:

```sql
SELECT v.id AS vehicle_id,
       extract(epoch FROM p.ts) * 1000 AS ts_ms,
       p.lat, p.lng, p.heading, p.speed_kmh
FROM unnest($1::text[]) AS v(id)
LEFT JOIN LATERAL (
  SELECT ts, lat, lng, heading, speed_kmh
  FROM gps_points
  WHERE vehicle_id = v.id AND ts < to_timestamp($2 / 1000.0)
  ORDER BY ts DESC
  LIMIT 1
) p ON true;
```

`$1` = array id, `$2` = `from`, `$3` = `to`. Untuk kendaraan tanpa titik sebelumnya,
kolom `ts_ms` bernilai `NULL`.

### 6.3 Bahasa lain (Go, Java, PHP, Python, …)

Langkahnya sama dengan contoh Node.js:
1. Ambil data dengan 2 query di atas.
2. Bangun array kolom `ts`, `lat`, … dan `offsets`.
3. Tulis header 32 byte, lalu 11 array sesuai urutan di [bagian 5.4](#54-susunan-byte),
   semuanya little-endian.
4. Cocokkan hasilnya dengan contoh 144 byte di [bagian 5.5](#55-contoh-lengkap-byte-demi-byte).
   Kalau bytenya sama persis, encoder sudah benar.

---

## 7. Error dan validasi

### Kode status

| Situasi | Status yang disarankan |
| --- | --- |
| berhasil | `200` |
| `from`/`to` tidak valid | `400` |
| belum login / token kadaluarsa | `401` |
| tidak berhak melihat armada/kendaraan ini | `403` |
| kendaraan tidak ada | `404` |
| error server | `500` |

Frontend memperlakukan semua status selain 2xx sebagai gagal. Body error boleh JSON
`{ "error": "pesan" }`; saat ini frontend hanya menampilkan kode statusnya.

### Validasi di frontend

Respons FLH1 **ditolak** (dengan pesan error yang jelas, bukan crash) bila:
- 4 byte pertama bukan `FLH1`, atau versinya bukan 1;
- ukuran respons tidak sama dengan rumus di [bagian 5.4](#54-susunan-byte);
- `offsets[0] ≠ 0`, `offsets[n] ≠ N`, atau `offsets` ada yang menurun;
- waktu titik bukan angka, atau tidak urut naik dalam satu kendaraan;
- waktu `prev` tidak lebih kecil dari `from`;
- lat di luar ±90 atau lng di luar ±180;
- heading ≥ 36000 (kecuali 65535);
- jumlah kendaraan di `/history` berbeda dari `/vehicles`, atau bukan 1 di `/track`.

Potongan yang gagal dicoba ulang otomatis setiap ±2 detik.

### Autentikasi dan CORS

- Token dikirim lewat **header** (misalnya `Authorization: Bearer …`), **jangan** lewat
  query string, karena URL sering tercatat di log server dan proxy.
- Cookie hanya ikut terkirim kalau API ada di **domain yang sama** dengan frontend.
- Kalau API ada di domain lain, backend harus mengizinkan CORS untuk header
  `Authorization` dan `Accept`.

---

## 8. Mencoba dengan server contoh (mock)

Jalankan `npm run dev`, lalu buka contoh-contoh ini di browser atau dengan `curl`.
Port bawaan Vite adalah 5173. Di mock, parameter `count` menggantikan filter armada.

```bash
curl "http://localhost:5173/api/vehicles?count=3"
```

```bash
curl -o history.bin "http://localhost:5173/api/history?count=3&from=1792630800000&to=1792630860000"
```

```bash
curl -o track.bin "http://localhost:5173/api/vehicles/PB-00001/track?count=3&from=1792630800000&to=1792634400000"
```

Tambahkan `&noHeading=1` untuk mensimulasikan perangkat yang tidak mengirim heading/speed
(semuanya 65535).

Di aplikasi, buka panel playback dan pilih sumber data **HTTP**. Pilihan ini hanya muncul
saat `npm run dev`.

---

## 9. Daftar periksa untuk backend

- [ ] `GET /vehicles` mengembalikan urutan yang tetap.
- [ ] `GET /history` memuat semua kendaraan dari `/vehicles`, dengan urutan dan jumlah yang
      sama, termasuk kendaraan dengan 0 titik.
- [ ] Hanya titik dengan `from ≤ ts < to`, urut waktu naik per kendaraan, tanpa duplikat.
- [ ] Setiap kendaraan punya `prev` yang waktunya < `from`, atau `NaN` kalau tidak ada.
- [ ] Waktu dalam ms UTC; lat/lng × 10⁷; heading derajat × 100 (0 = utara); speed km/jam × 100.
- [ ] Heading/speed yang tidak dikirim perangkat diisi 65535, **bukan** 0.
- [ ] Hasil encoder cocok dengan contoh 144 byte di bagian 5.5.
- [ ] Ada index `(vehicle_id, ts)` di database.
- [ ] Kompresi gzip/brotli aktif.
- [ ] Query berhenti kalau client memutus koneksi.
- [ ] GPS jump (lompatan posisi yang tidak masuk akal) sudah disaring sebelum dikirim.

---

## 10. Pertanyaan yang sering muncul

**Perangkat kami mengirim tiap 10 detik, bukan 1 detik. Apakah masalah?**
Tidak. Interval berapa pun bisa, termasuk yang tidak teratur. Frontend menggerakkan
kendaraan secara halus di antara dua titik.

**Sinyal kendaraan hilang 20 menit. Apa yang harus dikirim?**
Tidak perlu apa-apa yang khusus. Kirim saja titik yang memang ada. Frontend menyambung titik
sebelum dan sesudah sinyal hilang dengan garis lurus.

**Kecepatan di database kami dalam m/s (atau knot).**
Konversi ke km/jam di backend: m/s × 3,6 atau knot × 1,852.

**Waktu di database kami dalam WIB.**
Kirim tetap dalam UTC (ms Unix). Frontend yang mengubahnya ke WIB untuk ditampilkan.

**Ada kendaraan baru ditambahkan saat user sedang membuka playback.**
Tidak apa-apa selama respons `/history` untuk sesi itu tetap memakai daftar yang sama.
Kendaraan baru muncul setelah user membuka ulang playback (frontend memanggil
`/vehicles` lagi).

---

| ← Sebelumnya | Kembali → |
| --- | --- |
| [5. Indeks data](indeks-data.md) | [Panduan membaca](README.md) |
