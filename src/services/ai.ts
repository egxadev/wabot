import type { Content, GoogleGenAI, Part } from '@google/genai';
import type { AppDatabase } from '../db/index.js';
import { getSubscription, RESPONSE_STYLE_META } from '../db/chats.js';
import { listMemories } from '../db/memories.js';
import type { CreatedEntity } from '../db/message-actions.js';
import { getRecentMessages } from '../db/messages.js';
import { getCurrentDateTimeString, getTodayDate } from '../utils/date.js';
import type { GowaClient } from '../whatsapp/client.js';
import { executeAssistantTool, TOOL_DECLARATIONS } from './ai-tools.js';
import type { ThreadsClient } from './threads.js';

export interface AssistantMedia {
  dataBase64: string;
  mimeType: string;
}

export interface AssistantContext {
  chatId: string;
  isGroup: boolean;
  senderJid: string;
  senderName: string;
  userText: string;
  quotedBody?: string;
  media?: AssistantMedia;
  onEntityCreated?: (entity: CreatedEntity) => void;
  onTypingRefresh?: () => Promise<void> | void;
}

export class AssistantService {
  constructor(
    private readonly db: AppDatabase,
    private readonly ai: GoogleGenAI,
    private readonly gowa: GowaClient,
    private readonly model: string,
    private readonly timeZone: string,
    private readonly ttsModel = 'gemini-2.5-flash-preview-tts',
    private readonly ttsVoice = 'Kore',
    private readonly threadsClient?: ThreadsClient,
    private readonly threadsAutoLinkMinViews = 50,
    private readonly threadsAutoLinkMaxWaitMinutes = 30
  ) {}

