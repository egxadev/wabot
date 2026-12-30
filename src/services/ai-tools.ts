import type { FunctionDeclaration, GoogleGenAI } from '@google/genai';
import type { AppDatabase } from '../db/index.js';
import {
  addTransaction,
  deleteTransaction,
  listTransactions,
} from '../db/transactions.js';
import { addBill, deleteBill, listBills, markBillPaid } from '../db/bills.js';
import { deleteMemory, listMemories, setMemory } from '../db/memories.js';
import { addReminder, deleteReminder, listReminders } from '../db/reminders.js';
import {
  addPriceAlert,
  deletePriceAlert,
  listPriceAlerts,
  type AlertDirection,
} from '../db/price-alerts.js';
import {
  parseResponseStyle,
  RESPONSE_STYLE_META,
  setResponseStyle,
  setSubscription,
  type SubscriptionFeature,
} from '../db/chats.js';
import {
  formatUtcIsoToLocal,
  getCurrentDateTimeString,
  getTodayDate,
  localDateTimeToUtcIso,
  resolvePeriodRange,
  type Recurrence,
  type ReminderRecurrence,
} from '../utils/date.js';
import { exportFinanceCsv, formatFinanceReport } from './finance.js';
import { fetchBtcMarketSnapshot } from './btc.js';
import { searchWebWithGemini } from './search.js';
import { summarizeGroupChat } from './group-summary.js';
import { sendBtcChart, sendFinanceChart } from './charts.js';
import { fetchGroupRoster } from './groups.js';
import { sendVoiceNoteReply } from './tts.js';
import { normalizeRecipientJid, searchContacts } from './secretary.js';
import {
  cancelScheduledMessage,
  listScheduledMessages,
} from '../db/scheduled-messages.js';
import { getLatestGroupPoll, getPollById, getPollVotes } from '../db/polls.js';
import {
  createGroupVotingPoll,
  sendOutboundMessageApprovalPoll,
  sendResetApprovalPoll,
  summarizePollTally,
} from '../handlers/polls.js';
import {
  addAffiliateProduct,
  deleteAffiliateProduct,
  listAffiliateProducts,
  listThreadPosts,
} from '../db/threads.js';
import {
  generateAndAutoPublish,
  generateAndStoreCuratedDraft,
  sendDraftReviewInteractive,
  sendPostInsightsInteractive,
  ThreadsClient,
} from './threads.js';
import type { GowaClient } from '../whatsapp/client.js';
import type { AssistantContext } from './ai.js';

