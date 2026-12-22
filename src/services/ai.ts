import { GoogleGenAI, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import type { AppDatabase } from '../db/index.js';
import {
  addTransaction,
  deleteTransaction,
  listTransactions,
} from '../db/transactions.js';
import { addBill, deleteBill, listBills, markBillPaid } from '../db/bills.js';
import { getRecentMessages } from '../db/messages.js';
import { setSubscription, type SubscriptionFeature } from '../db/chats.js';
import {
  addDays,
  getCurrentDateTimeString,
  getMonthStart,
  getTodayDate,
  type Recurrence,
} from '../utils/date.js';
import { formatFinanceReport } from './finance.js';
import { generateBtcAnalysis } from './btc.js';

export interface AssistantContext {
  chatId: string;
  isGroup: boolean;
  senderJid: string;
  senderName: string;
  userText: string;
  quotedBody?: string;
}

const TOOL_DECLARATIONS: FunctionDeclaration[] = [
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
    name: 'update_subscription',
    description:
      'Aktifkan atau nonaktifkan jadwal otomatis (analisa BTC tiap 3 jam, laporan keuangan harian 23:00, pengingat tagihan) untuk chat ini.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        feature: {
          type: 'string',
          enum: ['btc', 'finance_report', 'bill_reminder', 'all'],
        },
        enabled: { type: 'boolean' },
      },
      required: ['feature', 'enabled'],
    },
  },
];

export class AssistantService {
  constructor(
    private readonly db: AppDatabase,
    private readonly ai: GoogleGenAI,
    private readonly model: string,
    private readonly timeZone: string
  ) {}

  private buildSystemInstruction(ctx: AssistantContext): string {
    const today = getTodayDate(this.timeZone);
    const nowStr = getCurrentDateTimeString(this.timeZone);
    return [
      'Kamu adalah asisten AI pribadi di WhatsApp berbahasa Indonesia yang ramah, ringkas, dan praktis.',
      `Waktu sekarang: ${nowStr} (${this.timeZone}), tanggal ISO: ${today}.`,
      `Jenis chat: ${ctx.isGroup ? 'Grup WhatsApp' : 'Personal Chat'}.`,
      `Pengirim pesan saat ini: ${ctx.senderName}.`,
      '',
      'Aturan format WhatsApp:',
      '- Gunakan *teks* untuk bold, _teks_ untuk italic, dan bullet •.',
      '- Jangan gunakan markdown heading (#) atau tabel markdown.',
      '- Buat jawaban singkat, rapi, dan mudah dibaca di layar HP.',
      '',
      'Aturan penggunaan tool:',
      '- Selalu gunakan tool untuk mencatat/menghapus transaksi, melihat ringkasan keuangan, mengelola tagihan, mengambil analisa BTC, dan mengubah langganan jadwal otomatis.',
      '- Jika user menyebutkan nominal seperti "25rb", "50k", "1.5jt", konversi menjadi angka Rupiah penuh (25000, 50000, 1500000).',
      '- Jika user bilang sudah membayar tagihan tanpa menyebutkan ID, panggil list_bills terlebih dahulu untuk menemukan ID yang cocok.',
      '- Jika user meminta analisa BTC, panggil get_btc_analysis dan sampaikan hasilnya.',
      '- Jangan pernah mengarang data transaksi, saldo, tagihan, atau harga BTC.',
    ].join('\n');
  }