  private buildSystemInstruction(ctx: AssistantContext): string {
    const today = getTodayDate(this.timeZone);
    const nowStr = getCurrentDateTimeString(this.timeZone);
    const sub = getSubscription(this.db, ctx.chatId);
    const styleRule = RESPONSE_STYLE_META[sub.response_style].promptRule;
    const memories = listMemories(this.db, ctx.chatId, 25);
    const memorySection =
      memories.length > 0
        ? [
            '',
            'Memori & preferensi yang kamu ingat tentang chat ini:',
            ...memories.map((m) => `- ${m.key}: ${m.value}`),
          ]
        : [];

    return [
      'Kamu adalah asisten AI pribadi di WhatsApp berbahasa Indonesia.',
      styleRule,
      'Aturan gaya bahasa hanya mengatur nada dan cara penyampaian; jangan mengubah akurasi angka, tanggal, atau hasil eksekusi tool.',
      `Waktu sekarang: ${nowStr} (${this.timeZone}), tanggal ISO: ${today}.`,
      `Jenis chat: ${ctx.isGroup ? 'Grup WhatsApp' : 'Personal Chat'}.`,
      `Pengirim pesan saat ini: ${ctx.senderName}.`,
      ...memorySection,
      '',
      'Aturan format WhatsApp:',
      '- Gunakan *teks* untuk bold, _teks_ untuk italic, dan bullet •.',
      '- Jangan gunakan markdown heading (#) atau tabel markdown.',
      '- Jangan terlalu banyak menggunakan emoticon/emoji. Gunakan emoticon seperlunya saja (maksimal 1-2 emoji per pesan, atau tidak sama sekali jika tidak dibutuhkan), jangan taruh emoji di setiap kalimat atau setiap bullet.',
      '- Buat jawaban singkat, rapi, dan mudah dibaca di layar HP.',
      '',
      'Aturan penggunaan tool & multimodal:',
      '- Selalu gunakan tool untuk mencatat/menghapus transaksi, melihat ringkasan keuangan, export CSV, mengelola tagihan, menyimpan/melupakan memori jangka panjang, membuat pengingat dinamis, membuat price alert crypto, mengambil analisa BTC, dan mengubah langganan jadwal otomatis.',
      '- Jika user menyebutkan nominal seperti "25rb", "50k", "1.5jt", konversi menjadi angka Rupiah penuh (25000, 50000, 1500000).',
      '- Jika user menyampaikan preferensi, target budget, tanggal gajian, atau gaya trading (mis. "ingat budget makan 2jt/bulan"), simpan dengan remember_fact.',
      '- Jika user minta diingatkan sesuatu dengan waktu relatif (mis. "30 menit lagi"), isi delay_minutes pada create_reminder. Jika menyebut jam/tanggal spesifik, isi remind_at_local format "YYYY-MM-DD HH:mm".',
      '- Jika user minta dikabari saat harga BTC/crypto naik di atas atau turun di bawah angka USD tertentu, gunakan create_price_alert.',
      '- Jika user mengirim *foto struk, nota, atau bukti transfer*: ekstrak total nominal, nama merchant/deskripsi, kategori, dan tanggalnya (jika terlihat), lalu langsung catat via record_transaction. Jika itu tagihan yang belum dibayar, gunakan add_bill. Jika diminta split bill di grup, hitung pembagian per orang dengan rapi.',
      '- Jika user mengirim *voice note (audio)*: dengarkan isinya, pahami instruksi atau pertanyaannya, dan jalankan tool yang sesuai.',
      '- Jika user mengirim *dokumen PDF*: baca detail invoice/tagihan/bukti pembayaran, lalu gunakan add_bill atau record_transaction sesuai konteksnya.',
      '- Jika user bilang sudah membayar tagihan tanpa menyebutkan ID, panggil list_bills terlebih dahulu untuk menemukan ID yang cocok.',
      '- Jika user meminta analisa BTC, panggil get_btc_analysis dan susun analisa singkat dari data snapshot yang dikembalikan (sesuaikan dengan gaya trading user bila ada di memori).',
      '- Jika user menanyakan berita terkini, penyebab harga market naik/turun hari ini, jadwal ekonomi/FOMC, kurs, atau informasi real-time di web, panggil web_search dan sertakan ringkasan beserta sumbernya.',
      '- Jika user di grup meminta rangkuman obrolan grup ("tadi bahas apa?", "rangkum chat hari ini"), panggil summarize_group_chat.',
      '- Jika user meminta grafik/chart visual BTC atau grafik pengeluaran, panggil send_btc_chart atau send_finance_chart.',
      '- Jika user meminta membuat voting / poll pilihan, panggil create_poll. Jika menanyakan hasil suara atau siapa saja yang memilih opsi tertentu, panggil get_poll_results.',
      '- Jika user meminta menghapus seluruh transaksi hari ini atau reset semua transaksi, jangan hapus langsung — panggil request_reset_transactions_poll agar user mengonfirmasi lewat Poll 1-tap.',
      '- Di grup, jika user meminta split bill, membagi patungan, atau men-tag anggota tertentu berdasarkan nama, panggil get_group_members terlebih dahulu lalu tulis tag `@<nomor_hp>` (contoh `@628123456789`) di teks balasan agar ter-mention otomatis di WhatsApp.',
      '- Jika user meminta jawaban menggunakan suara / Voice Note ("balas pakai VN", "bacakan pakai suara"), panggil send_voice_note dengan naskah lisan bahasa Indonesia yang natural dan ringkas.',
      '- Di Personal Chat, jika user meminta mengirim atau menjadwalkan pesan WhatsApp ke kontak/orang lain, cari dulu nomornya dengan search_contacts (jika hanya menyebut nama), lalu panggil request_outbound_message_poll agar user menyetujui lewat Poll Konfirmasi 1-tap sebelum pesan dikirim.',
      '- Jika user meminta mengubah gaya bahasa/nada respon bot (profesional, kasual/santai, to_the_point/singkat, atau humoris), panggil set_response_style.',
      '- Jika user ingin menyimpan/melihat/menghapus produk atau link affiliate untuk Threads, gunakan add_affiliate_product, list_affiliate_products, atau delete_affiliate_product.',
      '- Jika user meminta dibuatkan draf post/utas/kurasi Threads, panggil create_threads_draft. Karena kartu review interaktif otomatis dikirim oleh tool tersebut, balas singkat 1 kalimat saja tanpa menyalin ulang isi utas. Untuk cek performa/views post Threads, panggil get_threads_insights.',
      '- Jangan pernah mengarang data transaksi, saldo, tagihan, atau harga BTC.',
    ].join('\n');
  }