export const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'record_transaction',
    description:
      'Catat transaksi pemasukan atau pengeluaran untuk chat ini. Gunakan ketika user menyebutkan pengeluaran, pembelian, pembayaran, gaji, atau pemasukan.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['income', 'expense'],
          description: 'income untuk pemasukan, expense untuk pengeluaran.',
        },
        amount: {
          type: 'number',
          description: 'Nominal uang dalam Rupiah (angka positif penuh, misal 50000 untuk 50rb).',
        },
        category: {
          type: 'string',
          description:
            'Kategori singkat, misal: Makanan, Transport, Tagihan, Belanja, Hiburan, Gaji, Bonus, Investasi, Lainnya.',
        },
        description: {
          type: 'string',
          description: 'Deskripsi singkat transaksi.',
        },
        occurred_date: {
          type: 'string',
          description: 'Tanggal transaksi format YYYY-MM-DD. Kosongkan untuk hari ini.',
        },
      },
      required: ['type', 'amount', 'category', 'description'],
    },
  },
  {
    name: 'get_finance_summary',
    description: 'Ambil ringkasan/laporan keuangan untuk chat ini pada periode tertentu.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: ['today', 'week', 'month'],
          description: 'Periode ringkasan: today (hari ini), week (7 hari terakhir), month (bulan ini).',
        },
        start_date: {
          type: 'string',
          description: 'Opsional tanggal mulai YYYY-MM-DD (menggantikan period jika diisi bersama end_date).',
        },
        end_date: {
          type: 'string',
          description: 'Opsional tanggal akhir YYYY-MM-DD.',
        },
      },
      required: ['period'],
    },
  },
  {
    name: 'list_transactions',
    description: 'Tampilkan daftar transaksi terbaru untuk chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: ['today', 'week', 'month', 'all'],
        },
        limit: {
          type: 'number',
          description: 'Jumlah maksimal transaksi (default 15).',
        },
      },
    },
  },
  {
    name: 'delete_transaction',
    description: 'Hapus transaksi berdasarkan ID numeriknya.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'ID transaksi.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'add_bill',
    description: 'Tambah pengingat tagihan pembayaran baru untuk chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Nama tagihan, misal: Listrik PLN, WiFi IndiHome.' },
        amount: { type: 'number', description: 'Nominal tagihan dalam Rupiah (opsional).' },
        due_date: { type: 'string', description: 'Tanggal jatuh tempo YYYY-MM-DD.' },
        recurrence: {
          type: 'string',
          enum: ['none', 'weekly', 'monthly', 'yearly'],
          description: 'Pengulangan tagihan. Default none.',
        },
        remind_days_before: {
          type: 'number',
          description: 'Berapa hari sebelum jatuh tempo mulai diingatkan. Default 3.',
        },
        notes: { type: 'string', description: 'Catatan tambahan (opsional).' },
      },
      required: ['name', 'due_date'],
    },
  },
  {
    name: 'list_bills',
    description: 'Lihat daftar tagihan pembayaran untuk chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'paid', 'all'],
          description: 'Filter status tagihan. Default pending.',
        },
      },
    },
  },
  {
    name: 'mark_bill_paid',
    description:
      'Tandai tagihan sebagai sudah dibayar. Jika tagihan berulang, jatuh tempo akan maju otomatis. Opsional mencatat sebagai pengeluaran.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'ID tagihan.' },
        log_as_expense: {
          type: 'boolean',
          description: 'True jika ingin sekaligus mencatat nominal tagihan sebagai pengeluaran hari ini.',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'delete_bill',
    description: 'Hapus tagihan pembayaran berdasarkan ID.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'ID tagihan.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'get_btc_analysis',
    description: 'Ambil data harga real-time dan analisa teknikal Bitcoin (BTC) terbaru.',
    parametersJsonSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'export_transactions_csv',
    description:
      'Export catatan transaksi keuangan chat ini ke file CSV dan kirim langsung ke WhatsApp. Gunakan saat user minta export CSV, Excel, atau file laporan keuangan.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: ['today', 'week', 'month', 'all'],
          description: 'Periode export: today, week, month, atau all. Default month.',
        },
        start_date: {
          type: 'string',
          description: 'Opsional tanggal mulai YYYY-MM-DD (dipakai bersama end_date).',
        },
        end_date: {
          type: 'string',
          description: 'Opsional tanggal akhir YYYY-MM-DD.',
        },
      },
      required: ['period'],
    },
  },
  {
    name: 'remember_fact',
    description:
      'Simpan memori jangka panjang / preferensi / budget bulanan / profil untuk chat ini agar selalu diingat di percakapan & laporan berikutnya.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description:
            'Kunci singkat snake_case, misal: budget_makan_bulanan, budget_bulanan, tanggal_gajian, gaya_trading, nama_panggilan.',
        },
        value: {
          type: 'string',
          description: 'Nilai fakta/preferensi yang ingin diingat.',
        },
      },
      required: ['key', 'value'],
    },
  },
  {
    name: 'list_memories',
    description: 'Lihat semua memori jangka panjang & preferensi yang tersimpan di chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'forget_fact',
    description: 'Hapus memori jangka panjang berdasarkan key.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key memori yang ingin dihapus.' },
      },
      required: ['key'],
    },
  },
  {
    name: 'create_reminder',
    description:
      'Buat pengingat dinamis untuk chat ini (sekali atau berulang). Gunakan delay_minutes untuk waktu relatif seperti "30 menit lagi", atau remind_at_local untuk jadwal spesifik.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Isi pesan pengingat.' },
        delay_minutes: {
          type: 'number',
          description: 'Jumlah menit dari sekarang (misal 30 untuk "30 menit lagi", 120 untuk "2 jam lagi").',
        },
        remind_at_local: {
          type: 'string',
          description: 'Waktu lokal format "YYYY-MM-DD HH:mm" (24 jam) sesuai timezone bot.',
        },
        recurrence: {
          type: 'string',
          enum: ['none', 'daily', 'weekly', 'monthly'],
          description: 'Pengulangan pengingat. Default none.',
        },
      },
      required: ['message'],
    },
  },
  {
    name: 'list_reminders',
    description: 'Lihat daftar pengingat dinamis untuk chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'done', 'all'],
          description: 'Default pending.',
        },
      },
    },
  },
  {
    name: 'delete_reminder',
    description: 'Hapus pengingat dinamis berdasarkan ID.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'ID pengingat.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_price_alert',
    description:
      'Buat price alert crypto (BTC, ETH, SOL, dll dalam USD/USDT). Bot akan mengabari otomatis saat harga mencapai target.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        symbol: {
          type: 'string',
          description: 'Simbol crypto, misal: BTC, ETH, SOL, BNB, XRP, DOGE.',
        },
        direction: {
          type: 'string',
          enum: ['above', 'below'],
          description: 'above jika ingin dikabari saat harga naik >= target, below jika turun <= target.',
        },
        target_price: {
          type: 'number',
          description: 'Target harga dalam USD (USDT).',
        },
      },
      required: ['symbol', 'direction', 'target_price'],
    },
  },
  {
    name: 'list_price_alerts',
    description: 'Lihat daftar price alert crypto untuk chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['active', 'triggered', 'all'],
          description: 'Default active.',
        },
      },
    },
  },
  {
    name: 'delete_price_alert',
    description: 'Hapus price alert crypto berdasarkan ID.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'ID price alert.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'web_search',
    description:
      'Cari informasi terbaru secara real-time di internet menggunakan Google Search. Gunakan untuk berita terkini, alasan pergerakan market/BTC hari ini, jadwal FOMC, kurs terbaru, cuaca, atau fakta terbaru.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Kata kunci atau pertanyaan pencarian.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'summarize_group_chat',
    description:
      'Rangkum obrolan grup WhatsApp dalam beberapa jam terakhir (hanya untuk grup). Gunakan saat user bertanya grup bahas apa atau minta rangkuman chat grup.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        hours: {
          type: 'number',
          description: 'Rentang jam terakhir yang ingin dirangkum (1 sampai 168, default 24).',
        },
      },
    },
  },
  {
    name: 'send_btc_chart',
    description:
      'Generate dan kirim gambar grafik harga BTC/USDT + EMA20 langsung ke WhatsApp. Gunakan saat user minta chart/grafik BTC.',
    parametersJsonSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'send_finance_chart',
    description:
      'Generate dan kirim gambar grafik pie/doughnut pengeluaran per kategori untuk chat ini langsung ke WhatsApp.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: ['today', 'week', 'month'],
          description: 'Periode grafik pengeluaran: today, week, atau month (default month).',
        },
      },
      required: ['period'],
    },
  },
  {
    name: 'create_poll',
    description:
      'Buat dan kirim WhatsApp Poll interaktif (voting) ke chat atau grup ini. Gunakan saat user minta buat poll, voting, atau pilihan interaktif.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'Pertanyaan atau judul poll.',
        },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: 'Daftar pilihan poll (minimal 2, maksimal 12 pilihan berbeda).',
        },
        max_answer: {
          type: 'number',
          description: 'Jumlah maksimal pilihan per orang (1 untuk pilih satu, default 1).',
        },
      },
      required: ['question', 'options'],
    },
  },
  {
    name: 'get_poll_results',
    description:
      'Ambil hasil suara (tally & daftar pemilih beserta nomor WA) dari poll terakhir di chat/grup ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        poll_wa_id: {
          type: 'string',
          description: 'Opsional ID pesan poll tertentu. Kosongkan untuk poll terakhir.',
        },
      },
    },
  },
  {
    name: 'request_reset_transactions_poll',
    description:
      'Kirim Poll Konfirmasi 1-tap sebelum menghapus seluruh transaksi keuangan hari ini atau semua periode di chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['today', 'all'],
          description: 'today untuk hapus transaksi hari ini saja, all untuk semua periode.',
        },
      },
      required: ['scope'],
    },
  },
  {
    name: 'get_group_members',
    description:
      'Ambil daftar anggota grup WhatsApp saat ini (nama, nomor telepon, dan format @mention) dari GOWA. Gunakan saat split bill, menagih patungan, atau ingin men-tag (@mention) anggota grup.',
    parametersJsonSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'send_voice_note',
    description:
      'Ubah teks bahasa Indonesia menjadi suara (Gemini TTS) dan kirim sebagai Voice Note (PTT) ke chat ini. Gunakan saat user minta dibacakan atau minta balasan Voice Note.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        spoken_text: {
          type: 'string',
          description:
            'Naskah lisan bahasa Indonesia yang natural, ramah, tanpa markdown/URL (maksimal ~120 kata).',
        },
      },
      required: ['spoken_text'],
    },
  },
  {
    name: 'search_contacts',
    description:
      'Cari kontak WhatsApp pemilik akun berdasarkan nama atau nomor telepon (khusus Personal Chat).',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Nama atau potongan nomor telepon kontak yang dicari.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'request_outbound_message_poll',
    description:
      'Siapkan pengiriman atau penjadwalan pesan WhatsApp ke kontak/nomor lain melalui Poll Konfirmasi 1-tap (khusus Personal Chat). Pesan baru dikirim setelah user menyetujui Poll.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        recipient_jid_or_phone: {
          type: 'string',
          description: 'Nomor telepon (mis. 628123456789) atau JID tujuan.',
        },
        recipient_label: {
          type: 'string',
          description: 'Nama tampilan kontak tujuan, misal "Pak Budi".',
        },
        message: {
          type: 'string',
          description: 'Isi pesan WhatsApp yang akan dikirim.',
        },
        delay_minutes: {
          type: 'number',
          description: 'Opsional tunda pengiriman N menit dari sekarang. Kosongkan jika kirim segera atau pakai send_at_local.',
        },
        send_at_local: {
          type: 'string',
          description: 'Opsional jadwal kirim format "YYYY-MM-DD HH:mm" sesuai timezone bot.',
        },
      },
      required: ['recipient_jid_or_phone', 'recipient_label', 'message'],
    },
  },
  {
    name: 'list_scheduled_messages',
    description: 'Lihat daftar pesan keluar terjadwal (khusus Personal Chat).',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'sent', 'cancelled', 'all'],
          description: 'Default pending.',
        },
      },
    },
  },
  {
    name: 'cancel_scheduled_message',
    description: 'Batalkan pesan keluar terjadwal berdasarkan ID (khusus Personal Chat).',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'ID pesan terjadwal.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'set_response_style',
    description:
      'Ubah gaya bahasa / nada respon bot untuk chat ini: profesional, kasual, to_the_point, atau humoris.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        style: {
          type: 'string',
          enum: ['profesional', 'kasual', 'to_the_point', 'humoris'],
          description:
            'profesional (formal & sopan), kasual (santai ala Gen Z & nggak kaku), to_the_point (singkat & langsung inti), humoris (santai ala Gen Z, receh & witty).',
        },
      },
      required: ['style'],
    },
  },
  {
    name: 'update_subscription',
    description:
      'Aktifkan atau nonaktifkan jadwal otomatis (analisa BTC tiap 3 jam, laporan keuangan harian 23:00, pengingat tagihan, atau kurator Threads harian) untuk chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        feature: {
          type: 'string',
          enum: ['btc', 'finance_report', 'bill_reminder', 'threads', 'all'],
        },
        enabled: { type: 'boolean' },
      },
      required: ['feature', 'enabled'],
    },
  },
  {
    name: 'add_affiliate_product',
    description:
      'Simpan produk beserta link affiliate ke katalog untuk bahan kurasi konten Threads.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Nama produk atau layanan, misal: Lampu Monitor Baseus.',
        },
        niche: {
          type: 'string',
          description: 'Opsional kategori singkat (default Shopee).',
        },
        affiliate_url: {
          type: 'string',
          description: 'URL link affiliate lengkap diawali http:// atau https://.',
        },
        selling_points: {
          type: 'string',
          description: 'Ringkasan keunggulan, manfaat utama, atau kisaran harga produk.',
        },
      },
      required: ['name', 'affiliate_url', 'selling_points'],
    },
  },
  {
    name: 'list_affiliate_products',
    description: 'Lihat daftar katalog produk & link affiliate yang tersimpan di chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'delete_affiliate_product',
    description: 'Hapus produk affiliate dari katalog berdasarkan ID.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'ID produk affiliate.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_threads_draft',
    description:
      'Buat konten Threads Shopee Affiliate. Set auto_publish=true jika user minta langsung diposting ke Threads sekarang tanpa review; default false (kirim kartu review interaktif ke WhatsApp).',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description:
            'Opsional topik/sudut pandang utas. Kosongkan agar otomatis memilih giliran stok produk Shopee.',
        },
        product_id: {
          type: 'number',
          description: 'Opsional ID produk spesifik dari katalog.',
        },
        auto_publish: {
          type: 'boolean',
          description: 'True jika user eksplisit meminta langsung tayang/posting sekarang tanpa review.',
        },
      },
    },
  },
  {
    name: 'get_threads_insights',
    description:
      'Cek performa (views, likes, replies, reposts) post Threads yang sudah tayang dan kirim kartu insights interaktif.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        post_id: {
          type: 'number',
          description: 'Opsional ID post lokal. Kosongkan untuk post tayang terbaru.',
        },
      },
    },
  },
];

