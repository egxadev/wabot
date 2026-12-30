# Dokumentasi Lengkap: Shopee Affiliate → Threads Autopilot

Dokumen ini menjelaskan secara menyeluruh fitur **Shopee Affiliate → Threads Autopilot** pada WhatsApp AI Assistant: mulai dari rincian setiap fitur teknisnya, kegunaan bisnis/algoritmanya, **3 contoh skenario penggunaan lengkap dari awal sampai tayang**, hingga referensi seluruh perintah dan konfigurasi.

---

## Daftar Isi

1. [Gambaran Umum](#1-gambaran-umum)
2. [Rincian Fitur yang Tersedia](#2-rincian-fitur-yang-tersedia)
3. [Kegunaan & Manfaat Utama](#3-kegunaan--manfaat-utama)
4. [3 Contoh Penggunaan Lengkap (Step-by-Step)](#4-3-contoh-penggunaan-lengkap-step-by-step)
   - [Contoh 1: Paste Link / Screenshot dari Aplikasi Shopee → Review & Tayang dalam 10 Detik](#contoh-1-paste-link--screenshot-dari-aplikasi-shopee--review--tayang-dalam-10-detik)
   - [Contoh 2: Mengisi Stok Produk & Menjalankan Mesin Full Autopilot 3x Sehari](#contoh-2-mengisi-stok-produk--menjalankan-mesin-full-autopilot-3x-sehari)
   - [Contoh 3: Selingan Konten Edukasi Organik, Affiliate Non-Shopee, & Optimasi Insights](#contoh-3-selingan-konten-edukasi-organik-affiliate-non-shopee--optimasi-insights)
5. [Konfigurasi Environment (`.env`)](#5-konfigurasi-environment-env)
6. [Referensi Lengkap Perintah & Tombol Interaktif](#6-referensi-lengkap-perintah--tombol-interaktif)
7. [Troubleshooting](#7-troubleshooting)

---

## 1. Gambaran Umum

Fitur ini mengubah WhatsApp Anda menjadi **pusat kendali dan mesin posting otomatis untuk akun Threads Affiliate** menggunakan **Official Meta Threads Graph API (`v1.0`)** dan pesan tombol interaktif **GOWA (`POST /send/interactive`)**.

Fokus utamanya adalah memangkas pekerjaan manual *affiliator* — mulai dari mencatat link produk, memikirkan sudut pandang (*hook*) tulisan agar tidak kaku seperti iklan, memisahkan link dari post utama supaya jangkauan (*reach*) tidak ditahan algoritma, hingga menyematkan link affiliate di kolom balasan (*reply*) secara otomatis.

---

## 2. Rincian Fitur yang Tersedia

### 1. Deteksi Otomatis Link & Screenshot Shopee (*Zero-Command Paste*)
- Mengenali URL Shopee (`s.shopee.co.id`, `shp.ee`, `id.shp.ee`, `shopee.co.id`) yang di-*paste* langsung ke Personal Chat tanpa perlu mengetik `/command` apa pun.
- **Multimodal Vision:** Mendukung pengiriman **screenshot halaman produk Shopee** dengan *caption* link affiliate. Gemini membaca gambar tersebut (nama barang, fitur, harga), menyimpannya ke database stok, dan langsung menyusun draf post Threads dalam **1 kali proses**.

### 2. Manajemen Stok Produk Anti-Duplikat & Giliran Rotasi
- Menyimpan stok produk di tabel SQLite `affiliate_products` (terisolasi per `chat_id`).
- **Upsert berdasarkan URL:** Jika Anda mengirim link affiliate yang sama dua kali, sistem memperbarui info produk yang sudah ada (tidak membuat duplikat di stok).
- **Rotasi Giliran Adil (*Least-Recently-Curated*):** Saat membuat konten otomatis tanpa menunjuk produk tertentu, bot selalu memilih produk yang belum pernah atau paling lama belum diposting.

### 3. Lima Formula Sudut Pandang (*Anti-Spam Hook Rotation*)
Setiap produk di database memiliki penghitung `post_count`. Setiap kali produk tersebut kembali mendapat giliran tayang, AI otomatis mengganti formula *hook* secara berurutan agar akun tidak pernah terlihat mengulang konten:
1. **Masalah Relatable (*Pain Point*):** Membuka dari keluhan keseharian yang akrab dialami pembaca, lalu menceritakan solusi praktisnya.
2. **Review Jujur Pemakaian:** Menceritakan kelebihan yang paling terasa ditambah 1 ekspektasi realistis agar dipercaya pembaca.
3. **Before vs After Upgrade Kecil:** Membandingkan kondisi aktivitas sebelum vs sesudah memakai barang tersebut.
4. **Tips Anti Salah Beli:** Memberikan 2–3 tips memilih barang di kategori tersebut sebelum merekomendasikan produknya.
5. **Racun Budget Worth It:** Menyoroti nilai fungsi barang dibanding harganya (*value for money*).

### 4. Proteksi Algoritma Threads & Pemecah 500 Karakter
- **Auto-Strip Link di Post Utama:** Kode TypeScript memaksa seluruh utas utama bersih dari URL keluar. Link affiliate hanya diletakkan di teks balasan komentar (`affiliate_reply_text`) secara deterministik agar bebas salah ketik/halusinasi AI.
- **Auto-Splitter ≤ 500 Karakter:** Memotong teks otomatis pada batas paragraf/kalimat bila melebihi batas resmi 500 karakter Meta Threads API, lalu menerbitkannya secara berantai (*thread chaining* via `reply_to_id`).

### 5. Tiga Mode Penjadwalan Otomatis (`THREADS_SCHEDULE_HOURS`)
Mendukung banyak jam tayang dalam sehari (default: **`08:00`, `13:00`, dan `20:00`**):
- **`/threads auto` (*Full Autopilot*):** Bot otomatis membuat konten dari giliran stok produk dan **langsung menayangkannya ke Threads** pada jam-jam tersebut tanpa perlu ditunggu, lalu mengirimkan kartu laporan ke WhatsApp.
- **`/threads review` (*Auto-Draft Review*):** Pada jam jadwal, bot membuat draf dan mengirim kartu review ke WhatsApp terlebih dahulu (baru tayang bila Anda klik **Approve**).
- **`/threads off`:** Mematikan penjadwalan otomatis.

### 6. Hybrid Auto-Link di Komentar (`Views` ATAU `Batas Waktu`)
Cron latar belakang mengecek post yang sudah tayang setiap **15 menit** (`*/15 * * * *`) dan otomatis membalas post tersebut dengan link affiliate segera setelah salah satu syarat ini terpenuhi:
1. Post mencapai target **`views >= THREADS_AUTO_LINK_MIN_VIEWS`** (default: `50` views), **ATAU**
2. Post sudah tayang selama **`THREADS_AUTO_LINK_MAX_WAIT_MINUTES`** (default: `30` menit).

Tersedia juga tombol manual **`💬 Kirim Link`** di WhatsApp bila Anda ingin langsung menembakkan link detik itu juga tanpa menunggu.

### 7. Kartu Tombol Interaktif WhatsApp & Mode Revisi Percakapan
- Menggunakan tombol `quick_reply` GOWA (`POST /send/interactive`, maksimal 3 tombol ringkas per kartu agar kompatibel penuh di HP Android/iOS, dengan *fallback* teks otomatis bila gateway gagal).
- **Revisi Tanpa Command:** Tap tombol **`✏️ Revisi`**, lalu cukup balas dengan kalimat percakapan biasa (contoh: *"bikin lebih pendek 1 paragraf aja dan pakai bahasa gue-elo"*) — AI langsung merombak draf dan mengirim kartu tombol baru.

### 8. Real-Time Insights & Performance Feedback Loop
- Menarik data `views`, `likes`, `replies`, dan `reposts` langsung dari Meta Threads API lewat tombol **`📊 Cek Insights`** atau `/threads insights`.
- **Feedback Loop Otomatis:** AI selalu menyertakan 3 post tayang dengan `views` tertinggi di akun Anda sebagai contoh gaya *hook* saat menyusun draf baru.

---

## 3. Kegunaan & Manfaat Utama

| Masalah Umum Affiliator di Threads | Bagaimana Fitur Ini Menyelesaikannya |
| :--- | :--- |
| **Post sepi (*shadow-throttled*) karena menaruh link Shopee langsung di post utama.** | Post utama dijamin **100% bebas link** sehingga mendapat distribusi organik penuh di 15–30 menit pertama sebelum link masuk ke komentar. |
| **Di akun baru, menunggu target *views* tinggi membuat link affiliate gagal terkirim.** | Mekanisme **Hybrid Auto-Link** menjamin setelah maksimal 30 menit link tetap otomatis terpasang di komentar walau *views* masih sedikit — **tidak ada post yang sia-sia tanpa link**. |
| **Kehabisan ide kata-kata atau tulisan AI terdengar kaku seperti brosur iklan.** | Prompt dikhususkan untuk gaya cerita *"racun jujur"* khas pengguna Threads Indonesia (1–2 utas pendek) dengan 5 rotasi sudut pandang berbeda. |
| **Sulit konsisten posting 3x sehari saat sedang kerja/sibuk.** | Mode **`/threads auto`** menjalankan publikasi pagi, siang, dan malam secara mandiri dari tabungan stok produk Anda. |
| **Ribet mengetik format command panjang di layar HP.** | Cukup *Share / Copy-Paste* dari aplikasi Shopee langsung ke ruang chat WhatsApp tanpa format khusus. |
| **Risiko akun *banned* jika memakai bot *scraper* tidak resmi.** | Memakai **Official Meta Threads Graph API** resmi dengan OAuth Bearer Token. |

---

## 4. 3 Contoh Penggunaan Lengkap (Step-by-Step)

### Contoh 1: Paste Link / Screenshot dari Aplikasi Shopee → Review & Tayang dalam 10 Detik

**Situasi:** Anda sedang membuka aplikasi Shopee di HP, menemukan produk menarik (*Lampu Monitor Baseus*), dan ingin langsung mem-postingnya ke Threads dengan sedikit penyesuaian gaya bahasa.

1. **Di Aplikasi Shopee:** Buka halaman produk $\rightarrow$ tap tombol **Share (Bagikan)** $\rightarrow$ pilih **Salin Info** atau **Salin Tautan** *(Anda juga boleh mengambil screenshot halaman produk tersebut lalu menempelkan link Shopee di caption foto)*.
2. **Kirim langsung ke Chat Pribadi Bot WhatsApp (tanpa command):**
   ```text
   Cek Baseus I-Wok Screenbar Lampu Monitor LED Anti Silau Rp329.000 di Shopee! https://s.shopee.co.id/7fK9xYz123
   ```
3. **Respons Bot di WhatsApp (Kartu Interaktif):**
   Bot otomatis mengekstrak info produk, menyimpannya ke stok `#1`, dan memunculkan kartu tombol:
   ```text
   🛍️ Draft Shopee #1

   🛍️ Produk: Baseus I-Wok Screenbar Lampu Monitor

   Post Utama (214/500)
   Banyak yang ngira mata cepat pedih pas kerja malam itu gara-gara layar monitornya, padahal seringnya karena lampu kamar mantul ke layar. Sejak pasang screenbar di atas monitor, meja terang rata tapi layar bebas silau.

   🔗 Reply Link Shopee (auto-reply saat ≥50 views / maks 30 mnt):
   Buat yang nyari lampu monitor Baseus yang gue pakai, cek di sini ya:
   https://s.shopee.co.id/7fK9xYz123

   [ ✅ Approve ]  [ ✏️ Revisi ]  [ ❌ Reject ]
   ```
4. **Melakukan Revisi Singkat (Opsional):**
   - Anda tap tombol **`✏️ Revisi`**.
   - Bot membalas: *"✏️ Mode Revisi Draft #1 — Balas langsung dengan catatan revisi, atau ketik `batal`."*
   - Anda membalas biasa:
     ```text
     Tambahkan info kalau lampunya punya 3 mode warna hangat sampai putih dan nggak makan tempat di meja sempit.
     ```
   - Bot mengirim ulang kartu **`✏️ Hasil Revisi Draft #1`** dengan teks yang sudah diperbarui.
5. **Menayangkan ke Threads:**
   - Anda tap tombol **`✅ Approve`**.
   - Utas utama langsung tayang di akun Threads Anda, dan bot mengirim kartu konfirmasi lengkap dengan link postingan Threads serta tombol **`📊 Cek Insights`** dan **`💬 Kirim Link`**.
   - Begitu post mencapai 50 *views* (atau setelah 30 menit), bot otomatis membalas post tersebut dengan link Shopee Anda dan memberi notifikasi di WhatsApp.

---

### Contoh 2: Mengisi Stok Produk & Menjalankan Mesin Full Autopilot 3x Sehari

**Situasi:** Anda ingin membangun akun kurasi *Gadget & Desk Setup WFH* yang aktif mem-posting otomatis setiap pagi (`08:00`), siang (`13:00`), dan malam (`20:00`) meskipun Anda sedang bekerja atau tidur.

1. **Set Karakter/Persona Akun di Memori Bot (Cukup Sekali di Awal):**
   Kirim chat biasa ke bot:
   ```text
   Ingat niche_threads saya adalah racun Desk Setup & Gadget WFH harga masuk akal, gaya bahasanya santai kayak teman kerja, jujur, dan nggak lebay.
   ```
2. **Tabung Beberapa Produk ke Stok Katalog (`/produk`):**
   Kirim beberapa baris `/produk` dengan teks bebas + link Shopee (tidak perlu tanda pemisah `|`):
   ```text
   /produk Stand Laptop Aluminium lipat kokoh anti pegal leher 80 ribuan https://s.shopee.co.id/stand-111
   ```
   ```text
   /produk Mouse Wireless Logitech M331 silent click nggak berisik pas kerja malam 200rb https://s.shopee.co.id/mouse-222
   ```
   ```text
   /produk Kipas meja portable Jisulife baterai tahan 15 jam angin adem https://s.shopee.co.id/kipas-333
   ```
   ```text
   /produk Kabel organizer velcro meja kerja biar kabel charger rapi 15 ribuan https://s.shopee.co.id/velcro-444
   ```
   *(Cek daftar stok kapan saja dengan mengetik `/produk`).*
3. **Nyalakan Mode Full Autopilot:**
   ```text
   /threads auto
   ```
   Bot mengonfirmasi:
   ```text
   🤖 Threads Full Autopilot AKTIF
   • Jam tayang otomatis: 08:00, 13:00, 20:00
   • Stok produk Shopee saat ini: 5 produk
   • Link Shopee: Auto-reply di komentar saat ≥50 views atau 30 menit
   ```
4. **Apa yang Terjadi Secara Otomatis Setiap Hari:**
   - **Jam 08:00:** Bot mengambil Produk #1 (*Stand Laptop*), menulis post dengan *Angle 1 (Masalah Leher Pegal WFH)*, langsung mem-publish ke Threads, mengirim laporan ke WA Anda, lalu menyematkan link Shopee di komentar saat 50 *views* / 30 menit tercapai.
   - **Jam 13:00:** Bot lanjut mengambil Produk #2 (*Mouse Silent Click*) dan mem-postingnya otomatis.
   - **Jam 20:00:** Bot lanjut ke Produk #3 (*Kipas Jisulife*).
   - Ketika seluruh 5 produk sudah tayang 1x dan kembali ke giliran Produk #1 di hari berikutnya, penghitung `post_count` otomatis memindahkan penulisan *Stand Laptop* ke *Angle 2 (Review Jujur Pemakaian)* — sehingga isinya benar-benar baru!
   - Jika suatu minggu Anda ingin memeriksa draf dulu sebelum tayang, cukup ketik `/threads review` (atau `/threads off` untuk libur posting).

---

### Contoh 3: Selingan Konten Edukasi Organik, Affiliate Non-Shopee, & Optimasi Insights

**Situasi:** Agar akun Threads cepat mendapat *followers* baru dan dipercaya pembaca, Anda ingin menyelingi postingan produk Shopee dengan **utas tips murni (tanpa jualan)** atau mempromosikan **produk digital / platform affiliate lain** (misalnya Lynk.id, Tokopedia, atau SaaS), lalu mengecek performanya.

1. **Membuat Konten Edukasi Murni (Tanpa Link Jualan) untuk Memancing Followers:**
   Kirim perintah topik bebas:
   ```text
   /threads buat 4 kebiasaan kecil pas WFH yang bikin kerjaan beres lebih cepat sebelum jam 4 sore
   ```
   - Karena ini topik umum yang tidak terkait produk di stok, AI meriset dan menyusun utas tips murni (*tanpa reply affiliate*).
   - Kartu review muncul di WA $\rightarrow$ tap **`✅ Approve`** untuk menayangkannya sebagai konten peningkat *engagement* organik.
2. **Menyimpan Produk Affiliate Non-Shopee (Lynk.id / Tokopedia / Gumroad / SaaS):**
   Gunakan `/produk` dengan link `https://` platform mana pun:
   ```text
   /produk Template Notion Finance & Habit Tracker lengkap buat freelancer harga 49rb https://lynk.id/akunanda/notion-tracker
   ```
   Lalu ketik `/threads post` jika ingin langsung menayangkan giliran produk tersebut detik itu juga tanpa menunggu jadwal.
3. **Mengecek Performa & Memperkuat AI Feedback Loop:**
   - Keesokan harinya, ketik:
     ```text
     /threads tayang
     ```
     untuk melihat ringkasan 8 post terakhir, atau tap tombol **`📊 Cek Insights`** (bisa juga lewat chat suara/teks: *"Cek berapa views postingan Threads terakhirku"*).
   - Bot menampilkan kartu metrik terbaru:
     ```text
     📊 Insights Post #4
     Konten: 4 Kebiasaan Kecil WFH
     • 👀 Views: 2.480
     • ❤️ Likes: 94
     • 💬 Replies: 17
     • 🔁 Reposts: 11
     ```
   - Angka `2.480 views` ini otomatis tersimpan di SQLite dan masuk ke daftar **Top 3 Post Terbaik**, sehingga draf-draf *affiliate* Anda berikutnya otomatis meniru gaya kalimat pembuka (*hook*) dari post yang tembus ribuan *views* tersebut.

---

## 5. Konfigurasi Environment (`.env`)

| Variabel | Wajib | Default | Penjelasan |
| :--- | :---: | :---: | :--- |
| `THREADS_USER_ID` | **Ya** | `""` | ID numerik akun Meta Threads Anda (contoh: `29767497249544105`). |
| `THREADS_ACCESS_TOKEN` | **Ya** | `""` | Long-Lived OAuth User Token Meta Threads (berlaku 60 hari; membutuhkan izin `threads_basic`, `threads_content_publish`, `threads_manage_insights`). |
| `THREADS_AUTO_LINK_MIN_VIEWS` | Tidak | `50` | Ambang `views` untuk memicu pengiriman komentar link affiliate lebih cepat. Set ke `0` bila ingin link selalu langsung dikirim saat post utama terbit. |
| `THREADS_AUTO_LINK_MAX_WAIT_MINUTES` | Tidak | `30` | Batas tunggu maksimal (menit) sebelum komentar link affiliate tetap dikirim otomatis meskipun `views` belum mencapai `THREADS_AUTO_LINK_MIN_VIEWS`. |
| `THREADS_SCHEDULE_HOURS` | Tidak | `8,13,20` | Jam-jam eksekusi jadwal otomatis harian (`0`–`23` dipisah koma, mengikuti `TIMEZONE` di `.env`). |
| `THREADS_API_BASE_URL` | Tidak | `https://graph.threads.net/v1.0` | Base URL resmi Meta Threads Graph API. |

---

## 6. Referensi Lengkap Perintah & Tombol Interaktif

### A. Perintah WhatsApp (`/command`)

| Perintah | Kegunaan |
| :--- | :--- |
| *(Paste link Shopee langsung)* | Otomatis simpan produk ke stok & kirim kartu review draf Threads. |
| `/threads` (alias `/kurasi`) | Membuka kartu kontrol (`🚀 Post Otomatis 1x`, `✨ Buat Draft`, `📦 Stok Produk`). |
| `/threads auto` | Mengaktifkan **Full Autopilot** (otomatis buat & *publish* pada jam `THREADS_SCHEDULE_HOURS`). |
| `/threads review` | Mengaktifkan jadwal otomatis mode review (kirim kartu draf ke WA dulu pada jam jadwal). |
| `/threads off` | Mematikan jadwal otomatis Threads. |
| `/threads post [topik]` | Membuat & langsung mem-publish 1 konten ke Threads sekarang juga tanpa review. |
| `/threads buat [topik]` | Membuat 1 draf konten (dari giliran stok atau topik khusus) dan mengirim kartu review. |
| `/threads draft [id]` | Menampilkan ulang kartu review untuk draf *pending* terakhir (atau `#id` tertentu). |
| `/threads approve <id> [now]` | Mem-publish draf `#id` lewat teks (tambahkan `now` jika ingin link langsung ikut tayang). |
| `/threads revisi <id> <catatan>` | Merevisi draf `#id` lewat perintah teks langsung. |
| `/threads reject <id>` | Membatalkan draf `#id`. |
| `/threads insights [id]` | Mengambil & memperbarui metrik `views`, `likes`, `replies`, `reposts` dari Threads API. |
| `/threads tayang` | Menampilkan daftar 8 post terakhir yang sudah tayang beserta ringkasan metriknya. |
| `/produk` (alias `/shopee`, `/affiliate`) | Menampilkan seluruh stok produk affiliate beserta penghitung berapa kali sudah diposting. |
| `/produk <teks bebas + URL>` | Menambahkan/memperbarui produk ke stok tanpa langsung membuat draf post. |
| `/produk hapus <id>` | Menghapus produk nomor `#id` dari stok. |
| `/status` | Melihat status aktif seluruh jadwal otomatis bot di chat saat ini. |

### B. Contoh Perintah Chat Natural & Voice Note
Anda juga dapat berbicara bebas lewat teks atau rekaman suara (*Voice Note*):
- *"Simpan produk affiliate lampu belajar Philips link https://s.shopee.co.id/xxxx keunggulannya terang hemat listrik 150 ribuan."*
- *"Lihat stok produk affiliate yang sudah tersimpan."*
- *"Langsung postingkan 1 konten Shopee ke Threads sekarang."*
- *"Buatkan draf Threads tentang meja kerja minimalis."*
- *"Berapa views postingan Threads terakhirku?"*

---

## 7. Troubleshooting

1. **Di HP tombol muncul normal, tetapi di WhatsApp Web tertulis *"This message couldn't load. Open the message on your phone to view it."*:**
   - Wajar untuk fitur eksperimental GOWA `/send/interactive` karena WhatsApp Web belum merender tombol `nativeFlowMessage` dari akun non-WABA. Buka dari HP untuk menekan tombol, atau ketik `/threads approve <id>` jika sedang bekerja dari WhatsApp Web di laptop.
2. **Gagal publish dengan kode `190` / `Invalid OAuth access token`:**
   - Token Threads Anda sudah kedaluwarsa (misalnya memakai token 1 jam dari Graph API Explorer). Ambil token berumur **60 hari** dari **Meta App Dashboard $\rightarrow$ Use cases $\rightarrow$ Customize (*Access the Threads API*) $\rightarrow$ Settings $\rightarrow$ User Token Generator**, simpan ke `THREADS_ACCESS_TOKEN` di `.env`, lalu restart bot.
3. **Jadwal `/threads auto` sudah aktif tetapi pada jam jadwal hanya mengirim draf (tidak langsung tayang):**
   - Pastikan minimal sudah ada **1 produk** di `/produk` dan kedua variabel `THREADS_USER_ID` serta `THREADS_ACCESS_TOKEN` sudah terisi benar di `.env`. Jika stok produk kosong atau token belum diisi, sistem pengaman otomatis menurunkan mode ke pengiriman draf review.