  private async executeTool(
    ctx: AssistantContext,
    name: string,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const today = getTodayDate(this.timeZone);

    switch (name) {
      case 'record_transaction': {
        const type = args.type === 'income' ? 'income' : 'expense';
        const amount = Number(args.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
          return { error: 'Nominal harus lebih dari 0.' };
        }
        const tx = addTransaction(this.db, {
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
        return { success: true, transaction: tx };
      }

      case 'get_finance_summary': {
        let startDate = today;
        let endDate = today;
        let label = 'Hari Ini';
        if (
          typeof args.start_date === 'string' &&
          typeof args.end_date === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(args.start_date) &&
          /^\d{4}-\d{2}-\d{2}$/.test(args.end_date)
        ) {
          startDate = args.start_date;
          endDate = args.end_date;
          label = 'Kustom';
        } else if (args.period === 'week') {
          startDate = addDays(today, -6);
          label = '7 Hari Terakhir';
        } else if (args.period === 'month') {
          startDate = getMonthStart(today);
          label = 'Bulan Ini';
        }
        const report = formatFinanceReport(this.db, ctx.chatId, label, startDate, endDate, true);
        return { success: true, report };
      }

      case 'list_transactions': {
        const limit = typeof args.limit === 'number' ? args.limit : 15;
        let startDate: string | undefined;
        if (args.period === 'today') startDate = today;
        else if (args.period === 'week') startDate = addDays(today, -6);
        else if (args.period === 'month') startDate = getMonthStart(today);
        const transactions = listTransactions(this.db, ctx.chatId, {
          startDate,
          endDate: startDate ? today : undefined,
          limit,
        });
        return { success: true, transactions };
      }

      case 'delete_transaction': {
        const id = Number(args.id);
        const deleted = deleteTransaction(this.db, ctx.chatId, id);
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
        const bill = addBill(this.db, {
          chat_id: ctx.chatId,
          name: String(args.name ?? 'Tagihan'),
          amount: typeof args.amount === 'number' && args.amount > 0 ? args.amount : null,
          due_date: dueDate,
          recurrence,
          remind_days_before:
            typeof args.remind_days_before === 'number' ? Math.max(0, Math.floor(args.remind_days_before)) : 3,
          notes: typeof args.notes === 'string' ? args.notes : null,
        });
        return { success: true, bill };
      }

      case 'list_bills': {
        const status =
          args.status === 'paid' || args.status === 'all' ? args.status : 'pending';
        const bills = listBills(this.db, ctx.chatId, status);
        return { success: true, bills };
      }

      case 'mark_bill_paid': {
        const id = Number(args.id);
        const res = markBillPaid(this.db, ctx.chatId, id);
        if (!res) {
          return { success: false, error: `Tagihan #${id} tidak ditemukan.` };
        }
        let loggedExpense = null;
        if (args.log_as_expense && res.bill.amount !== null && res.bill.amount > 0) {
          loggedExpense = addTransaction(this.db, {
            chat_id: ctx.chatId,
            sender_jid: ctx.senderJid,
            sender_name: ctx.senderName,
            type: 'expense',
            amount: res.bill.amount,
            category: 'Tagihan',
            description: `Pembayaran tagihan: ${res.bill.name}`,
            occurred_date: today,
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
        const deleted = deleteBill(this.db, ctx.chatId, id);
        return { success: deleted, id };
      }

      case 'get_btc_analysis': {
        const analysis = await generateBtcAnalysis(this.ai, this.model, this.timeZone);
        return { success: true, analysis };
      }

      case 'update_subscription': {
        const featureRaw = String(args.feature ?? '');
        const valid: Array<SubscriptionFeature | 'all'> = [
          'btc',
          'finance_report',
          'bill_reminder',
          'all',
        ];
        if (!valid.includes(featureRaw as SubscriptionFeature | 'all')) {
          return { error: `Fitur tidak valid: ${featureRaw}` };
        }
        const sub = setSubscription(
          this.db,
          ctx.chatId,
          featureRaw as SubscriptionFeature | 'all',
          Boolean(args.enabled)
        );
        return { success: true, subscription: sub };
      }

      default:
        return { error: `Unknown tool: ${name}` };
    }
  }

  async reply(ctx: AssistantContext): Promise<string> {
    const history = getRecentMessages(this.db, ctx.chatId, 12);
    const contents: Content[] = history.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [
        {
          text:
            m.role === 'user' && ctx.isGroup && m.sender_name
              ? `[${m.sender_name}]: ${m.content}`
              : m.content,
        },
      ],
    }));

    const currentParts: string[] = [];
    if (ctx.quotedBody) {
      currentParts.push(`(Membalas pesan: "${ctx.quotedBody}")`);
    }
    currentParts.push(
      ctx.isGroup ? `[${ctx.senderName}]: ${ctx.userText}` : ctx.userText
    );
    contents.push({
      role: 'user',
      parts: [{ text: currentParts.join('\n') }],
    });

    const systemInstruction = this.buildSystemInstruction(ctx);
    const maxIterations = 5;

    for (let i = 0; i < maxIterations; i++) {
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
          result = await this.executeTool(ctx, name, args);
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