interface ToolRuntimeDeps {
  db: AppDatabase;
  ai: GoogleGenAI;
  gowa: GowaClient;
  model: string;
  timeZone: string;
  ttsModel?: string;
  ttsVoice?: string;
  threadsClient?: ThreadsClient;
  threadsAutoLinkMinViews?: number;
  threadsAutoLinkMaxWaitMinutes?: number;
}

export async function executeAssistantTool(
  deps: ToolRuntimeDeps,
  ctx: AssistantContext,
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const { db, ai, gowa, model, timeZone } = deps;
  const today = getTodayDate(timeZone);

  switch (name) {
    case 'record_transaction': {
      const type = args.type === 'income' ? 'income' : 'expense';
      const amount = Number(args.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return { error: 'Nominal harus lebih dari 0.' };
      }
      const tx = addTransaction(db, {
        chat_id: ctx.chatId,
        sender_jid: ctx.senderJid,
        sender_name: ctx.senderName,
        type,
        amount,
        category: String(args.category ?? 'Lainnya'),
        description: String(args.description ?? 'Transaksi'),
        occurred_date:
          typeof args.occurred_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.occurred_date)
            ? args.occurred_date
            : today,
      });
      ctx.onEntityCreated?.({ entityType: 'transaction', entityId: tx.id });
      return { success: true, transaction: tx };
    }

    case 'get_finance_summary': {
      let startDate: string;
      let endDate: string;
      let label: string;
      if (
        typeof args.start_date === 'string' &&
        typeof args.end_date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(args.start_date) &&
        /^\d{4}-\d{2}-\d{2}$/.test(args.end_date)
      ) {
        startDate = args.start_date;
        endDate = args.end_date;
        label = 'Kustom';
      } else {
        const range = resolvePeriodRange(String(args.period ?? ''), today, 'today');
        startDate = range.startDate ?? today;
        endDate = range.endDate ?? today;
        label = range.label;
      }
      const report = formatFinanceReport(db, ctx.chatId, label, startDate, endDate);
      return { success: true, report };
    }

    case 'list_transactions': {
      const limit = typeof args.limit === 'number' ? args.limit : 15;
      const range = resolvePeriodRange(String(args.period ?? ''), today, 'all');
      const transactions = listTransactions(db, ctx.chatId, {
        startDate: range.startDate,
        endDate: range.endDate,
        limit,
      });
      return { success: true, transactions };
    }

    case 'delete_transaction': {
      const id = Number(args.id);
      const deleted = deleteTransaction(db, ctx.chatId, id);
      return { success: deleted, id };
    }

    case 'add_bill': {
      const dueDate = String(args.due_date ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
        return { error: 'Format due_date harus YYYY-MM-DD.' };
      }
      const recurrenceRaw = String(args.recurrence ?? 'none');
      const recurrence: Recurrence =
        recurrenceRaw === 'weekly' || recurrenceRaw === 'monthly' || recurrenceRaw === 'yearly'
          ? recurrenceRaw
          : 'none';
      const bill = addBill(db, {
        chat_id: ctx.chatId,
        name: String(args.name ?? 'Tagihan'),
        amount: typeof args.amount === 'number' && args.amount > 0 ? args.amount : null,
        due_date: dueDate,
        recurrence,
        remind_days_before:
          typeof args.remind_days_before === 'number'
            ? Math.max(0, Math.floor(args.remind_days_before))
            : 3,
        notes: typeof args.notes === 'string' ? args.notes : null,
      });
      ctx.onEntityCreated?.({ entityType: 'bill', entityId: bill.id });
      return { success: true, bill };
    }

    case 'list_bills': {
      const status =
        args.status === 'paid' || args.status === 'all' ? args.status : 'pending';
      const bills = listBills(db, ctx.chatId, status);
      return { success: true, bills };
    }

    case 'mark_bill_paid': {
      const id = Number(args.id);
      const res = markBillPaid(db, ctx.chatId, id);
      if (!res) {
        return { success: false, error: `Tagihan #${id} tidak ditemukan.` };
      }
      let loggedExpense = null;
      if (args.log_as_expense && res.bill.amount !== null && res.bill.amount > 0) {
        loggedExpense = addTransaction(db, {
          chat_id: ctx.chatId,
          sender_jid: ctx.senderJid,
          sender_name: ctx.senderName,
          type: 'expense',
          amount: res.bill.amount,
          category: 'Tagihan',
          description: `Pembayaran tagihan: ${res.bill.name}`,
          occurred_date: today,
        });
        ctx.onEntityCreated?.({
          entityType: 'transaction',
          entityId: loggedExpense.id,
        });
      }
      return {
        success: true,
        bill: res.bill,
        nextDueDate: res.nextDueDate,
        loggedExpense,
      };
    }

    case 'delete_bill': {
      const id = Number(args.id);
      const deleted = deleteBill(db, ctx.chatId, id);
      return { success: deleted, id };
    }

    case 'get_btc_analysis': {
      const snapshot = await fetchBtcMarketSnapshot();
      return {
        success: true,
        fetchedAt: getCurrentDateTimeString(timeZone),
        snapshot,
      };
    }

    case 'export_transactions_csv': {
      let startDate: string | undefined;
      let endDate: string | undefined;
      let periodLabel: string;
      let fileSlug: string;

      if (
        typeof args.start_date === 'string' &&
        typeof args.end_date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(args.start_date) &&
        /^\d{4}-\d{2}-\d{2}$/.test(args.end_date)
      ) {
        startDate = args.start_date;
        endDate = args.end_date;
        periodLabel = `${startDate} s/d ${endDate}`;
        fileSlug = `${startDate}_${endDate}`;
      } else {
        const range = resolvePeriodRange(String(args.period ?? ''), today, 'month');
        startDate = range.startDate;
        endDate = range.endDate;
        periodLabel = range.label;
        fileSlug = range.fileSlug;
      }

      const exported = await exportFinanceCsv(db, gowa, {
        chatId: ctx.chatId,
        periodLabel,
        startDate,
        endDate,
        fileSlug,
      });
      if (exported.count === 0) {
        return {
          success: false,
          message: `Belum ada transaksi pada periode ${periodLabel}.`,
        };
      }
      return {
        success: true,
        count: exported.count,
        filename: exported.filename,
        totalIncome: exported.totalIncome,
        totalExpense: exported.totalExpense,
      };
    }

    case 'remember_fact': {
      const mem = setMemory(db, ctx.chatId, String(args.key ?? ''), String(args.value ?? ''));
      return { success: true, memory: mem };
    }

    case 'list_memories': {
      const memories = listMemories(db, ctx.chatId, 30);
      return { success: true, memories };
    }

    case 'forget_fact': {
      const deleted = deleteMemory(db, ctx.chatId, String(args.key ?? ''));
      return { success: deleted, key: String(args.key ?? '') };
    }

    case 'create_reminder': {
      const message = String(args.message ?? '').trim();
      if (!message) {
        return { error: 'Pesan pengingat tidak boleh kosong.' };
      }
      let remindAtUtc: string;
      if (
        typeof args.delay_minutes === 'number' &&
        Number.isFinite(args.delay_minutes) &&
        args.delay_minutes > 0
      ) {
        remindAtUtc = new Date(Date.now() + args.delay_minutes * 60_000).toISOString();
      } else if (typeof args.remind_at_local === 'string' && args.remind_at_local.trim()) {
        remindAtUtc = localDateTimeToUtcIso(args.remind_at_local, timeZone);
      } else {
        return {
          error: 'Harus menyertakan delay_minutes atau remind_at_local (YYYY-MM-DD HH:mm).',
        };
      }

      const recRaw = String(args.recurrence ?? 'none');
      const recurrence: ReminderRecurrence =
        recRaw === 'daily' || recRaw === 'weekly' || recRaw === 'monthly' ? recRaw : 'none';

      const reminder = addReminder(db, {
        chat_id: ctx.chatId,
        message,
        remind_at: remindAtUtc,
        recurrence,
      });
      ctx.onEntityCreated?.({
        entityType: 'reminder',
        entityId: reminder.id,
        meta: reminder.message,
      });
      return {
        success: true,
        reminder,
        scheduledLocal: formatUtcIsoToLocal(reminder.remind_at, timeZone),
      };
    }

    case 'list_reminders': {
      const status =
        args.status === 'done' || args.status === 'all' ? args.status : 'pending';
      const reminders = listReminders(db, ctx.chatId, status).map((r) => ({
        ...r,
        scheduledLocal: formatUtcIsoToLocal(r.remind_at, timeZone),
      }));
      return { success: true, reminders };
    }

    case 'delete_reminder': {
      const id = Number(args.id);
      const deleted = deleteReminder(db, ctx.chatId, id);
      return { success: deleted, id };
    }

    case 'create_price_alert': {
      const direction: AlertDirection = args.direction === 'below' ? 'below' : 'above';
      const alert = addPriceAlert(db, {
        chat_id: ctx.chatId,
        symbol: String(args.symbol ?? 'BTC'),
        direction,
        target_price: Number(args.target_price),
      });
      return { success: true, alert };
    }

    case 'list_price_alerts': {
      const status =
        args.status === 'triggered' || args.status === 'all' ? args.status : 'active';
      const alerts = listPriceAlerts(db, ctx.chatId, status);
      return { success: true, alerts };
    }

    case 'delete_price_alert': {
      const id = Number(args.id);
      const deleted = deletePriceAlert(db, ctx.chatId, id);
      return { success: deleted, id };
    }

    case 'web_search': {
      const result = await searchWebWithGemini(ai, model, String(args.query ?? ''), timeZone);
      return {
        success: true,
        answer: result.answer,
        sources: result.sources,
      };
    }

    case 'summarize_group_chat': {
      if (!ctx.isGroup) {
        return {
          success: false,
          error: 'Fitur rangkuman obrolan grup hanya tersedia di dalam grup WhatsApp.',
        };
      }
      const hours = typeof args.hours === 'number' ? args.hours : 24;
      const summary = await summarizeGroupChat(db, ai, model, ctx.chatId, hours, timeZone);
      return { success: true, summary };
    }

    case 'send_btc_chart': {
      const res = await sendBtcChart(gowa, ctx.chatId, timeZone);
      return {
        success: true,
        sent: true,
        latestPrice: res.latestPrice,
        changePct: res.changePct,
      };
    }

    case 'send_finance_chart': {
      const range = resolvePeriodRange(String(args.period ?? ''), today, 'month');
      const res = await sendFinanceChart(db, gowa, {
        chatId: ctx.chatId,
        periodLabel: range.label,
        startDate: range.startDate ?? today,
        endDate: range.endDate ?? today,
      });
      if (!res.hasData) {
        return {
          success: false,
          message: `Belum ada data pengeluaran pada periode ${range.label} untuk dibuat grafiknya.`,
        };
      }
      return {
        success: true,
        sent: true,
        totalExpense: res.totalExpense,
        totalIncome: res.totalIncome,
      };
    }

    case 'create_poll': {
      const optionsRaw = Array.isArray(args.options)
        ? args.options.map((o) => String(o))
        : [];
      const poll = await createGroupVotingPoll(db, gowa, {
        chatId: ctx.chatId,
        question: String(args.question ?? ''),
        options: optionsRaw,
        maxAnswer: typeof args.max_answer === 'number' ? args.max_answer : 1,
      });
      return {
        success: true,
        poll_wa_id: poll.poll_wa_id,
        question: poll.question,
        options: poll.options,
      };
    }

    case 'get_poll_results': {
      const poll =
        typeof args.poll_wa_id === 'string' && args.poll_wa_id.trim()
          ? getPollById(db, ctx.chatId, args.poll_wa_id.trim())
          : getLatestGroupPoll(db, ctx.chatId);
      if (!poll) {
        return {
          success: false,
          message: 'Belum ada poll voting yang tercatat di chat ini.',
        };
      }
      const votes = getPollVotes(db, ctx.chatId, poll.poll_wa_id);
      const summary = summarizePollTally(poll, votes);
      return {
        success: true,
        poll_wa_id: poll.poll_wa_id,
        question: poll.question,
        totalVoters: summary.totalVoters,
        tally: summary.tally,
      };
    }

    case 'request_reset_transactions_poll': {
      const scope = args.scope === 'all' ? 'all' : 'today';
      const pollId = await sendResetApprovalPoll(db, gowa, ctx.chatId, scope);
      return {
        success: true,
        poll_wa_id: pollId,
        scope,
        note: 'Poll konfirmasi sudah dikirim, minta user tap opsi persetujuan.',
      };
    }

    case 'get_group_members': {
      if (!ctx.isGroup) {
        return {
          success: false,
          error: 'Daftar anggota grup hanya tersedia di dalam grup WhatsApp.',
        };
      }
      const members = await fetchGroupRoster(db, gowa, ctx.chatId);
      return {
        success: true,
        count: members.length,
        members,
      };
    }

    case 'send_voice_note': {
      const spokenText = String(args.spoken_text ?? '').trim();
      if (!spokenText) {
        return { error: 'spoken_text tidak boleh kosong.' };
      }
      const sent = await sendVoiceNoteReply(ai, gowa, {
        chatId: ctx.chatId,
        spokenText,
        ttsModel: deps.ttsModel ?? 'gemini-2.5-flash-preview-tts',
        voiceName: deps.ttsVoice ?? 'Kore',
      });
      return {
        success: true,
        sent: true,
        pttUsed: sent.pttUsed,
        messageId: sent.messageId,
      };
    }

    case 'search_contacts': {
      if (ctx.isGroup) {
        return {
          success: false,
          error: 'Pencarian kontak pribadi hanya diizinkan di Personal Chat.',
        };
      }
      const contacts = await searchContacts(gowa, String(args.query ?? ''), 10);
      return { success: true, count: contacts.length, contacts };
    }

    case 'request_outbound_message_poll': {
      if (ctx.isGroup) {
        return {
          success: false,
          error: 'Pengiriman pesan ke kontak lain hanya diizinkan dari Personal Chat.',
        };
      }
      const targetJid = normalizeRecipientJid(
        String(args.recipient_jid_or_phone ?? '')
      );
      if (!targetJid) {
        return {
          error:
            'Nomor/JID tujuan tidak valid. Gunakan nomor internasional seperti 628123456789 atau panggil search_contacts dulu.',
        };
      }
      const outMsg = String(args.message ?? '').trim();
      if (!outMsg) {
        return { error: 'Isi pesan tidak boleh kosong.' };
      }

      let sendAtUtc: string | null = null;
      if (
        typeof args.delay_minutes === 'number' &&
        Number.isFinite(args.delay_minutes) &&
        args.delay_minutes > 0
      ) {
        sendAtUtc = new Date(Date.now() + args.delay_minutes * 60_000).toISOString();
      } else if (
        typeof args.send_at_local === 'string' &&
        args.send_at_local.trim()
      ) {
        sendAtUtc = localDateTimeToUtcIso(args.send_at_local, timeZone);
      }

      const pollId = await sendOutboundMessageApprovalPoll(db, gowa, {
        requesterChatId: ctx.chatId,
        targetJid,
        targetLabel: String(args.recipient_label ?? targetJid).trim() || targetJid,
        message: outMsg,
        sendAtUtc,
        timeZone,
      });

      return {
        success: true,
        poll_wa_id: pollId,
        targetJid,
        scheduledLocal: sendAtUtc
          ? formatUtcIsoToLocal(sendAtUtc, timeZone)
          : 'Sekarang (Segera)',
        note: 'Poll konfirmasi sudah dikirim. Minta user tap persetujuan pada Poll tersebut.',
      };
    }

    case 'list_scheduled_messages': {
      if (ctx.isGroup) {
        return {
          success: false,
          error: 'Daftar pesan terjadwal hanya tersedia di Personal Chat.',
        };
      }
      const status =
        args.status === 'sent' ||
        args.status === 'cancelled' ||
        args.status === 'all'
          ? args.status
          : 'pending';
      const items = listScheduledMessages(db, ctx.chatId, status).map((m) => ({
        ...m,
        scheduledLocal: formatUtcIsoToLocal(m.send_at, timeZone),
      }));
      return { success: true, items };
    }

    case 'cancel_scheduled_message': {
      if (ctx.isGroup) {
        return {
          success: false,
          error: 'Pembatalan pesan terjadwal hanya tersedia di Personal Chat.',
        };
      }
      const id = Number(args.id);
      const cancelled = cancelScheduledMessage(db, ctx.chatId, id);
      return { success: cancelled, id };
    }

    case 'set_response_style': {
      const style = parseResponseStyle(String(args.style ?? ''));
      if (!style) {
        return {
          error:
            'Gaya bahasa tidak valid. Pilih: profesional, kasual, to_the_point, atau humoris.',
        };
      }
      setResponseStyle(db, ctx.chatId, style);
      return {
        success: true,
        style,
        label: RESPONSE_STYLE_META[style].label,
      };
    }

    case 'update_subscription': {
      const featureRaw = String(args.feature ?? '');
      const valid: Array<SubscriptionFeature | 'all'> = [
        'btc',
        'finance_report',
        'bill_reminder',
        'threads',
        'all',
      ];
      if (!valid.includes(featureRaw as SubscriptionFeature | 'all')) {
        return { error: `Fitur tidak valid: ${featureRaw}` };
      }
      const sub = setSubscription(
        db,
        ctx.chatId,
        featureRaw as SubscriptionFeature | 'all',
        Boolean(args.enabled)
      );
      return { success: true, subscription: sub };
    }

    case 'add_affiliate_product': {
      const affiliateUrl = String(args.affiliate_url ?? '').trim();
      if (!/^https?:\/\//i.test(affiliateUrl)) {
        return { error: 'affiliate_url harus berupa URL valid (http/https).' };
      }
      const product = addAffiliateProduct(db, {
        chat_id: ctx.chatId,
        name: String(args.name ?? '').trim() || 'Produk Shopee',
        niche: String(args.niche ?? '').trim() || 'Shopee',
        affiliate_url: affiliateUrl,
        selling_points: String(args.selling_points ?? '').trim() || '-',
      });
      return { success: true, product };
    }

    case 'list_affiliate_products': {
      const products = listAffiliateProducts(db, ctx.chatId);
      return { success: true, count: products.length, products };
    }

    case 'delete_affiliate_product': {
      const id = Number(args.id);
      const deleted = deleteAffiliateProduct(db, ctx.chatId, id);
      return { success: deleted, id };
    }

    case 'create_threads_draft': {
      const topic =
        typeof args.topic === 'string' && args.topic.trim()
          ? args.topic.trim()
          : undefined;
      const productId =
        typeof args.product_id === 'number' && Number.isInteger(args.product_id)
          ? args.product_id
          : undefined;
      const autoPublish = Boolean(args.auto_publish);
      const threads =
        deps.threadsClient ?? new ThreadsClient({ userId: '', accessToken: '' });

      if (autoPublish && threads.isConfigured()) {
        const published = await generateAndAutoPublish({
          db,
          gowa,
          ai,
          threads,
          model,
          timeZone,
          chatId: ctx.chatId,
          topic,
          autoLinkMinViews: deps.threadsAutoLinkMinViews ?? 50,
          maxWaitMinutes: deps.threadsAutoLinkMaxWaitMinutes ?? 30,
          headerPrefix: '🚀 Post Otomatis Tayang!',
        });
        return {
          success: true,
          published: true,
          post_id: published.id,
          permalink: published.permalink,
          note: 'Post sudah langsung tayang ke Threads dan kartu konfirmasi sudah dikirim ke WhatsApp. Balas 1 kalimat singkat saja.',
        };
      }

      const draft = await generateAndStoreCuratedDraft(
        {
          db,
          ai,
          model,
          timeZone,
          autoLinkMinViews: deps.threadsAutoLinkMinViews ?? 50,
        },
        { chatId: ctx.chatId, topic, productId }
      );
      const waId = await sendDraftReviewInteractive(
        { db, gowa },
        ctx.chatId,
        draft
      );
      return {
        success: true,
        draft_id: draft.id,
        topic: draft.topic,
        post_count: draft.posts.length,
        has_affiliate_reply: Boolean(draft.affiliate_reply_text),
        interactive_message_id: waId ?? null,
        note: 'Kartu review interaktif sudah dikirim ke WhatsApp. Balas 1 kalimat singkat meminta user tap tombol Approve / Revisi / Reject (jangan tulis ulang isi utas).',
      };
    }

    case 'get_threads_insights': {
      const postId =
        typeof args.post_id === 'number' && Number.isInteger(args.post_id)
          ? args.post_id
          : undefined;
      const threads =
        deps.threadsClient ?? new ThreadsClient({ userId: '', accessToken: '' });

      if (threads.isConfigured()) {
        await sendPostInsightsInteractive({ db, gowa, threads }, ctx.chatId, postId);
        return {
          success: true,
          sent_interactive_card: true,
          note: 'Kartu insights interaktif sudah dikirim ke chat.',
        };
      }

      const stored = listThreadPosts(db, ctx.chatId, {
        status: 'published',
        limit: 5,
      });
      return {
        success: true,
        configured: false,
        stored_posts: stored,
        note: 'THREADS_USER_ID / THREADS_ACCESS_TOKEN belum diisi, menampilkan metrik terakhir di database.',
      };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}
