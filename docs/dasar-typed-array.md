# Dasar-dasar: byte, angka, dan typed array

> Urutan baca **3 dari 8**. Panduan lengkap ada di [docs/README.md](README.md).

Dokumen ini menjelaskan **konsep dasar** yang dipakai di seluruh kode realtime dan playback,
supaya tidak salah paham saat membaca [indeks-data.md](indeks-data.md),
[history-api.md](history-api.md), atau kodenya langsung.

Semua contoh di sini **sudah dijalankan** di Node.js. Hasil yang ditulis setelah `//` adalah
keluaran aslinya. Anda bisa mencobanya sendiri di Console browser (F12).

Daftar isi:
1. [Bit dan byte](#1-bit-dan-byte)
2. [Angka di JavaScript biasa](#2-angka-di-javascript-biasa)
3. [Typed array: dasar](#3-typed-array-dasar)
4. [Jebakan saat menulis angka](#4-jebakan-saat-menulis-angka)
5. [Presisi Float32 vs Float64](#5-presisi-float32-vs-float64)
6. [ArrayBuffer dan view](#6-arraybuffer-dan-view)
7. [subarray vs slice](#7-subarray-vs-slice)
8. [Urutan byte (endianness)](#8-urutan-byte-endianness)
9. [Bedanya dengan array biasa](#9-bedanya-dengan-array-biasa)
10. [Memindahkan data ke Web Worker](#10-memindahkan-data-ke-web-worker)
11. [NaN](#11-nan)
12. [Objek dan referensi](#12-objek-dan-referensi)
13. [Kecepatan mencari](#13-kecepatan-mencari)
14. [Ringkasan: kesalahan yang sering terjadi](#14-ringkasan-kesalahan-yang-sering-terjadi)

---

## 1. Bit dan byte

- **Bit** = satu digit biner: 0 atau 1.
- **Byte** = 8 bit, sehingga bisa menyimpan 2⁸ = **256** nilai berbeda.

Semakin banyak byte, semakin besar angka yang bisa disimpan:

| Ukuran | Jumlah nilai | Tanpa tanda (*unsigned*, hanya ≥ 0) | Bertanda (*signed*, bisa negatif) |
| --- | --- | --- | --- |
| 1 byte | 256 | 0 … 255 | -128 … 127 |
| 2 byte | 65.536 | 0 … 65.535 | -32.768 … 32.767 |
| 4 byte | ±4,29 miliar | 0 … 4.294.967.295 | -2.147.483.648 … 2.147.483.647 |

Angka **bulat** (*integer*) disimpan persis. Angka **desimal** (*float*) disimpan dengan
format khusus yang punya batas ketelitian (bagian 5).

---

## 2. Angka di JavaScript biasa

Di JavaScript, semua angka biasa (`let x = 5`) bertipe **`Number`**, yang selalu disimpan
sebagai **desimal 8 byte (Float64)**. Artinya:
- angka bulat **persis** sampai ±9 juta miliar (2⁵³ = 9.007.199.254.740.992);
- waktu dalam milidetik seperti `1792630800231` (13 digit) masih aman dan persis;
- angka desimal punya ketelitian sekitar **15–16 digit**.

Masalahnya: **satu angka biasa memakan 8 byte**, dan saat disimpan di dalam objek atau array
biasa, JavaScript menambahkan data tambahan di sekelilingnya. Inilah yang diatasi oleh
typed array.

---

## 3. Typed array: dasar

**Typed array** adalah array yang **hanya berisi angka dengan satu tipe tetap**, berderet
rapat di memori.

### 3.1 Jenis-jenisnya

| Tipe | Byte per angka | Rentang | Dipakai di proyek ini untuk |
| --- | --- | --- | --- |
| `Uint8Array` | 1 | 0 … 255 | penanda (*flag*) per kendaraan, byte mentah |
| `Uint16Array` | 2 | 0 … 65.535 | heading ×100, speed ×100 |
| `Int32Array` | 4 | ±2,1 miliar | lat/lng ×10⁷, kursor pencarian |
| `Uint32Array` | 4 | 0 … 4,29 miliar | `offsets` |
| `Float32Array` | 4 | desimal, ±7 digit | buffer GPU (posisi, segmen rute) |
| `Float64Array` | 8 | desimal, ±15 digit | waktu (`ts`), posisi terakhir per kendaraan |

Ukuran per angka bisa dicek dengan `BYTES_PER_ELEMENT`:

```js
Float64Array.BYTES_PER_ELEMENT        // 8
new Float64Array(1000).byteLength     // 8000  (1000 angka × 8 byte)
```

### 3.2 Membuat dan memakai

```js
const a = new Float64Array(3)   // Float64Array(3) [0, 0, 0]  ← isi awal selalu 0
a[0] = 1.5
a[0]                            // 1.5
a.length                        // 3

const b = new Int32Array([10, 20, 30])   // langsung dari array biasa
```

### 3.3 Panjangnya tetap

Panjang typed array **tidak bisa berubah** setelah dibuat:

```js
a[5] = 9      // diam-diam DIABAIKAN (tidak ada error!)
a[5]          // undefined
a.length      // tetap 3
a.push(1)     // TypeError: a.push is not a function
```

Karena itu, kode di proyek ini selalu **menghitung jumlah data dulu**, baru membuat typed
array dengan ukuran yang pas. Contohnya `new Float64Array(jumlahTitik)`. Kalau ukurannya belum
diketahui, dibuat array yang lebih besar, lalu disalin ke array baru dua kali lipat saat penuh
(lihat `_ensureCapacity` di `InstanceBuffer.js`).

---

## 4. Jebakan saat menulis angka

Saat angka ditulis ke typed array **bilangan bulat**, angka itu **dipaksa** masuk ke rentang
tipenya. Ini **tidak menimbulkan error**, sehingga mudah tidak disadari.

### 4.1 Melewati batas: angkanya "berputar"

```js
const u16 = new Uint16Array(3)
u16[0] = 65535    // 65535  ✓ (batas atas)
u16[1] = 65536    // 0      ✗ berputar ke awal
u16[2] = -1       // 65535  ✗ berputar ke akhir

const i32 = new Int32Array(1)
i32[0] = 2147483648   // -2147483648  ✗ jadi negatif
```

Seperti odometer mobil tua: setelah 99999 kembali ke 00000.

Contoh nyata di proyek: speed disimpan ×100 di `Uint16Array`, jadi batasnya 655,35 km/jam.
Karena 65535 dipakai sebagai tanda "tidak dikirim", nilai valid maksimal adalah 655,34 km/jam.

### 4.2 Desimal dipotong, bukan dibulatkan

```js
const u = new Uint16Array(1)
u[0] = 45.99            // 45   (bukan 46!)
```

Ini berbahaya karena perkalian desimal di komputer sering **sedikit meleset**:

```js
32.55 * 100             // 3254.9999999999995   (bukan 3255)
u[0] = 32.55 * 100      // 3254  ✗ salah satu angka
u[0] = Math.round(32.55 * 100)   // 3255  ✓
```

Kenapa 32,55 × 100 tidak tepat 3255? Komputer menyimpan desimal dalam **basis 2**, dan 32,55
tidak bisa ditulis persis dalam basis 2. Mirip 1/3 yang tidak bisa ditulis persis dalam
desimal (0,3333…).

> **Aturan:** sebelum menulis ke typed array bilangan bulat, selalu `Math.round()`.
> Kode pembuat data di proyek ini (`syntheticSource.js`, `fillUnknown` di
> `historyFormat.js`, dan contoh backend di `history-api.md`) sudah melakukannya.

### 4.3 NaN menjadi 0

```js
const i = new Int32Array(1)
i[0] = NaN              // 0   ✗ (NaN hilang, jadi 0)

const f = new Float64Array(1)
f[0] = NaN              // NaN ✓ (tipe desimal bisa menyimpan NaN)
```

Karena itulah tanda "tidak ada titik sebelumnya" (`prevTs`) disimpan di `Float64Array` sebagai
`NaN`. Kalau memakai `Int32Array`, tanda itu akan berubah menjadi 0, yang berarti
1 Januari 1970.

### 4.4 Pengecualian: `Uint8ClampedArray`

Tipe khusus ini **menahan** angka di batasnya alih-alih berputar: `300` menjadi `255` dan `-5`
menjadi `0`. Biasanya dipakai untuk piksel gambar. Proyek ini tidak memakainya untuk data.

---

## 5. Presisi Float32 vs Float64

Tipe desimal punya **jumlah digit yang teliti** terbatas:

| Tipe | Digit teliti | Contoh |
| --- | --- | --- |
| Float64 | ±15–16 | `106.8451234` → `106.8451234` |
| Float32 | ±7 | `106.8451234` → `106.84512329101562` |

Float32 hanya menyimpan sekitar 7 digit pertama. Sisanya menjadi "angka acak" kecil.

```js
new Float32Array([0.1])[0]             // 0.10000000149011612
Math.fround(0.1) === 0.1               // false  (Math.fround = "jadikan Float32")
```

### 5.1 Waktu: wajib Float64

```js
new Float32Array([1792630800231])[0]   // 1792630849536  ✗ meleset 49 detik!
new Float64Array([1792630800231])[0]   // 1792630800231  ✓
```

Karena itu kolom `ts` selalu `Float64Array`.

### 5.2 Koordinat: kenapa Int32 ×10⁷, bukan Float32

Di Float32, jarak antar-nilai yang bisa disimpan di sekitar lng 106° adalah
0,0000076° ≈ **85 cm**. Akibatnya posisi bisa meleset sampai **±42 cm**:

```js
Math.fround(106.811306)   // 106.81130981445312   → meleset ±42 cm
```

Dengan **Int32 ×10⁷** (derajat × 10.000.000, dibulatkan), ketelitiannya **±1 cm** di mana pun,
dan ukurannya tetap 4 byte seperti Float32:

```js
Math.round(-6.2146123 * 1e7)   // -62146123
-62146123 / 1e7                // -6.2146123   ✓ kembali persis
```

### 5.3 GPU: Float32, tapi relatif terhadap titik tengah

GPU (WebGL) praktis hanya bekerja dengan Float32. Supaya tetap teliti di zoom tinggi, posisi
yang dikirim ke GPU **bukan koordinat dunia penuh**, tetapi **selisih dari titik tengah**
(*origin*) yang dekat:

```js
// koordinat dunia penuh di zoom tinggi (puluhan juta piksel):
Math.fround(50123456.7)    // 50123456       → bisa meleset sampai ±2 piksel (kendaraan bergetar)
// selisih dari origin (angka kecil):
Math.fround(123.7)         // 123.69999694…  → meleset hanya ±0,000004 piksel
```

Pengurangannya dilakukan **di Float64** (JavaScript biasa) sebelum disimpan ke Float32. Lihat
`writeSpriteDynamic` di `InstanceBuffer.js`, dan kolom 0–3 rute di `routeBuilder.js`.

---

## 6. ArrayBuffer dan view

Di balik setiap typed array ada **`ArrayBuffer`**, yaitu sebongkah **byte mentah** tanpa tipe.
Typed array hanyalah **"kacamata"** (*view*) untuk membaca byte itu sebagai angka bertipe
tertentu.

```js
const buf   = new ArrayBuffer(8)      // 8 byte, semuanya 0
const bytes = new Uint8Array(buf)     // dibaca per 1 byte   → 8 angka
const u16   = new Uint16Array(buf)    // dibaca per 2 byte   → 4 angka
const f64   = new Float64Array(buf)   // dibaca per 8 byte   → 1 angka
```

**Ketiganya melihat byte yang sama.** Mengubah lewat satu view langsung terlihat dari view lain:

```js
u16[0] = 4500
bytes          // [148, 17, 0, 0, 0, 0, 0, 0]   ← 4500 = 2 byte: 148 dan 17

f64[0] = 1
bytes          // [0, 0, 0, 0, 0, 0, 240, 63]   ← angka 1.0 dalam format Float64
u16            // [0, 0, 0, 16368]              ← byte yang sama, dibaca sebagai Uint16: tidak bermakna
```

Inilah cara **FLH1** bekerja. Respons dari server adalah satu `ArrayBuffer`, lalu
`decodeHistory()` memasang beberapa view di posisi byte yang berbeda:

```js
// (disederhanakan dari historyFormat.js)
ts  = new Float64Array(buffer, 32, N)            // mulai byte 32, N angka
lat = new Int32Array(buffer, posisiLat, N)
…
```

Tidak ada data yang disalin. Semua kolom hanyalah kacamata ke byte respons yang sama.

### 6.1 Posisi awal view harus "rapi"

View hanya boleh mulai di posisi byte yang **kelipatan ukuran elemennya**:

```js
new Float64Array(new ArrayBuffer(16), 4, 1)
// RangeError: start offset of Float64Array should be a multiple of 8

new Float64Array(new ArrayBuffer(16), 8, 1)   // ✓ (8 kelipatan 8)
```

Karena itu di FLH1 kolom diurutkan dari elemen 8 byte, lalu 4 byte, lalu 2 byte. Dengan urutan
ini, setiap kolom otomatis mulai di posisi yang rapi.

---

## 7. `subarray` vs `slice`

Keduanya mengambil sebagian typed array, tetapi **sangat berbeda**:

| | `subarray(a, b)` | `slice(a, b)` |
| --- | --- | --- |
| Menyalin data? | **tidak**, hanya view baru ke byte yang sama | **ya**, membuat salinan baru |
| Kecepatan | instan | sebanding dengan jumlah data |
| Mengubah hasilnya mengubah aslinya? | **ya** | tidak |

```js
const base = new Int32Array([10, 20, 30, 40, 50])

const sub = base.subarray(1, 3)   // [20, 30]
sub[0] = 99
base                              // [10, 99, 30, 40, 50]   ← aslinya ikut berubah!

const sl = base.slice(1, 3)       // [99, 30]
sl[0] = 77
base                              // [10, 99, 30, 40, 50]   ← aslinya tetap
```

Di proyek ini:
- `subarray` dipakai untuk membaca dan menyalin bagian data tanpa alokasi, misalnya
  `data.set(src.subarray(k, k + 9))` di `_selectedRouteSegments`;
- `slice` dipakai kalau hasilnya harus berdiri sendiri, misalnya `pointTimes.slice(0, n)` di
  `routeBuilder.js`, supaya array besar sementara bisa dibuang.

Seperti di JavaScript biasa, `b` **tidak ikut**: `subarray(1, 3)` mengambil indeks 1 dan 2.

---

## 8. Urutan byte (endianness)

Angka lebih dari 1 byte harus disimpan dalam beberapa byte, dan **urutan byte-nya** bisa dua
macam:

```
4500 dalam heksadesimal = 0x1194   → byte 0x11 (17) dan 0x94 (148)

little-endian (byte kecil dulu):  [148, 17]   ← dipakai hampir semua komputer & HP
big-endian    (byte besar dulu):  [17, 148]   ← dipakai sebagian protokol jaringan
```

- Typed array memakai urutan **bawaan prosesor**, yang untuk x86 dan ARM (PC, Mac, HP)
  selalu little-endian.
- **FLH1 ditetapkan little-endian**, jadi frontend bisa membacanya langsung dengan typed array.
- Untuk membaca atau menulis dengan urutan tertentu secara eksplisit, gunakan **`DataView`**:

```js
const dv = new DataView(new ArrayBuffer(2))
dv.setUint16(0, 4500, true)    // true  = little-endian → [148, 17]
dv.setUint16(0, 4500, false)   // false = big-endian    → [17, 148]
```

Header FLH1 ditulis dengan `DataView` (`encodeHistory`), sedangkan kolom-kolomnya dengan
typed array.

Cara membaca dump hex: byte `94 11` → dibalik → `0x1194` = **4500**.

---

## 9. Bedanya dengan array biasa

| | Array biasa `[]` | Typed array |
| --- | --- | --- |
| Isi | apa saja: angka, teks, objek, campur | hanya angka satu tipe |
| Panjang | bisa bertambah (`push`) | tetap |
| Isi awal | kosong | semua 0 |
| Memori per angka | ±8–16 byte + tambahan | persis 1/2/4/8 byte |
| `Array.isArray()` | `true` | **`false`** |
| Bisa dikirim ke GPU | tidak | ya |

Beberapa perilaku yang sering mengejutkan:

```js
// JSON: typed array TIDAK menjadi array JSON
JSON.stringify(new Int32Array([1, 2]))               // '{"0":1,"1":2}'  ✗
JSON.stringify(Array.from(new Int32Array([1, 2])))   // '[1,2]'          ✓

// map() tetap menghasilkan tipe yang sama, jadi bisa berputar (bagian 4.1)
new Uint16Array([100, 200]).map((x) => x * 1000)     // [34464, 3392]   ✗
Array.from(new Uint16Array([100, 200]), (x) => x * 1000)   // [100000, 200000] ✓

// sort(): array biasa mengurutkan sebagai TEKS, typed array sebagai ANGKA
[10, 9, 1].sort()                    // [1, 10, 9]   ✗ (urut abjad)
new Int32Array([10, 9, 1]).sort()    // [1, 9, 10]   ✓
```

---

## 10. Memindahkan data ke Web Worker

**Web Worker** adalah thread terpisah untuk pekerjaan berat (misalnya membuat data sintetis),
supaya peta tidak tersendat. Data dikirim antar-thread dengan `postMessage`, dan ada dua cara:

1. **Disalin** (bawaan): seluruh isi disalin. Lambat untuk data besar.
2. **Dipindahkan** (*transfer*): kepemilikan `ArrayBuffer` dipindahkan dalam sekejap, apa pun
   ukurannya. Konsekuensinya, **pengirim tidak bisa memakainya lagi**:

```js
const t = new Float64Array([1, 2, 3])
const moved = structuredClone(t.buffer, { transfer: [t.buffer] })   // (sama seperti postMessage)
t.length                    // 0   ← milik pengirim sekarang kosong
new Float64Array(moved)     // [1, 2, 3]
```

Ini dipakai di `syntheticWorker.js`: potongan data dibuat di worker, lalu buffer-nya
dipindahkan ke thread utama.

---

## 11. NaN

`NaN` (*Not a Number*) adalah nilai khusus untuk "bukan angka yang valid". Sifatnya unik:
**tidak sama dengan apa pun, termasuk dirinya sendiri**.

```js
NaN === NaN            // false  ✗ jangan bandingkan dengan ===
Number.isNaN(NaN)      // true   ✓ cara yang benar
```

Di proyek ini `NaN` dipakai sebagai tanda "tidak ada":
- `prevTs[v] = NaN`: kendaraan tidak punya titik sebelum potongan ini;
- `nextTs[v] = NaN`: kendaraan tidak punya titik sesudah potongan ini, jadi datanya berakhir;
- `_lastLat[v] = NaN`: kendaraan belum pernah dikirim ke peta, jadi perbandingan
  "apakah berubah?" pasti bernilai *berubah*.

Ingat: `NaN` hanya bisa disimpan di `Float32Array`/`Float64Array` (bagian 4.3).

---

## 12. Objek dan referensi

Ini bukan soal typed array, tapi sangat penting untuk memahami realtime.

Variabel yang berisi objek **tidak menyimpan objeknya**, melainkan **alamat** (*referensi*)
ke objek itu. Dua variabel bisa menunjuk ke objek yang sama:

```js
const marker = { id: 'VH-001', lat: -6.2 }
const diGrid = marker          // BUKAN salinan, tapi alamat yang sama
marker.lat = -6.3
diGrid.lat                     // -6.3  ← ikut berubah, karena objeknya satu
```

Layer menyimpan referensi ke objek marker yang **sama** di tiga tempat: `_markers` (Map id),
grid lokasi, dan `_items[slot]` di buffer GPU. Karena itu:
- **mengubah di tempat** (`m.lat = …`) langsung berlaku di ketiga tempat ✓;
- **mengganti dengan objek baru** (`_markers.set(id, objekBaru)`) membuat grid dan buffer GPU
  masih menunjuk ke objek lama ✗.

Hal yang sama berlaku untuk `_moves[v]` di playback: satu objek per kendaraan dibuat sekali,
lalu isinya diganti setiap frame. Cara ini menghindari pembuatan ribuan objek baru per detik,
yang akan membebani *garbage collector* (pembersih memori otomatis) dan membuat animasi
patah-patah.

---

## 13. Kecepatan mencari

Ada tiga cara mencari data, dengan kecepatan yang sangat berbeda:

| Cara | Contoh di proyek | Langkah untuk 500 ribu data |
| --- | --- | --- |
| **Satu per satu** (*linear*) | dihindari di jalur yang sering dipanggil | sampai 500.000 |
| **Pencarian biner** (*binary search*), data harus **urut** | cari titik berdasarkan waktu (`seekIndex`), `countPointsUpTo` | **19** |
| **Langsung lewat kunci/indeks** (Map, `array[i]`) | `_markers.get(id)`, `lat[i]`, `offsets[v]` | **1** |

**Pencarian biner** seperti mencari kata di kamus: buka di tengah, lalu lihat apakah kata yang
dicari ada di kiri atau kanan, lalu ulangi pada separuhnya. Setiap langkah membuang separuh
data, sehingga 500.000 → 250.000 → 125.000 → … → 1 hanya butuh 19 langkah. Syaratnya
**data harus urut**, karena itulah titik GPS wajib urut waktu.

**Kursor** (`_cursorIndex[v]`) lebih cepat lagi untuk playback. Jawabannya biasanya sama atau
1–2 langkah setelah frame sebelumnya, jadi pencarian dimulai dari situ (maksimal 8 langkah)
sebelum memakai pencarian biner.

---

## 14. Ringkasan: kesalahan yang sering terjadi

| Kesalahan | Akibat | Yang benar |
| --- | --- | --- |
| Menulis desimal ke Int/Uint tanpa `Math.round` | angka terpotong, misalnya 32,55 × 100 → 3254 | `Math.round(x * 100)` |
| Angka melewati batas tipe | berputar diam-diam, misalnya 65536 → 0 | pilih tipe yang cukup besar, atau batasi nilainya |
| Waktu ms di `Float32Array` | meleset puluhan detik | `Float64Array` |
| Lat/lng di `Float32Array` | meleset sampai ±42 cm | `Int32Array` ×10⁷, atau Float32 **relatif** terhadap origin |
| Menyimpan `NaN` di Int/Uint | menjadi 0 | `Float64Array`, atau nilai khusus seperti 65535 |
| Membandingkan `x === NaN` | selalu `false` | `Number.isNaN(x)` |
| Menulis di luar panjang array | diabaikan tanpa error | hitung ukuran dulu, atau perbesar array |
| Mengira `subarray` adalah salinan | data asli ikut berubah | `slice` kalau butuh salinan |
| `JSON.stringify` typed array | menjadi objek `{"0":…}` | `Array.from(...)` dulu |
| Memakai buffer setelah di-*transfer* | panjangnya 0 | jangan pakai lagi, atau salin dulu |
| Mengganti objek marker dengan objek baru | grid dan GPU masih memakai objek lama | ubah di tempat |
| Pencarian biner di data tidak urut | hasil salah tanpa error | pastikan data urut |

---

| ← Sebelumnya | Berikutnya → |
| --- | --- |
| [2. Cara kerja playback](cara-kerja-playback.md) | [4. Dasar-dasar: koordinat peta dan WebGL](dasar-koordinat-dan-webgl.md) |
