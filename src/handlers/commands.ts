import type { GoogleGenAI } from '@google/genai';
import type { AppDatabase } from '../db/index.js';
import {
  getSubscription,
  setSubscription,
  type SubscriptionFeature,
} from '../db/chats.js';
import { addTransaction } from '../db/transactions.js';
import { listBills, markBillPaid } from '../db/bills.js';
import {
  addDays,
  formatIDR,
  getMonthStart,
  getTodayDate,
  parseIndonesianAmount,
} from '../utils/date.js';
import { generateBtcAnalysis } from '../services/btc.js';
import { formatFinanceReport } from '../services/finance.js';
import { formatBillsList } from '../services/bills.js';

export interface CommandContext {
  db: AppDatabase;
  ai: GoogleGenAI;
  model: string;
  timeZone: string;
  billReminderHour: number;
  chatId: string;
  senderJid: string;
  senderName: string;
  text: string;
}

const HELP_TEXT = [
  '*🤖 Panduan Asisten AI WhatsApp*',
  '',
  '*Perintah Cepat:*',
  '• `/help` — Tampilkan panduan ini',
  '• `/btc` — Analisa market Bitcoin (BTC) terbaru',
  '• `/catat <masuk|keluar> <nominal> <deskripsi>`',
  '  Contoh: `/catat keluar 35rb makan siang`',
  '• `/rekap [hari|minggu|bulan]` — Laporan keuangan',
  '• `/tagihan` — Daftar tagihan belum dibayar',
  '• `/bayar <id>` — Tandai tagihan sudah dibayar',
  '• `/subscribe <btc|report|tagihan|all>` — Aktifkan jadwal otomatis',
  '• `/unsubscribe <btc|report|tagihan|all>` — Matikan jadwal otomatis',
  '• `/status` — Lihat status langganan chat ini',
  '',
  '*Atau chat natural:*',
  '• _"Beli kopi 25rb dan parkir 5rb"_',
  '• _"Dapat gaji 8jt hari ini"_',
  '• _"Ingatkan bayar WiFi 350rb tiap tanggal 20"_',
  '• _"Gimana kondisi BTC sekarang?"_',
  '',
  '_Di grup, tag bot, reply pesan bot, atau gunakan prefix `/` atau `!ai`._',
].join('\n');

function parseFeatureArg(raw: string | undefined): SubscriptionFeature | 'all' | null {
  switch ((raw ?? '').toLowerCase()) {
    case 'btc':
      return 'btc';
    case 'report':
    case 'finance':
    case 'finance_report':
    case 'keuangan':
      return 'finance_report';
    case 'tagihan':
    case 'bill':
    case 'bills':
    case 'bill_reminder':
      return 'bill_reminder';
    case 'all':
    case 'semua':
      return 'all';
    default:
      return null;
  }
}

export async function handleCommand(ctx: CommandContext): Promise<string | null> {
  const trimmed = ctx.text.trim();
  if (!trimmed.startsWith('/')) return null;

  const [rawCmd, ...args] = trimmed.split(/\s+/);
  const cmd = rawCmd.toLowerCase();
  const today = getTodayDate(ctx.timeZone);

  switch (cmd) {
    case '/help':
    case '/start':
      return HELP_TEXT;

    case '/btc':
      return generateBtcAnalysis(ctx.ai, ctx.model, ctx.timeZone);

    case '/catat': {
      const direction = (args[0] ?? '').toLowerCase();
      const type =
        direction === 'masuk' || direction === 'income' || direction === 'pemasukan'
          ? 'income'
          : direction === 'keluar' || direction === 'expense' || direction === 'pengeluaran'
            ? 'expense'
            : null;
      const amount = args[1] ? parseIndonesianAmount(args[1]) : null;
      const description = args.slice(2).join(' ').trim();

      if (!type || !amount || !description) {
        return 'Format salah. Gunakan:\n`/catat <masuk|keluar> <nominal> <deskripsi>`\nContoh: `/catat keluar 50rb bensin`';
      }

      const tx = addTransaction(ctx.db, {
        chat_id: ctx.chatId,
        sender_jid: ctx.senderJid,
        sender_name: ctx.senderName,
        type,
        amount,
        category: type === 'income' ? 'Pemasukan' : 'Pengeluaran',
        description,
        occurred_date: today,
      });

      const label = type === 'income' ? 'Pemasukan' : 'Pengeluaran';
      return `✅ *${label} dicatat* (#${tx.id})\n• Nominal: *${formatIDR(tx.amount)}*\n• Keterangan: ${tx.description}\n• Tanggal: ${tx.occurred_date}`;
    }

    case '/rekap': {
      const period = (args[0] ?? 'hari').toLowerCase();
      if (period === 'minggu' || period === 'week') {
        return formatFinanceReport(
          ctx.db,
          ctx.chatId,
          '7 Hari Terakhir',
          addDays(today, -6),
          today,
          true
        );
      }
      if (period === 'bulan' || period === 'month') {
        return formatFinanceReport(
          ctx.db,
          ctx.chatId,
          'Bulan Ini',
          getMonthStart(today),
          today,
          true
        );
      }
      return formatFinanceReport(ctx.db, ctx.chatId, 'Hari Ini', today, today, true);
    }

    case '/tagihan': {
      const bills = listBills(ctx.db, ctx.chatId, 'pending');
      return formatBillsList(bills, today);
    }

    case '/bayar': {
      const id = Number.parseInt(args[0] ?? '', 10);
      if (!Number.isInteger(id) || id <= 0) {
        return 'Format salah. Gunakan: `/bayar <id>`\nLihat ID tagihan dengan `/tagihan`.';
      }
      const res = markBillPaid(ctx.db, ctx.chatId, id);
      if (!res) {
        return `Tagihan #${id} tidak ditemukan di chat ini.`;
      }
      const nextInfo = res.nextDueDate
        ? `\nJadwal berikutnya: *${res.nextDueDate}*`
        : '\nStatus: *Lunas*';
      return `✅ Tagihan *${res.bill.name}* (#${res.bill.id}) ditandai sudah dibayar.${nextInfo}`;
    }

    case '/subscribe':
    case '/unsubscribe': {
      const enabled = cmd === '/subscribe';
      const feature = parseFeatureArg(args[0]);
      if (!feature) {
        return `Format salah. Gunakan:\n\`${cmd} <btc|report|tagihan|all>\``;
      }
      const sub = setSubscription(ctx.db, ctx.chatId, feature, enabled);
      return [
        `✅ Langganan diperbarui (${enabled ? 'AKTIF' : 'NONAKTIF'}).`,
        '',
        `*Status Chat Ini:*`,
        `• Analisa BTC (tiap 3 jam): ${sub.btc_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Laporan Keuangan (23:00): ${sub.finance_report_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Pengingat Tagihan (${String(ctx.billReminderHour).padStart(2, '0')}:00): ${sub.bill_reminder_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
      ].join('\n');
    }

    case '/status': {
      const sub = getSubscription(ctx.db, ctx.chatId);
      return [
        '*ℹ️ Status Asisten Chat Ini*',
        `• Chat ID: \`${ctx.chatId}\``,
        `• Timezone: ${ctx.timeZone}`,
        '',
        '*Jadwal Otomatis:*',
        `• Analisa BTC (tiap 3 jam): ${sub.btc_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Laporan Keuangan (23:00): ${sub.finance_report_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Pengingat Tagihan (${String(ctx.billReminderHour).padStart(2, '0')}:00): ${sub.bill_reminder_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
      ].join('\n');
    }

    default:
      return null;
  }
}
