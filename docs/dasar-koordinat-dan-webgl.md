# Dasar-dasar: koordinat peta dan WebGL

> Urutan baca **4 dari 8**. Panduan lengkap ada di [docs/README.md](README.md).

Dokumen ini menjelaskan dua hal yang dipakai di seluruh kode tampilan:

- **Bagian A, koordinat:** bagaimana lat/lng berubah menjadi piksel di layar.
- **Bagian B, WebGL:** bagaimana GPU diperintah untuk menggambar ribuan kendaraan.

Semua contoh angka dihitung dengan kode asli (`src/webgl/projection.js`) untuk titik di
Jakarta: **lat -6.2146, lng 106.8451**.

Daftar isi:

**A. Koordinat**
1. [Lat dan lng](#1-lat-dan-lng)
2. [Kenapa perlu proyeksi](#2-kenapa-perlu-proyeksi)
3. [Koordinat dunia (0 sampai 1)](#3-koordinat-dunia-0-sampai-1)
4. [Zoom dan piksel](#4-zoom-dan-piksel)
5. [Piksel layar (container point)](#5-piksel-layar-container-point)
6. [Titik acuan (origin)](#6-titik-acuan-origin)
7. [Zoom tanpa menghitung ulang](#7-zoom-tanpa-menghitung-ulang)
8. [Heading dan arah sumbu Y](#8-heading-dan-arah-sumbu-y)

**B. WebGL**

9. [CPU dan GPU](#9-cpu-dan-gpu)
10. [Canvas dan context](#10-canvas-dan-context)
11. [Buffer: data di memori GPU](#11-buffer-data-di-memori-gpu)
12. [Shader: program kecil di GPU](#12-shader-program-kecil-di-gpu)
13. [Attribute, uniform, dan varying](#13-attribute-uniform-dan-varying)
14. [Clip space: koordinat versi GPU](#14-clip-space-koordinat-versi-gpu)
15. [Quad: setiap kendaraan adalah persegi](#15-quad-setiap-kendaraan-adalah-persegi)
16. [Instancing: satu persegi, ribuan kali](#16-instancing-satu-persegi-ribuan-kali)
17. [Texture dan warna](#17-texture-dan-warna)
18. [Draw call dan pengelompokan](#18-draw-call-dan-pengelompokan)
19. [Urutan gambar dan transparansi](#19-urutan-gambar-dan-transparansi)
20. [Context lost](#20-context-lost)
21. [Satu kendaraan dari data sampai piksel](#21-satu-kendaraan-dari-data-sampai-piksel)

---

# A. Koordinat

## 1. Lat dan lng

- **Latitude (lat):** posisi utara–selatan, dari -90° (kutub selatan) sampai 90° (kutub utara).
  Nilai 0° adalah khatulistiwa. Jakarta di -6,2°, artinya sedikit di selatan khatulistiwa.
- **Longitude (lng):** posisi barat–timur, dari -180° sampai 180°. Nilai 0° adalah Greenwich
  (London). Jakarta di 106,8°, artinya di timur.

Ukuran 1 derajat di permukaan bumi:
- **1° lat ≈ 111 km**, di mana pun.
- **1° lng ≈ 111 km × cos(lat).** Jaraknya menyempit ke arah kutub. Di Jakarta,
  cos(6,2°) ≈ 0,994, jadi hampir sama: ±110,7 km.

Perkiraan cepat yang sering dipakai: **0,00001° ≈ 1,1 meter**.

## 2. Kenapa perlu proyeksi

Bumi itu bulat, sedangkan layar datar. **Proyeksi** adalah rumus untuk "membentangkan"
permukaan bumi menjadi bidang datar.

Leaflet (dan Google Maps, OpenStreetMap) memakai **Web Mercator** (kode resminya EPSG:3857):
- garis lat dan lng menjadi garis lurus yang saling tegak lurus;
- bentuk benda kecil tetap benar (persimpangan jalan tetap siku), tapi luas daerah dekat kutub
  terlihat jauh lebih besar;
- daerah di atas ±85,05° dipotong, karena di kutub peta akan memanjang tanpa batas.

## 3. Koordinat dunia (0 sampai 1)

Hasil proyeksi di kode ini disebut **koordinat dunia** (`wx`, `wy`). Seluruh peta dunia menjadi
persegi dengan sisi **1**:

```
(0, 0) ─────────────────────── (1, 0)        wx: 0 = 180° barat, 1 = 180° timur
  │                                │          wy: 0 = 85,05° utara, 1 = 85,05° selatan
  │          (0.5, 0.5)            │
  │    lat 0, lng 0 (Atlantik)     │                      • Jakarta
  │                                │                       (0.7968, 0.5173)
(0, 1) ─────────────────────── (1, 1)
```

Rumusnya (`mercatorWorld` di `projection.js`):

```js
wx = lng / 360 + 0.5
wy = 0.5 - ln((1 + sin(lat)) / (1 - sin(lat))) / (4π)
```

Contoh nyata:

```js
mercatorWorld(-6.2146, 106.8451)   // { wx: 0.7967919444…, wy: 0.5172967262… }
mercatorWorld(0, 0)                // { wx: 0.5, wy: 0.5 }
```

Perhatikan bahwa **`wy` membesar ke arah selatan** (ke bawah). Ini sama dengan arah layar:
piksel Y bertambah ke bawah.

Koordinat dunia **dihitung sekali** setiap posisi kendaraan berubah, lalu disimpan di marker.
Nilainya tidak bergantung pada zoom.

## 4. Zoom dan piksel

Pada zoom `z`, seluruh dunia berukuran **256 × 2ᶻ piksel**. Nilai 256 adalah ukuran satu tile
peta. Untuk mendapat posisi piksel di "peta dunia raksasa":

```js
pikselDunia = wx × 256 × 2^z
```

Contoh untuk Jakarta, dan satu titik B yang berjarak ±44 m ke utara dan ±44 m ke timur
(lat -6.2142, lng 106.8455):

| Zoom | Lebar dunia (piksel) | Jakarta (piksel) | Selisih B − Jakarta (piksel) | 1 piksel ≈ |
| --- | --- | --- | --- | --- |
| 0 | 256 | (204, 132) | (0, 0), tidak terlihat bedanya | 155 km |
| 10 | 262.144 | (208.874, 135.606) | (0,3, −0,3) | 152 m |
| 15 | 8.388.608 | (6.683.975, 4.339.399) | (9,3, −9,4) | 4,7 m |
| 18 | 67.108.864 | (53.471.802, 34.715.196) | (74,6, −75,0) | 0,6 m |

- Setiap naik **1 level zoom**, semua jarak di layar menjadi **2× lebih besar**.
- Selisih Y bernilai negatif karena B ada di **utara**, yaitu ke atas.

## 5. Piksel layar (container point)

Piksel dunia di zoom tinggi berupa angka puluhan juta. Yang dibutuhkan untuk menggambar adalah
**posisi di dalam kotak peta** di layar: (0, 0) di pojok kiri atas peta, dan bertambah ke kanan
dan ke bawah. Leaflet menyebutnya **container point**:

```js
map.latLngToContainerPoint([-6.2146, 106.8451])   // misalnya { x: 412, y: 287 }
```

Saat peta digeser, container point setiap tempat berubah, sedangkan piksel dunianya tetap.

## 6. Titik acuan (origin)

Menyimpan piksel dunia seperti 53.471.802 di GPU bermasalah: GPU memakai Float32 yang hanya
teliti ±7 digit, jadi posisinya bisa meleset beberapa piksel dan kendaraan terlihat bergetar
(lihat [dasar-typed-array.md bagian 5.3](dasar-typed-array.md#53-gpu-float32-tapi-relatif-terhadap-titik-tengah)).

Solusinya: pilih satu **titik acuan (origin)**, yaitu titik tengah peta saat resident set
disusun. Lalu simpan posisi setiap kendaraan sebagai **selisih dari origin**, dalam piksel
pada zoom saat itu:

```js
// di InstanceBuffer.js (writeSpriteDynamic), dihitung dalam Float64:
x = (wx - originWx) × skalaZoom
y = (wy - originWy) × skalaZoom
```

Contoh nyata di zoom 15, dengan origin di lat -6.2150, lng 106.8440:

```
Jakarta relatif terhadap origin = (25,632, −9,376) piksel
```

Angka sekecil ini disimpan Float32 dengan sangat teliti.

Saat menggambar, GPU menghitung **posisi layar**:

```
posisiLayar = posisiRelatif × skala + letakOriginDiLayar
               (dari buffer)          (uniform u_scale)  (uniform u_offset)
```

`letakOriginDiLayar` didapat dari `map.latLngToContainerPoint(origin)` setiap frame. Saat peta
digeser, hanya angka itu yang berubah.

## 7. Zoom tanpa menghitung ulang

Kalau zoom berubah dari zoom saat buffer dibuat (`zoomUnggah`) ke zoom sekarang, semua jarak
berubah dengan faktor yang sama:

```
skala = 2^(zoomSekarang − zoomUnggah)

dari 15 ke 16    → skala 2
dari 15 ke 15,5  → skala 1,4142
```

Faktor ini dikirim sebagai satu angka (`u_scale`), jadi semua posisi kendaraan di GPU tidak
perlu diubah. Kalau zoom berubah 1 level atau lebih, resident set disusun ulang (dengan origin
dan zoom baru), supaya pemilihan kendaraan di sekitar layar dan label tetap sesuai.

## 8. Heading dan arah sumbu Y

- **Heading** dalam derajat: **0 = utara**, 90 = timur, 180 = selatan, 270 = barat, searah
  jarum jam.
- Di layar, **Y bertambah ke bawah**. Karena itu rumus putar standar langsung menghasilkan
  putaran **searah jarum jam**, sesuai dengan heading:

```js
// dari shader kendaraan
putarX = cos(h) × x − sin(h) × y
putarY = sin(h) × x + cos(h) × y
```

Contoh: ujung atas ikon berada di (0, −21) relatif terhadap pusatnya, yaitu 21 piksel ke atas.

| Heading | Ujung atas ikon menjadi | Arti |
| --- | --- | --- |
| 0° | (0, −21) | menghadap atas (utara) |
| 90° | (21, 0) | menghadap kanan (timur) |
| 180° | (0, 21) | menghadap bawah (selatan) |

Gambar ikon harus **menghadap ke atas** di file aslinya, karena heading 0 berarti utara.

---

# B. WebGL

## 9. CPU dan GPU

| | CPU (prosesor) | GPU (kartu grafis) |
| --- | --- | --- |
| Jumlah inti | sedikit (4–16) | ribuan |
| Cocok untuk | logika rumit, satu per satu | pekerjaan sederhana yang **sama**, untuk **banyak** data sekaligus |
| Di proyek ini | JavaScript: menerima data, memilih kendaraan, menyiapkan buffer | menghitung posisi layar dan warna setiap piksel untuk semua kendaraan |

Menggambar 100 ribu kendaraan adalah pekerjaan ideal untuk GPU: rumus yang sama (geser, putar,
warnai), diulang 100 ribu kali.

**WebGL** adalah cara JavaScript di browser memerintah GPU. Proyek ini memakai **WebGL 2**.

## 10. Canvas dan context

```js
const gl = canvas.getContext('webgl2')   // di WebGLContext.js
```

- `<canvas>` adalah "kertas gambar" di halaman. Layer meletakkannya di atas peta dasar.
- `gl` (*context*) adalah "remote control" GPU. Semua perintah WebGL lewat objek ini.
- Kalau browser tidak mendukung WebGL 2, `getContext` menghasilkan `null` dan layer
  melaporkan error.

## 11. Buffer: data di memori GPU

GPU punya memori sendiri dan tidak bisa membaca variabel JavaScript secara langsung. Data harus
**diunggah** dulu ke **buffer** di GPU, dan data itu **harus typed array**
(lihat [dasar-typed-array.md](dasar-typed-array.md)):

```js
gl.bufferData(gl.ARRAY_BUFFER, ukuranByte, gl.DYNAMIC_DRAW)                // pesan tempat
gl.bufferSubData(gl.ARRAY_BUFFER, posisiByte, float32Array, mulai, jumlah) // unggah sebagian
```

Mengunggah memakan waktu, jadi layer hanya mengunggah **bagian yang berubah** (`bufferSubData`
per rentang slot).

## 12. Shader: program kecil di GPU

**Shader** adalah program kecil, ditulis dalam bahasa **GLSL** (mirip C), yang dijalankan GPU
**secara paralel**. Ada dua jenis:

| Shader | Dijalankan untuk | Tugasnya | Pertanyaan yang dijawab |
| --- | --- | --- | --- |
| **Vertex shader** | setiap **titik sudut** bentuk | menghitung letak sudut itu di layar | "di mana?" |
| **Fragment shader** | setiap **piksel** yang tertutup bentuk | menghitung warna piksel itu | "warna apa?" |

Vertex shader kendaraan, disederhanakan dari `shaders.js`:

```glsl
in vec2 a_corner;     // sudut persegi: (0,0), (1,0), (0,1), (1,1)
in vec2 a_position;   // posisi kendaraan relatif terhadap origin   ┐
in vec2 a_size;       // lebar & tinggi ikon (px)                   │ per kendaraan
in float a_heading;   // derajat                                    │ (dari buffer)
in vec2 a_anchor;     // titik pusat putar ikon                     ┘
uniform vec2 u_offset;      // letak origin di layar   ┐ sama untuk semua
uniform float u_scale;      // skala zoom              │ kendaraan
uniform vec2 u_resolution;  // ukuran canvas (px)      ┘

void main() {
  vec2 local   = (a_corner - a_anchor) * a_size;               // sudut relatif pusat ikon
  vec2 rotated = putar(local, a_heading);                      // bagian 8
  vec2 pixel   = a_position * u_scale + u_offset + rotated;    // bagian 6
  gl_Position  = keClipSpace(pixel, u_resolution);             // bagian 14
}
```

Fragment shader kendaraan:

```glsl
void main() {
  vec4 texel = texture(u_texture, v_uv);   // ambil warna dari gambar ikon
  if (texel.a < 0.04) discard;             // bagian transparan: jangan digambar
  outColor = texel * warnaKendaraan;       // kalikan dengan warna (tint)
}
```

## 13. Attribute, uniform, dan varying

Ada tiga jenis masukan dan keluaran shader:

| Jenis | Di GLSL | Nilainya | Contoh |
| --- | --- | --- | --- |
| **Attribute** | `in` (vertex shader) | **berbeda** per titik sudut atau per kendaraan, diambil dari buffer | `a_position`, `a_heading`, `a_tint` |
| **Uniform** | `uniform` | **sama** untuk semua dalam satu perintah gambar, diset dari JavaScript | `u_offset`, `u_scale`, `u_resolution`, `u_time` (playback) |
| **Varying** | `out` di vertex → `in` di fragment | diteruskan dari vertex shader ke fragment shader, dan dirata-rata di antara sudut-sudutnya | `v_uv` (koordinat texture), `v_tint` (warna) |

Inilah alasan geser peta sangat murah: yang berubah hanya **uniform** (`u_offset`), bukan
**attribute** di buffer.

Hubungan dengan stride di buffer: `WebGLContext.js` memberi tahu GPU, misalnya "`a_position`
adalah 2 angka mulai dari angka ke-0 setiap slot, dan `a_heading` adalah 1 angka mulai dari
angka ke-2, dengan stride 3". Dari situ GPU tahu cara membaca buffer selang-seling
(lihat [indeks-data.md bagian 3.3](indeks-data.md#33-slot-gpu-instancebuffer-di-mana-data-gambar-kendaraan-ini)).

## 14. Clip space: koordinat versi GPU

GPU tidak mengenal piksel. Ia memakai **clip space**: **-1 sampai 1** di kedua sumbu, dengan
**Y ke atas**. Jadi piksel harus dikonversi:

```js
clipX =  (pikselX / lebarCanvas) × 2 − 1
clipY = −((pikselY / tinggiCanvas) × 2 − 1)    // dibalik, karena Y piksel ke bawah
```

Contoh untuk canvas 800 × 600:

| Piksel | Clip space | Letak |
| --- | --- | --- |
| (0, 0) | (−1, 1) | pojok kiri atas |
| (400, 300) | (0, 0) | tengah |
| (800, 600) | (1, −1) | pojok kanan bawah |
| (200, 450) | (−0,5, −0,5) | seperempat dari kiri, seperempat dari bawah |

Bentuk yang seluruhnya di luar −1…1 tidak digambar. GPU membuangnya otomatis. Shader rute
memakai trik ini: segmen yang tidak perlu digambar diletakkan di (2, 2).

## 15. Quad: setiap kendaraan adalah persegi

GPU hanya bisa menggambar **segitiga**. Persegi (*quad*) dibuat dari 2 segitiga yang memakai
4 titik sudut (*triangle strip*):

```
(0,0) ●─────● (1,0)
      │ ╲   │
      │   ╲ │
(0,1) ●─────● (1,1)
```

Keempat sudut ini disimpan **sekali** di satu buffer kecil: `[0,0, 1,0, 0,1, 1,1]`. Vertex
shader mengubahnya menjadi persegi seukuran ikon (`a_size`), diputar sesuai heading, dan
diletakkan di posisi kendaraan.

Label dan segmen rute juga berupa quad: label adalah persegi panjang seukuran teks, dan segmen
rute adalah persegi panjang tipis sepanjang garis.

## 16. Instancing: satu persegi, ribuan kali

Tanpa instancing, 100 ribu kendaraan butuh 100 ribu perintah gambar, dan itu lambat. Dengan
**instancing**, satu perintah berarti:

> "Gambar quad ini **N kali**. Untuk gambar ke-*i*, pakai data **slot ke-*i*** dari buffer
> kendaraan."

```js
gl.vertexAttribDivisor(sudut, 0)      // a_corner: ganti setiap titik sudut (4 per quad)
gl.vertexAttribDivisor(posisi, 1)     // a_position dkk.: ganti setiap 1 instance (kendaraan)
gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, jumlahKendaraan)
```

Inilah arti **slot GPU** di [indeks-data.md](indeks-data.md): slot ke-*i* = data instance
ke-*i* = kendaraan yang digambar sebagai salinan quad ke-*i*.

## 17. Texture dan warna

- **Texture** adalah gambar yang diunggah ke GPU: ikon kendaraan, lembar atlas label, atau
  penanda arah PNG.
- **Koordinat texture (uv):** (0, 0) di pojok kiri atas gambar, (1, 1) di pojok kanan bawah.
  Untuk ikon, uv sama dengan sudut quad. Untuk label, uv menunjuk ke potongan teks di atlas.
- **Tint:** warna fragment = warna texture × warna kendaraan. Putih `[1,1,1,1]` = warna asli,
  merah `[1,0,0,1]` = hanya komponen merahnya, dan alpha 0,5 = setengah transparan.
- **Premultiplied alpha:** warna disimpan sudah dikalikan alpha-nya. Ini teknis, tapi
  mencegah tepi ikon yang transparan tampil sebagai garis gelap. Karena itu warna tint juga
  dikalikan alpha di shader.
- **Mipmap:** salinan texture yang makin kecil, dibuat otomatis, supaya ikon tetap halus saat
  digambar lebih kecil dari ukuran aslinya.

## 18. Draw call dan pengelompokan

**Draw call** adalah satu perintah "gambar" ke GPU. Setiap draw call hanya bisa memakai **satu
texture**, sehingga:
- kendaraan **dikelompokkan per ikon** di buffer (slot berdampingan);
- label **dikelompokkan per lembar atlas**.

Contoh: 100 ribu kendaraan dengan 3 jenis ikon dan label di 1 lembar atlas = **3 + 1 = 4 draw
call**. Statistik `drawCalls` di `getStats()` menunjukkan jumlahnya.

## 19. Urutan gambar dan transparansi

- Yang digambar **belakangan tampil di atas**. Urutan setiap frame: rute → kendaraan → label.
- Di dalam satu draw call, instance dengan **slot lebih besar** digambar belakangan, sehingga
  tampil di atas. Karena itu picking (klik) memilih slot terbesar saat beberapa kendaraan
  bertumpuk.
- **Blending** mencampur warna yang baru digambar dengan warna di belakangnya sesuai
  transparansinya. Proyek ini memakai `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)`, pasangan untuk
  premultiplied alpha.

## 20. Context lost

Browser boleh **mencabut akses GPU** kapan saja, misalnya saat driver kartu grafis di-reset
atau terlalu banyak tab memakai GPU. Ini disebut **context lost**. Akibatnya **semua** buffer,
texture, dan shader di GPU hilang.

Layer menanganinya otomatis:
1. event `webglcontextlost`: tandai semuanya hilang dan berhenti menggambar;
2. event `webglcontextrestored`: buat ulang shader dan buffer, unggah ulang ikon dari gambar
   yang masih disimpan di memori JavaScript, lalu susun ulang resident set.

Karena itu data asli selalu disimpan di JavaScript (marker, gambar ikon, canvas atlas), dan GPU
hanya menyimpan salinannya.

## 21. Satu kendaraan dari data sampai piksel

Kendaraan VH-001 di lat -6.2146, lng 106.8451, heading 90°, zoom 15:

```
1. Proyeksi (sekali, saat posisi berubah)
   lat/lng → wx 0.79679194, wy 0.51729673                     (bagian 3)

2. Tulis ke slot GPU (saat resident set disusun atau posisi berubah)
   x = (wx − originWx) × 8.388.608 = 25,632
   y = (wy − originWy) × 8.388.608 = −9,376                   (bagian 6)
   dinamis[slot×3 … slot×3+2] = [25.632, −9.376, 90]

3. Unggah rentang slot yang berubah ke buffer GPU             (bagian 11)

4. Uniform frame ini: u_offset = letak origin di layar, misalnya (400, 300); u_scale = 1

5. Vertex shader, untuk setiap sudut quad kendaraan ini:
   pixel = (25.632, −9.376) × 1 + (400, 300) + sudutTerputar(90°)
         = sekitar (425.6, 290.6) ± setengah ukuran ikon      (bagian 8, 12)
   → clip space                                               (bagian 14)

6. Fragment shader, untuk setiap piksel di dalam quad:
   warna = texture ikon × tint; buang piksel transparan       (bagian 17)

7. Dicampur dengan isi canvas (blending), tampil di atas peta (bagian 19)
```

### Peta file

| Topik | File |
| --- | --- |
| Proyeksi lat/lng → koordinat dunia | `src/webgl/projection.js` |
| Origin, slot, stride, unggah sebagian | `src/webgl/InstanceBuffer.js` |
| Uniform per frame (`u_offset`, `u_scale`), rebuild resident set | `src/webgl/WebGLLayer.js` (`_render`, `_rebuildResident`) |
| Shader kendaraan, label, rute | `src/webgl/shaders.js` |
| Context, buffer, attribute, instancing, texture, blending | `src/webgl/WebGLContext.js` |

---

| ← Sebelumnya | Berikutnya → |
| --- | --- |
| [3. Dasar-dasar: byte, angka, dan typed array](dasar-typed-array.md) | [5. Indeks data](indeks-data.md) |