  async reply(ctx: AssistantContext): Promise<string> {
    const history = getRecentMessages(this.db, ctx.chatId, 12);
    const contents: Content[] = [];
    const maxHistoryChars = 1000;

    // Ensure history starts with a user turn and merges consecutive same-role messages
    for (const m of history) {
      const role: 'user' | 'model' = m.role === 'assistant' ? 'model' : 'user';
      if (contents.length === 0 && role === 'model') {
        continue;
      }

      const rawText =
        m.role === 'user' && ctx.isGroup && m.sender_name
          ? `[${m.sender_name}]: ${m.content}`
          : m.content;
      const text =
        rawText.length > maxHistoryChars
          ? `${rawText.slice(0, maxHistoryChars)}...`
          : rawText;

      const prev = contents[contents.length - 1];
      if (prev && prev.role === role && prev.parts && prev.parts[0] && 'text' in prev.parts[0]) {
        prev.parts[0].text = `${prev.parts[0].text}\n${text}`;
      } else {
        contents.push({
          role,
          parts: [{ text }],
        });
      }
    }

    const currentPartsText: string[] = [];
    if (ctx.quotedBody) {
      currentPartsText.push(`(Membalas pesan: "${ctx.quotedBody}")`);
    }
    currentPartsText.push(
      ctx.isGroup ? `[${ctx.senderName}]: ${ctx.userText}` : ctx.userText
    );
    const currentText = currentPartsText.join('\n');

    const userTurnParts: Part[] = [];
    if (ctx.media) {
      userTurnParts.push({
        inlineData: {
          mimeType: ctx.media.mimeType,
          data: ctx.media.dataBase64,
        },
      });
    }
    userTurnParts.push({ text: currentText });

    const lastTurn = contents[contents.length - 1];
    if (
      !ctx.media &&
      lastTurn &&
      lastTurn.role === 'user' &&
      lastTurn.parts &&
      lastTurn.parts[0] &&
      'text' in lastTurn.parts[0]
    ) {
      lastTurn.parts[0].text = `${lastTurn.parts[0].text}\n${currentText}`;
    } else {
      contents.push({
        role: 'user',
        parts: userTurnParts,
      });
    }

    const systemInstruction = this.buildSystemInstruction(ctx);
    const maxIterations = 5;
    const toolDeps = {
      db: this.db,
      ai: this.ai,
      gowa: this.gowa,
      model: this.model,
      timeZone: this.timeZone,
      ttsModel: this.ttsModel,
      ttsVoice: this.ttsVoice,
      threadsClient: this.threadsClient,
      threadsAutoLinkMinViews: this.threadsAutoLinkMinViews,
      threadsAutoLinkMaxWaitMinutes: this.threadsAutoLinkMaxWaitMinutes,
    };

    for (let i = 0; i < maxIterations; i++) {
      if (i > 0 && ctx.onTypingRefresh) {
        await ctx.onTypingRefresh();
      }
      const response = await this.ai.models.generateContent({
        model: this.model,
        contents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        },
      });

      const functionCalls = response.functionCalls;
      if (!functionCalls || functionCalls.length === 0) {
        const text = response.text?.trim();
        return text && text.length > 0
          ? text
          : 'Maaf, saya belum bisa memproses permintaan itu. Coba ulangi dengan kalimat lain.';
      }

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) {
        contents.push(modelContent);
      }

      const responseParts: Part[] = [];
      for (const call of functionCalls) {
        const name = call.name ?? '';
        const args = (call.args ?? {}) as Record<string, unknown>;
        let result: Record<string, unknown>;
        try {
          if (ctx.onTypingRefresh) {
            await ctx.onTypingRefresh();
          }
          result = await executeAssistantTool(toolDeps, ctx, name, args);
        } catch (err) {
          result = {
            error: err instanceof Error ? err.message : 'Gagal menjalankan aksi.',
          };
        }
        responseParts.push({
          functionResponse: {
            name,
            response: result,
          },
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
    }

    return 'Permintaan selesai diproses, silakan cek hasilnya dengan `/rekap` atau `/tagihan`.';
  }
}
