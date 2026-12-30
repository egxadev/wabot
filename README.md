# WhatsApp AI Assistant (GOWA + Google Gemini)

Asisten AI pribadi & grup di WhatsApp berbasis **TypeScript / Node.js 22**, ditenagai oleh **[go-whatsapp-web-multidevice (GOWA)](https://github.com/aldinokemal/go-whatsapp-web-multidevice)** dan **Google Gemini (`@google/genai`)**.

Dirancang ringan untuk berjalan stabil 24/7 di VPS maupun mini-server seperti **Armbian / Raspberry Pi** menggunakan **Hono**, **SQLite (`better-sqlite3` WAL mode)**, dan **`node-cron`**.

---

## Daftar Isi

1. [Fitur Utama](#fitur-utama)
2. [Prasyarat](#prasyarat)
3. [Instalasi & Setup](#instalasi--setup)
4. [Konfigurasi Environment (`.env`)](#konfigurasi-environment-env)
5. [Konfigurasi Webhook GOWA & Reverse Proxy](#konfigurasi-webhook-gowa--reverse-proxy)
6. [Menjalankan di Produksi (PM2)](#menjalankan-di-produksi-pm2)
7. [Cara Penggunaan](#cara-penggunaan)
   - [Personal Chat vs Group Chat](#1-personal-chat-vs-group-chat)
   - [Daftar Perintah Cepat (`/command`)](#2-daftar-perintah-cepat-command)
   - [Fitur Interaktif (Reaction, Poll, Edit, Unsend)](#3-fitur-interaktif-reaction-poll-edit-unsend)
   - [Multimodal (Foto Struk, Voice Note, PDF, Grafik, CSV)](#4-multimodal-foto-struk-voice-note-pdf-grafik-csv)
   - [Contoh Chat Bahasa Natural](#5-contoh-chat-bahasa-natural)
8. [Jadwal Otomatis (Scheduler)](#jadwal-otomatis-scheduler)
9. [Pengujian & Troubleshooting](#pengujian--troubleshooting)

---

## Fitur Utama

### 1. Personal Chat & Group Chat dengan Isolasi Data
- **Personal Chat (`@s.whatsapp.net`):** Merespons langsung semua pesan teks, foto, voice note, dan PDF tanpa perlu prefix.
- **Group Chat (`@g.us`):** Hanya aktif saat dipanggil melalui command `/...`, prefix `BOT_PREFIX` (default `!ai`), `@mention` nomor bot, atau *reply* langsung ke pesan bot.
- **Isolasi Per Chat:** Seluruh catatan keuangan, tagihan, memori, pengingat, poll, dan langganan jadwal terpisah secara ketat berdasarkan `chat_id`.

### 2. Pengalaman Interaktif Native WhatsApp (GOWA v10)
- **Read Receipt & Native Typing Indicator:** Otomatis menandai pesan terbaca (`✓✓`) dan mengaktifkan indikator *sedang mengetik...* native WhatsApp (`POST /send/presence` + `POST /send/chat-presence` dengan routing otomatis ke `@lid` untuk personal & `@g.us` untuk grup).
- **1-Tap Reaction Shortcuts (`message.reaction`):**
  - React `✅` pada pengingat/daftar tagihan → tandai tagihan **lunas**, majukan tanggal jatuh tempo berikutnya (bila berulang), dan otomatis catat sebagai pengeluaran.
  - React `❌` pada balasan transaksi, tagihan, pengingat, atau pesan terjadwal → langsung **undo / batalkan** data tersebut.
  - React `⏰` pada notifikasi pengingat yang baru berbunyi → **snooze 15 menit**.
- **Sinkronisasi Edit & Tarik Pesan (`message.edited` & `message.revoked`):**
  - **Edit pesan typo di WA:** Bot otomatis membatalkan efek data dari pesan sebelum diedit, memproses ulang teks baru, dan memperbarui balasan bot.
  - **Hapus pesan (*Delete for Everyone*):** Bot otomatis membatalkan transaksi/tagihan/pengingat dari pesan tersebut dan ikut menarik (*revoke*) balasan bot.
- **Native WhatsApp Poll (`POST /send/poll`):**
  - `/menu` — Menu Cepat interaktif 1-tap tanpa mengetik perintah.
  - **Poll Konfirmasi 1-Tap (*Safety Gate*)** — Pengaman wajib sebelum menghapus transaksi (`/reset`) atau mengirim pesan keluar ke kontak lain.
  - `/poll` & `/hasilpoll` — Buat voting grup dan lihat rekap suara beserta daftar pemilihnya.

### 3. Multimodal Input & Output
- **Foto Struk / Nota / Bukti Transfer:** Ekstrak nominal, merchant, kategori, dan tanggal secara otomatis ke pencatatan keuangan (atau hitung *split bill* di grup).
- **Voice Note Masuk:** Kirim perintah atau pertanyaan lewat rekaman suara langsung ke bot.
- **Dokumen PDF:** Baca invoice atau tagihan PDF dan simpan ke daftar tagihan/transaksi.
- **Balasan Voice Note PTT (Gemini TTS):** Minta bot menjawab dengan suara bahasa Indonesia (`/suara` atau lewat chat natural).
- **Grafik Visual PNG (`/chart`):** Render grafik harga BTC/USDT + EMA20 atau grafik doughnut pengeluaran per kategori langsung ke chat.
- **Export CSV Excel-Safe (`/export`):** Unduh laporan transaksi periode tertentu dalam format `.csv` yang aman dibuka di Excel/Spreadsheet.

### 4. Keuangan, Tagihan, Pengingat Dinamis & Memori Jangka Panjang
- **Pencatatan Pemasukan & Pengeluaran:** Bahasa natural maupun `/catat` (mendukung format `25rb`, `50k`, `1.5jt`), rekap harian/mingguan/bulanan (`/rekap`), dan **Laporan Otomatis Jam 23:00**.
- **Pengingat Tagihan Pembayaran:** Mendukung tagihan sekali bayar maupun berulang (`weekly`, `monthly`, `yearly`) dengan pengingat H-N sebelum jatuh tempo.
- **Pengingat Dinamis 1-Menitan (`/ingatkan`):** Buat pengingat relatif (*"20 menit lagi matikan kompor"*) atau jadwal spesifik/berulang (`daily`, `weekly`, `monthly`).
- **Long-Term Memory (`/memori`):** Simpan fakta penting seperti target budget bulanan, tanggal gajian, atau gaya trading per chat (otomatis dijadikan konteks percakapan & evaluasi laporan keuangan malam).

### 5. Crypto Market Intelligence & Google Search Real-Time
- **Analisa Teknikal BTC Otomatis Tiap 3 Jam (`/btc`):** Mengambil candle multi-timeframe (`1h` & `4h`) dari Binance (dengan fallback otomatis ke CoinGecko), menghitung **EMA20, EMA50, RSI-14, Support/Resistance**, lalu menyusun analisa ringkas via Gemini.
- **Crypto Price Alert (`/alert`):** Pantau harga spot `BTC`, `ETH`, `SOL`, `BNB`, `XRP`, `DOGE`, dll. setiap 5 menit dan kirim notifikasi saat harga menembus batas atas/bawah USD.
- **Pencarian Web Real-Time (`/cari`):** Menggunakan **Gemini Google Search Grounding** lengkap dengan tautan sumber berita/referensi terkini.

### 6. Kolaborasi Grup & Sekretaris Pribadi
- **Rangkuman Obrolan Grup (`/rangkum [jam]`):** Mengarsipkan percakapan grup secara pasif di SQLite lalu merangkum topik utama, keputusan penting, dan *action items*.
- **Daftar Anggota & Auto-`@mention` (`/anggota`):** Membaca daftar anggota grup dari GOWA sehingga AI dapat men-tag anggota (`@628...`) secara nyata saat pembagian tugas atau *split bill*.
- **Sekretaris Pribadi (Khusus Personal Chat):** Cari nomor dari buku kontak WhatsApp (`/kontak`) dan kirim atau jadwalkan pesan ke orang lain (`/jadwalpesan`) dengan persetujuan Poll 1-tap.

### 7. Shopee Affiliate → Threads Autopilot
- **Zero-Command Paste Link / Screenshot Shopee:** Kirim teks *Share* atau *screenshot* produk beserta link `s.shopee.co.id/...` langsung ke chat untuk otomatis menyimpan stok produk & membuat kartu review interaktif (`POST /send/interactive`).
- **Full Autopilot Multi-Jadwal (`/threads auto`):** Publikasi otomatis beberapa kali sehari (`THREADS_SCHEDULE_HOURS`, default `08:00, 13:00, 20:00`) dengan rotasi produk adil dan 5 variasi sudut pandang (*hook angle*) anti-spam.
- **Hybrid Auto-Link Bebas Penalti Reach:** Utas utama tayang 100% tanpa link keluar, lalu komentar berisi link Shopee disematkan otomatis saat mencapai target `views` atau batas tunggu `30 menit`. Panduan lengkap tersedia di **[docs/threads-curator.md](docs/threads-curator.md)**.

---

## Prasyarat

1. **Node.js `>= 22.0.0`** dan **`pnpm`** (`corepack enable && corepack prepare pnpm@latest --activate`).
2. **Build tools standar** (khusus Linux/Armbian untuk kompilasi native `better-sqlite3` bila prebuilt binary tidak tersedia):
   ```bash
   sudo apt update && sudo apt install -y build-essential python3
   ```
3. **Instance GOWA (`go-whatsapp-web-multidevice`)** yang sudah aktif, memiliki `Basic Auth`, dan memiliki minimal 1 device WhatsApp yang sudah tertaut (*logged in*).
4. **Google Gemini API Key** (dari Google AI Studio / Vertex AI).
5. *(Opsional namun disarankan)* Paket **`ffmpeg`** terpasang di host/container tempat **GOWA** berjalan agar balasan `/suara` tampil sebagai gelombang **Voice Note (PTT)** asli (bila belum ada `ffmpeg`, bot otomatis melakukan fallback mengirim file audio biasa).

---

## Instalasi & Setup

1. **Clone repository & masuk ke direktori project:**
   ```bash
   git clone <url-repo-anda> wabot
   cd wabot
   ```

2. **Install dependencies:**
   ```bash
   pnpm install
   ```
   > **Catatan Native Module (`better-sqlite3`):**
   > Jika muncul error `Could not locate the bindings file` atau `ERR_PNPM_IGNORED_BUILDS` saat dijalankan di server Linux/Armbian, izinkan dan rebuild binding native-nya:
   > ```bash
   > pnpm approve-builds
   > pnpm rebuild better-sqlite3
   > ```

3. **Salin file konfigurasi `.env`:**
   ```bash
   cp .env.example .env
   nano .env
   ```

4. **Build project TypeScript:**
   ```bash
   pnpm run build
   ```

5. **Uji jalankan secara langsung:**
   ```bash
   pnpm start
   ```
   Pastikan muncul log:
   ```text
   [scheduler] Started (timezone=Asia/Jakarta, billReminderHour=9)
   [server] WhatsApp AI Assistant listening on http://localhost:3000
   ```
   Cek endpoint health dari terminal lain:
   ```bash
   curl http://127.0.0.1:3000/health
   ```

---

## Konfigurasi Environment (`.env`)

| Variabel | Wajib | Default | Penjelasan |
| --- | :---: | --- | --- |
| `PORT` | Tidak | `3000` | Port HTTP server lokal bot (mis. `3000` atau `8080`). |
| `TIMEZONE` | Tidak | `Asia/Jakarta` | Zona waktu IANA valid (`Asia/Jakarta`, `Asia/Makassar`, `Asia/Jayapura`). |
| `DB_PATH` | Tidak | `./data/assistant.db` | Lokasi file database SQLite lokal. |
| `WAPI_BASE_URL` | **Ya** | — | URL instance GOWA Anda (contoh: `https://wapi.domainanda.id` atau `http://127.0.0.1:8090`). |
| `WAPI_USERNAME` | **Ya** | — | Username `APP_BASIC_AUTH` pada GOWA. |
| `WAPI_PASSWORD` | **Ya** | — | Password `APP_BASIC_AUTH` pada GOWA. |
| `WAPI_DEVICE_ID` | **Ya** | — | UUID device GOWA untuk header `X-Device-Id`. |
| `WAPI_WEBHOOK_SECRET` | Disarankan | `""` | Secret HMAC-SHA256; **harus sama persis** dengan `WHATSAPP_WEBHOOK_SECRET` di GOWA. |
| `BOT_PHONE` | Disarankan | `""` | Nomor WA bot diawali kode negara tanpa `+` (mis. `62877xxxx`) untuk akurasi deteksi `@mention` di grup. |
| `BOT_PREFIX` | Tidak | `!ai` | Prefix pemicu bot di grup (selain `/command`, `@mention`, dan reply). |
| `DEFAULT_CHAT_ID` | Disarankan | `""` | JID chat utama yang otomatis berlangganan semua jadwal saat startup (mis. `62895xxxx@s.whatsapp.net` atau `120363xxxx@g.us`). |
| `ALLOWED_CHATS` | Tidak | `""` | Whitelist JID dipisah koma jika ingin membatasi bot hanya pada chat/grup tertentu. Kosongkan untuk mengizinkan semua chat. |
| `GEMINI_API_KEY` | **Ya** | — | API Key Google Gemini. |
| `GEMINI_MODEL` | Tidak | `gemini-2.5-flash` | Model utama Gemini untuk percakapan, multimodal, & tool calling. |
| `GEMINI_TTS_MODEL` | Tidak | `gemini-2.5-flash-preview-tts` | Model Gemini TTS untuk fitur Voice Note (`/suara`). |
| `GEMINI_TTS_VOICE` | Tidak | `Kore` | Nama voice prebuilt Gemini TTS (mis. `Kore`, `Puck`, `Aoede`, dll.). |
| `BILL_REMINDER_HOUR` | Tidak | `9` | Jam mulai pengiriman pengingat tagihan harian (`0`–`23`). |
| `THREADS_USER_ID` | Tidak | `""` | User ID akun Meta Threads untuk publikasi utas & pengecekan insights. |
| `THREADS_ACCESS_TOKEN` | Tidak | `""` | OAuth User Access Token Meta Threads (`threads_basic`, `threads_content_publish`, `threads_manage_insights`). |
| `THREADS_AUTO_LINK_MIN_VIEWS` | Tidak | `50` | Target `views` utas utama untuk memicu auto-reply link Shopee lebih awal (`0` = kirim langsung). |
| `THREADS_AUTO_LINK_MAX_WAIT_MINUTES` | Tidak | `30` | Batas waktu tunggu maksimal (menit) sebelum link Shopee tetap di-reply otomatis meski `views` belum tercapai. |
| `THREADS_SCHEDULE_HOURS` | Tidak | `8,13,20` | Jam tayang otomatis harian untuk `/threads auto` (*Full Autopilot*) atau `/threads review`. |

---

## Konfigurasi Webhook GOWA & Reverse Proxy

### 1. Pengaturan `.env` pada Server GOWA
Pastikan konfigurasi pada instance **GOWA** Anda memuat path **`/webhook`** secara lengkap, menggunakan secret yang sama, dan mengaktifkan event interaktif:

```env
WHATSAPP_WEBHOOK=https://wabot.domainanda.id/webhook
WHATSAPP_WEBHOOK_SECRET=ganti-dengan-secret-acak-yang-sama
WHATSAPP_WEBHOOK_EVENTS=message,message.reaction,message.edited,message.revoked
WHATSAPP_AUTO_DOWNLOAD_MEDIA=true
```
> **Penting:** Jangan lupa akhiran **`/webhook`** pada `WHATSAPP_WEBHOOK`. Jika GOWA dan bot berada di mesin yang sama, Anda juga dapat memakai URL lokal seperti `http://127.0.0.1:8080/webhook`.

### 2. Contoh Reverse Proxy Nginx (Opsional jika Webhook diakses via Domain Publik)
```nginx
server {
    listen 80;
    server_name wabot.domainanda.id;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

---

## Menjalankan di Produksi (PM2)

Karena aplikasi menggunakan SQLite lokal dan scheduler `node-cron` *in-process*, jalankan PM2 dalam **mode `fork` (1 instance)** — jangan gunakan mode cluster (`-i max`) agar jadwal otomatis tidak terkirim ganda:

```bash
pnpm run build
pm2 start dist/index.js --name wabot
pm2 save
pm2 startup
```

Perintah monitoring & update:
```bash
# Lihat log real-time
pm2 logs wabot

# Update setelah pull perubahan baru
git pull
pnpm install
pnpm run build
pm2 restart wabot
```

---

## Cara Penggunaan

### 1. Personal Chat vs Group Chat
- **Di Personal Chat:** Langsung kirim pesan apa saja (teks, foto struk, voice note, atau PDF), misalnya:
  - `makan malam 45rb`
  - `ingetin 15 menit lagi angkat jemuran`
  - `/menu`
- **Di Group Chat:** Bot tidak akan menyela obrolan anggota grup kecuali dipicu dengan salah satu dari 4 cara berikut:
  1. **Command `/...`** → contoh: `/menu`, `/btc`, `/rekap bulan`, `/rangkum 12`
  2. **Prefix `!ai`** → contoh: `!ai catat pengeluaran kas grup 150rb konsumsi rapat`
  3. **Tag `@mention` bot** → contoh: `@AI bagi rata struk ini ke anggota grup`
  4. **Reply pesan bot** → balas langsung bubble milik bot untuk melanjutkan diskusi.
- **Mengetahui Chat ID Grup:** Ketik `/status` di dalam grup untuk melihat `Chat ID` (`120363xxxx@g.us`) bila ingin memasukkannya ke `DEFAULT_CHAT_ID` atau `ALLOWED_CHATS`.

---

### 2. Daftar Perintah Cepat (`/command`)

| Kategori | Perintah | Penjelasan |
| --- | --- | --- |
| **Navigasi & Status** | `/help` atau `/start` | Menampilkan panduan lengkap penggunaan bot. |
| | `/menu` | Membuka **Menu Cepat Interaktif** berupa Poll 1-tap. |
| | `/gaya [profesional\|kasual\|to_the_point\|humoris]` | Mengatur gaya bahasa respon bot per chat (tanpa argumen → kirim Poll 1-tap). |
| | `/status` | Menampilkan `Chat ID`, timezone, gaya respon, dan status langganan jadwal otomatis. |
| | `/subscribe <btc\|report\|tagihan\|all>` | Mengaktifkan jadwal otomatis di chat/grup ini. |
| | `/unsubscribe <btc\|report\|tagihan\|all>` | Menonaktifkan jadwal otomatis di chat/grup ini. |
| **Keuangan** | `/catat <masuk\|keluar> <nominal> <ket>` | Mencatat transaksi cepat (contoh: `/catat keluar 35rb makan siang`). |
| | `/rekap [hari\|minggu\|bulan]` | Menampilkan ringkasan pemasukan, pengeluaran, selisih, & breakdown kategori. |
| | `/export [hari\|minggu\|bulan\|semua]` | Mengirim file laporan transaksi `.csv` langsung ke WhatsApp. |
| | `/reset [hari\|semua]` | Menghapus transaksi setelah disetujui lewat **Poll Konfirmasi 1-Tap**. |
| | `/chart keuangan [hari\|minggu\|bulan]` | Mengirim gambar grafik pengeluaran per kategori. |
| **Tagihan & Pengingat** | `/tagihan` | Menampilkan daftar tagihan yang belum dibayar. |
| | `/bayar <id>` | Menandai tagihan `#id` sudah dibayar (otomatis lanjut siklus bila berulang). |
| | `/ingatkan` | Menampilkan daftar pengingat dinamis yang masih aktif. |
| | `/ingatkan hapus <id>` | Menghapus pengingat dinamis `#id`. |
| **Memori AI** | `/memori` | Melihat semua memori jangka panjang & budget yang disimpan di chat ini. |
| | `/memori hapus <key>` | Menghapus satu item memori berdasarkan `key`. |
| **Market & Web** | `/btc` | Analisa harga & indikator teknikal Bitcoin (BTC/USDT) saat ini. |
| | `/chart btc` | Mengirim gambar grafik candle/harga BTC/USDT + EMA20. |
| | `/alert` | Melihat daftar crypto price alert yang aktif. |
| | `/alert <koin> <diatas\|dibawah> <usd>` | Membuat price alert baru (contoh: `/alert BTC diatas 105000`). |
| | `/alert hapus <id>` | Menghapus price alert `#id`. |
| | `/cari <pertanyaan>` | Mencari berita/informasi terbaru via Google Search beserta sumbernya. |
| **Suara (TTS)** | `/suara <pertanyaan>` (alias `/vn`) | Menjawab pertanyaan menggunakan **Voice Note (PTT)** bahasa Indonesia. |
| **Grup & Voting** | `/poll <Tanya> \| <Opsi 1> \| <Opsi 2> ...` | Membuat poll voting interaktif (minimal 2, maksimal 12 opsi). |
| | `/hasilpoll` | Melihat hasil perhitungan suara & daftar pemilih poll terakhir. |
| | `/rangkum [jam]` | Merangkum percakapan grup dalam `1`–`168` jam terakhir (default `24` jam). |
| | `/anggota` | Menampilkan daftar anggota grup dari GOWA (khusus grup). |
| **Sekretaris Pribadi** | `/kontak <nama/nomor>` | Mencari kontak WhatsApp (khusus Personal Chat). |
| | `/jadwalpesan` | Melihat antrean pesan keluar terjadwal (khusus Personal Chat). |
| | `/jadwalpesan hapus <id>` | Membatalkan pengiriman pesan terjadwal `#id` (khusus Personal Chat). |
| **Shopee → Threads Autopilot** | *(Paste link Shopee langsung)* | Otomatis simpan produk ke stok & kirim kartu review interaktif (`✅ Approve` / `✏️ Revisi` / `❌ Reject`). |
| | `/threads` | Membuka kartu kontrol (`🚀 Post Otomatis 1x`, `✨ Buat Draft`, `📦 Stok Produk`). |
| | `/threads <auto\|review\|off>` | Mengatur jadwal tayang otomatis harian (*Full Autopilot*, *Review Manual*, atau *Nonaktif*). |
| | `/threads post [topik]` | Membuat & langsung menayangkan 1 konten ke Threads saat itu juga. |
| | `/threads buat [topik]` | Membuat 1 draf konten + kartu tombol review interaktif. |
| | `/threads insights [id]` | Mengecek `views`, `likes`, `replies`, `reposts` post Threads secara real-time. |
| | `/produk [<teks + link> \| hapus <id>]` | Melihat, menambah (teks bebas + link Shopee), atau menghapus stok produk affiliate. |

> 📖 **Dokumentasi Lengkap Shopee → Threads Autopilot:** Lihat panduan rinci di **[docs/threads-curator.md](docs/threads-curator.md)**.

---

### 3. Fitur Interaktif (Reaction, Poll, Edit, Unsend)

- **Batalkan Input Salah dalam 1 Detik:**
  Setiap kali bot mencatat transaksi, tagihan, pengingat, atau jadwal pesan, cukup **tekan tahan balasan bot → beri reaction `❌`** untuk membatalkan dan menghapusnya dari database.
- **Lunasi Tagihan Lewat Reaction:**
  Saat pengingat tagihan masuk, cukup **beri reaction `✅`** pada pesan pengingat tersebut — bot otomatis menandai lunas sekaligus mencatat nominalnya ke pengeluaran hari ini.
- **Snooze Pengingat:**
  Saat pengingat berbunyi namun Anda masih sibuk, **beri reaction `⏰`** pada pesan pengingat tersebut untuk menundanya 15 menit lagi.
- **Koreksi Pesan dengan Edit WhatsApp:**
  Salah ketik `/catat keluar 500rb kopi` padahal seharusnya `50rb`? Cukup pilih **Edit** pada pesan WhatsApp Anda menjadi `/catat keluar 50rb kopi` — bot otomatis menghapus catatan `500rb`, menggantinya dengan `50rb`, dan memperbarui bubble konfirmasinya.
- **Tarik Pesan (*Delete for Everyone*):**
  Jika Anda menghapus pesan perintah yang baru dikirim, bot ikut membatalkan data yang tercatat dan menarik balasannya.

---

### 4. Multimodal (Foto Struk, Voice Note, PDF, Grafik, CSV)

- **Foto Struk / Bukti Transfer:** Kirim gambar struk belanja atau screenshot transfer m-banking (di grup tambahkan caption `!ai` atau `@mention` bot). AI otomatis membaca total nominal, nama toko, dan mencatatnya. Anda juga bisa memberi caption seperti: *"!ai hitung split bill struk ini dan tag Budi serta Andi"*.
- **Voice Note:** Rekam suara seperti *"Tolong catat pengeluaran bensin lima puluh ribu dan ingatkan rapat jam dua siang nanti"* — Gemini langsung mendengarkan audio dan mengeksekusi kedua tool sekaligus.
- **PDF Invoice:** Kirim file PDF tagihan listrik/internet untuk dicatat ke daftar `/tagihan` lengkap dengan tanggal jatuh temponya.

---

### 5. Contoh Chat Bahasa Natural

- **Keuangan & Budget:**
  - *"Tadi beli kopi 25rb dan makan siang 40rb"*
  - *"Alhamdulillah masuk pembayaran klien 3.5jt"*
  - *"Ingat budget makan bulanan saya maksimal 2jt"*
  - *"Pengeluaran minggu ini paling besar di kategori apa? Kirim juga grafiknya"*
  - *"Export transaksi bulan ini ke file Excel/CSV"*
- **Tagihan & Pengingat:**
  - *"Tambahkan tagihan WiFi IndiHome 385rb jatuh tempo tiap tanggal 20"*
  - *"Ingetin 45 menit lagi matikan oven"*
  - *"Ingatkan minum vitamin setiap hari jam 08:00"*
- **Crypto & Berita Real-Time:**
  - *"Gimana analisa teknikal BTC sekarang? Sesuaikan sama gaya swing trading saya"*
  - *"Kabari kalau ETH turun di bawah 2400 atau BTC tembus 105000"*
  - *"Cari berita kenapa market crypto bergerak tajam hari ini"*
- **Grup, Poll & Sekretaris Pribadi:**
  - *"!ai rangkum obrolan grup 6 jam terakhir dong"*
  - *"!ai buatkan poll makan siang besok: Soto Betawi, Ayam Geprek, atau Ramen"*
  - *"Balas pakai voice note: jelaskan singkat apa itu RSI dalam trading"*
  - *(Di Personal Chat)* *"Cari kontak Pak Budi lalu jadwalkan pesan besok jam 09:00: Selamat pagi Pak Budi, izin mengingatkan jadwal meeting hari ini."*
- **Shopee Affiliate & Threads Autopilot:**
  - *(Langsung paste)* *"Cek Baseus Screenbar Lampu Monitor LED Rp329.000 di Shopee! https://s.shopee.co.id/xxxx"*
  - *"Langsung postingkan 1 konten dari stok produk Shopee ke Threads sekarang"*
  - *"Berapa views dan likes postingan Threads terakhirku?"*

---

## Jadwal Otomatis (Scheduler)

Seluruh jadwal berjalan sesuai `TIMEZONE` yang disetel di `.env`:

| Jadwal Cron | Fitur | Keterangan |
| --- | --- | --- |
| `* * * * *` (Tiap menit) | Pengingat Dinamis & Pesan Terjadwal | Mengeksekusi pengingat `/ingatkan` dan antrean `/jadwalpesan` yang sudah jatuh tempo. |
| `*/5 * * * *` (Tiap 5 menit) | Crypto Price Alert | Mengecek harga spot Binance/CoinGecko (tidak melakukan request jaringan bila tidak ada alert aktif). |
| `*/15 * * * *` (Tiap 15 menit) | Threads Hybrid Auto-Link | Mengecek `views` post Threads yang sedang menunggu *auto-link* dan otomatis membalas link Shopee saat mencapai target `views` atau `30 menit`. |
| `0 * * * *` (Tiap jam) | Pengingat Tagihan & Threads Autopilot | Mengecek tagihan jatuh tempo serta menjalankan publikasi otomatis `/threads auto` (atau draf `/threads review`) pada jam `THREADS_SCHEDULE_HOURS`. |
| `0 */3 * * *` (Tiap 3 jam) | Analisa Market BTC | Mengirim analisa teknikal BTC otomatis ke chat yang berlangganan `btc`. |
| `0 23 * * *` (Jam 23:00) | Laporan Keuangan Harian | Mengirim rekap harian + evaluasi AI terhadap memori budget ke chat yang berlangganan `report`. |
| `0 3 * * *` (Jam 03:00) | Pemeliharaan SQLite | Membersihkan riwayat dedup webhook lama, log grup lama, poll tertutup lama, dan riwayat aksi usang. |

---

## Pengujian & Troubleshooting

### Menjalankan Verifikasi Kode & Unit Test
```bash
pnpm run typecheck
pnpm test
pnpm run build
```

### Troubleshooting Umum

1. **Jadwal BTC otomatis terkirim, tetapi saat di-chat bot tidak membalas dan tidak ada log di terminal:**
   - Cek `WHATSAPP_WEBHOOK` di `.env` GOWA — pastikan diakhiri path **`/webhook`** (mis. `https://wabot.domainanda.id/webhook`), bukan hanya domain root.
   - Pastikan `WAPI_WEBHOOK_SECRET` di bot sama persis dengan `WHATSAPP_WEBHOOK_SECRET` di GOWA.
2. **Reaction `✅` / `❌` / `⏰` atau edit pesan tidak direspons bot:**
   - Pastikan `WHATSAPP_WEBHOOK_EVENTS` di GOWA sudah menyertakan `message,message.reaction,message.edited,message.revoked` lalu restart service GOWA.
3. **Error `Could not locate the bindings file (better_sqlite3.node)` saat `pnpm start`:**
   - Jalankan `pnpm approve-builds` lalu `pnpm rebuild better-sqlite3` di server tersebut (pastikan `build-essential` dan `python3` sudah terpasang).
4. **Balasan `/suara` terkirim sebagai file lampiran audio, bukan gelombang Voice Note (PTT):**
   - Install `ffmpeg` pada server/container tempat **GOWA** berjalan (`sudo apt install -y ffmpeg`) agar GOWA dapat melakukan transcoding audio ke Opus PTT WhatsApp.
