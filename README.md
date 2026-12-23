# WhatsApp AI Assistant (GOWA + Gemini)

Asisten chatbot AI untuk WhatsApp berbasis **TypeScript / Node.js 22**, terintegrasi dengan [go-whatsapp-web-multidevice (GOWA)](https://github.com/aldinokemal/go-whatsapp-web-multidevice) dan **Google Gemini (`@google/genai`)**.

## Fitur Utama

- **Personal & Group Chat**
  - Personal chat (`@s.whatsapp.net`): membalas semua pesan.
  - Group chat (`@g.us`): hanya merespons saat di-`@mention`, di-reply (pesan bot), menggunakan command `/...`, atau prefix `!ai`.
- **Analisa Market BTC tiap 3 jam** (otomatis + perintah `/btc` atau tanya natural).
  - Mengambil data real-time dari Binance (fallback otomatis ke CoinGecko), menghitung EMA20/EMA50, RSI-14, Support/Resistance, lalu diringkas oleh Gemini.
- **Pencatatan Pengeluaran & Pemasukan + Laporan Harian 23:00 + Export CSV**
  - Data terpisah per chat/grup (`chat_id`).
  - Mendukung bahasa natural (misal: _"beli kopi 25rb"_, _"gajian 8jt"_), perintah cepat (`/catat`, `/rekap`), dan export CSV siap buka di Excel (`/export` atau minta lewat chat).
- **Multimodal & Interaktivitas Native WhatsApp (GOWA + Gemini 2.5)**
  - **Read receipt + Reaction status + Live Progress Edit:** otomatis centang biru (`/read`), reaction `⏳` → `✅`/`❌`, dan mengedit 1 bubble status progres (`POST /message/{id}/update`) menjadi jawaban final.
  - **Shortcut Reaction 1-Tap (`message.reaction`):**
    - React `✅` pada pengingat tagihan → otomatis lunas + catat pengeluaran.
    - React `🗑️` pada konfirmasi transaksi/tagihan/pengingat → langsung undo/batalkan.
    - React `⏰` pada notifikasi pengingat → snooze 15 menit.
  - **Sinkronisasi Edit & Hapus Pesan (`message.edited` & `message.revoked`):** edit pesan di WA = otomatis mengoreksi data & mengedit balasan bot; hapus pesan untuk semua orang = membatalkan aksi & menarik balasan bot.
  - **Foto struk / bukti transfer:** otomatis diekstrak dan dicatat sebagai transaksi (di grup tambahkan caption `!ai` atau `@mention`).
  - **Voice note (VN):** langsung dipahami Gemini dan dijalankan aksinya.
  - **PDF tagihan / invoice:** otomatis dibaca untuk dicatat ke tagihan/transaksi.
- **Pengingat Tagihan Pembayaran**
  - Tagihan sekali bayar maupun berulang (`weekly`, `monthly`, `yearly`).
  - Pengingat otomatis setiap hari mulai `BILL_REMINDER_HOUR` untuk tagihan H-N, H-1, hari H, atau terlambat.
- **Long-Term Memory, Dynamic Reminder & Crypto Price Alert**
  - **Memori Jangka Panjang per Chat (`/memori`):** bot mengingat preferensi, gaya trading, dan budget bulanan (dipakai juga saat memberi insight laporan harian 23:00).
  - **Dynamic Reminder (`/ingatkan`):** buat pengingat bebas dengan waktu relatif (*"30 menit lagi"*) atau jadwal berulang (`daily`, `weekly`, `monthly`), dicek tiap menit.
  - **Crypto Price Alert (`/alert`):** pantau harga BTC/ETH/SOL/dll (dicek tiap 5 menit via Binance + fallback CoinGecko) dan kabari otomatis saat target tercapai.
- **Google Search Grounding, Rangkuman Grup, Poll Interaktif & Group Power**
  - **Pencarian Web Real-Time (`/cari` / chat natural):** menggunakan Gemini Google Search grounding beserta daftar sumber untuk berita market, kurs, dan info terkini.
  - **Rangkuman Obrolan Grup (`/rangkum [jam]`):** mengarsipkan pesan grup secara pasif di SQLite lalu merangkum topik utama, keputusan, dan *action items* (dibersihkan otomatis tiap jam 03:00).
  - **Grafik Visual (`POST /send/image` via `/chart`):** kirim grafik PNG harga BTC/USDT + EMA20 dan grafik doughnut pengeluaran per kategori.
  - **Poll Interaktif & Approval 1-Tap (`POST /send/poll`):** `/menu` cepat 1-tap, `/reset` dengan Poll Konfirmasi, serta `/poll` & `/hasilpoll` untuk voting grup (termasuk via AI).
  - **Group Roster & Auto-`@mention` (`GET /group/participants`):** `/anggota` dan tool AI untuk split bill / patungan dengan `@mention` nyata ke anggota grup.
  - **Voice Note PTT & Personal Secretary (`POST /send/audio` & `GET /user/my/contacts`):**
    - Balasan suara **Voice Note PTT** berbahasa Indonesia via Gemini TTS (`/suara` atau minta lewat chat; otomatis fallback ke audio biasa bila host GOWA belum terpasang `ffmpeg`).
    - **Sekretaris Pribadi (khusus Personal Chat):** cari kontak WhatsApp (`/kontak`) dan kirim/jadwalkan pesan keluar ke kontak lain dengan pengaman **Poll Konfirmasi 1-Tap** (`/jadwalpesan`).
- **Langganan Fleksibel per Chat**
  - Chat utama diset lewat `DEFAULT_CHAT_ID`, dan chat/grup lain bisa mengaktifkan/mematikan jadwal lewat `/subscribe` & `/unsubscribe`.

## Instalasi & Menjalankan

1. Install dependencies:
   ```bash
   pnpm install
   ```
   Jika pnpm memblokir build script untuk `better-sqlite3`, jalankan:
   ```bash
   pnpm approve-builds
   ```

2. Salin `.env.example` menjadi `.env` lalu isi kredensial:
   ```bash
   cp .env.example .env
   ```
   Variabel penting:
   - `WAPI_BASE_URL`: URL publik instance GOWA Anda
   - `WAPI_USERNAME` / `WAPI_PASSWORD`: kredensial Basic Auth GOWA
   - `WAPI_DEVICE_ID`: nilai header `X-Device-Id`
   - `WAPI_WEBHOOK_SECRET`: secret yang sama dengan `WHATSAPP_WEBHOOK_SECRET` di GOWA (untuk verifikasi HMAC `X-Hub-Signature-256`)
   - `BOT_PHONE`: nomor bot tanpa `+` (opsional, membantu deteksi `@mention` di grup)
   - `DEFAULT_CHAT_ID`: JID chat utama yang otomatis berlangganan semua jadwal
   - `GEMINI_API_KEY`: API key Google Gemini

3. Jalankan mode development:
   ```bash
   pnpm dev
   ```
   Atau build & jalankan produksi:
   ```bash
   pnpm build
   pnpm start
   ```

## Konfigurasi Webhook di GOWA

Arahkan webhook GOWA ke endpoint publik bot Anda (`https://<domain-anda>/webhook`):

- `WHATSAPP_WEBHOOK=https://<domain-anda>/webhook`
- `WHATSAPP_WEBHOOK_SECRET=<sama dengan WAPI_WEBHOOK_SECRET>`
- `WHATSAPP_WEBHOOK_EVENTS=message,message.reaction,message.edited,message.revoked`

Saat testing lokal, Anda bisa mengekspos port `3000` dengan Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:3000`) atau reverse proxy (Nginx/Caddy) di VPS.

## Daftar Perintah

| Perintah | Fungsi |
| --- | --- |
| `/help` | Tampilkan panduan penggunaan |
| `/menu` | Buka Menu Cepat Interaktif (1-tap Poll) |
| `/suara <pertanyaan>` | Jawab menggunakan Voice Note PTT (Gemini TTS) |
| `/btc` | Analisa market BTC terbaru |
| `/chart <btc\|keuangan> [hari\|minggu\|bulan]` | Kirim gambar grafik BTC atau pengeluaran |
| `/cari <pertanyaan>` | Cari info/berita real-time via Google Search |
| `/rangkum [jam]` | Rangkum obrolan grup dalam N jam terakhir (khusus grup) |
| `/poll <Tanya> \| <Opsi 1> \| <Opsi 2> ...` | Buat poll voting interaktif |
| `/hasilpoll` | Lihat rekap suara & pemilih poll terakhir |
| `/anggota` | Lihat daftar anggota grup (khusus grup) |
| `/catat <masuk\|keluar> <nominal> <deskripsi>` | Catat transaksi (mendukung `25rb`, `50k`, `1.5jt`) |
| `/rekap [hari\|minggu\|bulan]` | Laporan keuangan chat ini |
| `/export [hari\|minggu\|bulan\|semua]` | Export laporan keuangan ke file CSV |
| `/reset [hari\|semua]` | Hapus transaksi dengan Poll Konfirmasi 1-tap |
| `/tagihan` | Daftar tagihan belum dibayar |
| `/bayar <id>` | Tandai tagihan sudah dibayar |
| `/ingatkan [hapus <id>]` | Lihat / hapus pengingat dinamis |
| `/kontak <nama>` | Cari kontak WhatsApp (khusus Personal Chat) |
| `/jadwalpesan [hapus <id>]` | Lihat / batalkan pesan keluar terjadwal (khusus Personal Chat) |
| `/alert [BTC diatas\|dibawah <usd> \| hapus <id>]` | Buat / lihat / hapus price alert crypto |
| `/memori [hapus <key>]` | Lihat / hapus memori & budget tersimpan |
| `/subscribe <btc\|report\|tagihan\|all>` | Aktifkan jadwal otomatis untuk chat ini |
| `/unsubscribe <btc\|report\|tagihan\|all>` | Nonaktifkan jadwal otomatis untuk chat ini |
| `/status` | Lihat Chat ID dan status langganan |

## Contoh Chat Natural

- _"Tadi makan siang 35rb dan parkir 5rb"_
- _"Dapat transfer proyek 2.5jt hari ini"_
- _"Pengeluaran bulan ini sudah berapa?"_
- _"Ingatkan bayar WiFi 350rb tiap tanggal 20"_
- _"Sudah bayar tagihan WiFi"_
- _"Gimana kondisi BTC sekarang?"_
- _"Aktifkan laporan keuangan harian di grup ini"_

## Script Pengujian

```bash
pnpm run typecheck
pnpm test
pnpm run build
```
