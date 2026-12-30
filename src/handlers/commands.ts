import type { GoogleGenAI } from '@google/genai';
import type { AppDatabase } from '../db/index.js';
import {
  getSubscription,
  parseResponseStyle,
  RESPONSE_STYLE_META,
  setResponseStyle,
  setSubscription,
  setThreadsScheduleMode,
  type SubscriptionFeature,
} from '../db/chats.js';
import { addTransaction } from '../db/transactions.js';
import type { CreatedEntity } from '../db/message-actions.js';
import { listBills, markBillPaid } from '../db/bills.js';
import { deleteMemory, listMemories } from '../db/memories.js';
import { deleteReminder, listReminders } from '../db/reminders.js';
import {
  addPriceAlert,
  deletePriceAlert,
  listPriceAlerts,
  type AlertDirection,
} from '../db/price-alerts.js';
import {
  formatIDR,
  formatUSD,
  getTodayDate,
  parseIndonesianAmount,
  resolvePeriodRange,
} from '../utils/date.js';
import { generateBtcAnalysis } from '../services/btc.js';
import { exportFinanceCsv, formatFinanceReport } from '../services/finance.js';
import { formatBillsList } from '../services/bills.js';
import {
  formatMemoriesList,
  formatPriceAlertsList,
  formatRemindersList,
} from '../services/alerts.js';
import { formatWebSearchReply, searchWebWithGemini } from '../services/search.js';
import { summarizeGroupChat } from '../services/group-summary.js';
import { sendBtcChart, sendFinanceChart } from '../services/charts.js';
import { fetchGroupRoster, formatGroupRoster } from '../services/groups.js';
import { answerWithVoiceNote } from '../services/tts.js';
import {
  formatContactsSearchResult,
  formatScheduledMessagesList,
  searchContacts,
} from '../services/secretary.js';
import {
  cancelScheduledMessage,
  listScheduledMessages,
} from '../db/scheduled-messages.js';
import {
  createGroupVotingPoll,
  getLatestGroupPollReport,
  sendQuickMenuPoll,
  sendResetApprovalPoll,
  sendStylePickerPoll,
} from './polls.js';
import {
  deleteAffiliateProduct,
  getThreadPostById,
  listAffiliateProducts,
  listThreadPosts,
  markThreadPostRejected,
} from '../db/threads.js';
import {
  approveAndPublishDraft,
  formatAffiliateProductsList,
  formatPublishedThreadsSummary,
  generateAndAutoPublish,
  generateAndStoreCuratedDraft,
  reviseAndStoreDraft,
  saveProductFromFreeText,
  sendDraftReviewInteractive,
  sendPostInsightsInteractive,
  sendThreadsHubInteractive,
  ThreadsClient,
} from '../services/threads.js';
import type { GowaClient } from '../whatsapp/client.js';

interface CommandContext {
  db: AppDatabase;
  ai: GoogleGenAI;
  gowa: GowaClient;
  model: string;
  ttsModel?: string;
  ttsVoice?: string;
  timeZone: string;
  billReminderHour: number;
  threadsScheduleHours?: number[];
  threadsAutoLinkMinViews?: number;
  threadsAutoLinkMaxWaitMinutes?: number;
  threadsClient?: ThreadsClient;
  chatId: string;
  isGroup: boolean;
  senderJid: string;
  senderName: string;
  text: string;
  replyToMessageId?: string;
  onEntityCreated?: (entity: CreatedEntity) => void;
}

const HELP_TEXT = [
  '*🤖 Panduan Asisten AI WhatsApp*',
  '',
  '*Perintah Cepat:*',
  '• `/help` — Tampilkan panduan ini',
  '• `/menu` — Buka Menu Cepat Interaktif (1-tap Poll)',
  '• `/gaya [profesional|kasual|to_the_point|humoris]` — Atur gaya bahasa bot',
  '• `/suara <pertanyaan>` — Jawab dengan Voice Note (PTT)',
  '• `/btc` — Analisa market Bitcoin (BTC) terbaru',
  '• `/chart <btc|keuangan> [hari|minggu|bulan]` — Kirim grafik visual',
  '• `/cari <pertanyaan>` — Cari berita & info real-time (Google Search)',
  '• `/rangkum [jam]` — Rangkum obrolan grup terakhir (khusus grup)',
  '• `/poll <Tanya> | <Opsi 1> | <Opsi 2> ...` — Buat poll voting',
  '• `/hasilpoll` — Lihat rekap suara poll terakhir',
  '• `/anggota` — Lihat daftar anggota grup (khusus grup)',
  '• `/catat <masuk|keluar> <nominal> <deskripsi>`',
  '  Contoh: `/catat keluar 35rb makan siang`',
  '• `/rekap [hari|minggu|bulan]` — Laporan keuangan',
  '• `/export [hari|minggu|bulan|semua]` — Export CSV ke Excel',
  '• `/reset [hari|semua]` — Hapus transaksi (dengan Poll Konfirmasi)',
  '• `/tagihan` — Daftar tagihan belum dibayar',
  '• `/bayar <id>` — Tandai tagihan sudah dibayar',
  '• `/ingatkan [hapus <id>]` — Daftar / hapus pengingat dinamis',
  '• `/kontak <nama>` — Cari kontak WhatsApp (khusus personal)',
  '• `/jadwalpesan [hapus <id>]` — Pesan keluar terjadwal (khusus personal)',
  '• `/produk [<teks + link shopee> | hapus <id>]` — Stok produk Shopee Affiliate',
  '• `/threads [auto|review|off|post|buat|insights]` — Autopilot Shopee → Threads',
  '• `/alert [BTC diatas|dibawah <usd> | hapus <id>]` — Price alert crypto',
  '• `/memori [hapus <key>]` — Lihat / hapus memori & budget tersimpan',
  '• `/subscribe <btc|report|tagihan|threads|all>` — Aktifkan jadwal otomatis',
  '• `/unsubscribe <btc|report|tagihan|threads|all>` — Matikan jadwal otomatis',
  '• `/status` — Lihat status langganan chat ini',
  '',
  '*Fitur Multimodal & Chat Natural:*',
  '• Kirim *foto struk / bukti transfer* untuk catat otomatis',
  '• Kirim *voice note* untuk perintah atau tanya apa saja',
  '• Kirim *PDF tagihan / invoice* untuk catat pengingat tagihan',
  '• _"Ingat budget makan bulanan saya 2jt"_',
  '• _"Ingetin 30 menit lagi matiin kompor"_',
  '• _"Kabari kalau BTC tembus 100000 atau turun di bawah 85000"_',
  '• _"Export laporan keuangan bulan ini ke CSV"_',
  '',
  '*Shortcut Reaction & Edit Interaktif:*',
  '• React `✅` pada pengingat tagihan → tandai lunas & catat pengeluaran',
  '• React `❌` pada balasan transaksi/tagihan/pengingat → undo/batalkan',
  '• React `⏰` pada notifikasi pengingat → snooze 15 menit',
  '• Edit atau hapus pesanmu → bot otomatis mengoreksi / membatalkan',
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
    case 'threads':
    case 'curator':
    case 'kurator':
      return 'threads';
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

    case '/menu': {
      await sendQuickMenuPoll(ctx.db, ctx.gowa, ctx.chatId);
      return '';
    }

    case '/gaya':
    case '/style': {
      if (args.length === 0) {
        const sub = getSubscription(ctx.db, ctx.chatId);
        await sendStylePickerPoll(ctx.db, ctx.gowa, ctx.chatId, sub.response_style);
        return '';
      }
      const style = parseResponseStyle(args.join(' '));
      if (!style) {
        return [
          'Gaya bahasa tidak dikenal. Pilih salah satu:',
          '• `profesional` — Formal, sopan, terstruktur',
          '• `kasual` — Santai ala Gen Z, luwes, nggak kaku',
          '• `to_the_point` — Singkat, padat, langsung inti',
          '• `humoris` — Santai ala Gen Z, receh & roasting tipis-tipis',
          '',
          '_Ketik `/gaya` tanpa argumen untuk memilih lewat Poll 1-tap._',
        ].join('\n');
      }
      setResponseStyle(ctx.db, ctx.chatId, style);
      const meta = RESPONSE_STYLE_META[style];
      return `✅ Gaya respon chat ini diubah ke *${meta.label}*.\n_${meta.shortDesc}_`;
    }

    case '/suara':
    case '/vn': {
      const prompt = args.join(' ').trim();
      if (!prompt) {
        return 'Format: `/suara <pertanyaan atau teks>`\nContoh: `/suara beri semangat pagi singkat`';
      }
      const sub = getSubscription(ctx.db, ctx.chatId);
      await answerWithVoiceNote(ctx.ai, ctx.gowa, {
        chatId: ctx.chatId,
        prompt,
        textModel: ctx.model,
        ttsModel: ctx.ttsModel ?? 'gemini-2.5-flash-preview-tts',
        voiceName: ctx.ttsVoice ?? 'Kore',
        replyMessageId: ctx.isGroup ? ctx.replyToMessageId : undefined,
        styleInstruction: RESPONSE_STYLE_META[sub.response_style].promptRule,
      });
      return '';
    }

    case '/kontak':
    case '/contacts': {
      if (ctx.isGroup) {
        return 'Demi privasi, pencarian kontak pribadi hanya tersedia di Personal Chat.';
      }
      const q = args.join(' ').trim();
      if (!q) {
        return 'Format: `/kontak <nama atau nomor>`\nContoh: `/kontak Budi`';
      }
      const found = await searchContacts(ctx.gowa, q, 15);
      return formatContactsSearchResult(found, q);
    }

    case '/jadwalpesan':
    case '/outbox': {
      if (ctx.isGroup) {
        return 'Manajemen pesan keluar terjadwal hanya tersedia di Personal Chat.';
      }
      if ((args[0] ?? '').toLowerCase() === 'hapus' || (args[0] ?? '').toLowerCase() === 'delete') {
        const id = Number.parseInt(args[1] ?? '', 10);
        if (!Number.isInteger(id) || id <= 0) {
          return 'Format: `/jadwalpesan hapus <id>`\nLihat ID dengan `/jadwalpesan`.';
        }
        const ok = cancelScheduledMessage(ctx.db, ctx.chatId, id);
        return ok
          ? `✅ Pesan terjadwal #${id} dibatalkan.`
          : `Pesan terjadwal #${id} tidak ditemukan atau sudah terkirim.`;
      }
      const items = listScheduledMessages(ctx.db, ctx.chatId, 'pending');
      return formatScheduledMessagesList(items, ctx.timeZone);
    }

    case '/poll': {
      const rest = trimmed.slice(rawCmd.length).trim();
      const parts = rest
        .split('|')
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
      if (parts.length < 3) {
        return 'Format: `/poll Pertanyaan | Opsi 1 | Opsi 2 [| Opsi 3 ...]`\nContoh: `/poll Makan siang apa? | Nasi Padang | Bakso | Sushi`';
      }
      const [question, ...options] = parts;
      await createGroupVotingPoll(ctx.db, ctx.gowa, {
        chatId: ctx.chatId,
        question,
        options,
        maxAnswer: 1,
      });
      return '';
    }

    case '/hasilpoll':
    case '/pollresult':
      return getLatestGroupPollReport(ctx.db, ctx.chatId);

    case '/anggota':
    case '/members': {
      if (!ctx.isGroup) {
        return 'Perintah `/anggota` hanya tersedia di dalam grup WhatsApp.';
      }
      const members = await fetchGroupRoster(ctx.db, ctx.gowa, ctx.chatId);
      return formatGroupRoster(members);
    }

    case '/reset': {
      const arg = (args[0] ?? 'hari').toLowerCase();
      const scope = arg === 'semua' || arg === 'all' ? 'all' : 'today';
      await sendResetApprovalPoll(ctx.db, ctx.gowa, ctx.chatId, scope);
      return '';
    }

    case '/btc':
      return generateBtcAnalysis(ctx.ai, ctx.model, ctx.timeZone);

    case '/cari':
    case '/search': {
      const query = args.join(' ').trim();
      if (!query) {
        return 'Format: `/cari <pertanyaan>`\nContoh: `/cari kenapa harga BTC naik hari ini`';
      }
      const result = await searchWebWithGemini(ctx.ai, ctx.model, query, ctx.timeZone);
      return formatWebSearchReply(result);
    }

    case '/rangkum':
    case '/summary': {
      if (!ctx.isGroup) {
        return 'Perintah `/rangkum` hanya berlaku di dalam grup WhatsApp.';
      }
      const hours = args[0] ? Number.parseInt(args[0], 10) : 24;
      if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
        return 'Format: `/rangkum [jam]` (1–168 jam, default 24).\nContoh: `/rangkum 6`';
      }
      return summarizeGroupChat(ctx.db, ctx.ai, ctx.model, ctx.chatId, hours, ctx.timeZone);
    }

    case '/chart':
    case '/grafik': {
      const target = (args[0] ?? 'btc').toLowerCase();
      if (target === 'btc' || target === 'bitcoin') {
        await sendBtcChart(ctx.gowa, ctx.chatId, ctx.timeZone);
        return '✅ Grafik BTC/USDT sudah dikirim.';
      }
      if (target === 'keuangan' || target === 'finance' || target === 'pengeluaran') {
        const range = resolvePeriodRange(args[1], today, 'month');
        const res = await sendFinanceChart(ctx.db, ctx.gowa, {
          chatId: ctx.chatId,
          periodLabel: range.label,
          startDate: range.startDate ?? today,
          endDate: range.endDate ?? today,
        });
        if (!res.hasData) {
          return `Belum ada data pengeluaran pada periode *${range.label}* untuk dibuat grafiknya.`;
        }
        return `✅ Grafik pengeluaran *${range.label}* sudah dikirim.`;
      }
      return 'Format: `/chart <btc|keuangan> [hari|minggu|bulan]`\nContoh: `/chart btc` atau `/chart keuangan bulan`';
    }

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
      ctx.onEntityCreated?.({ entityType: 'transaction', entityId: tx.id });

      const label = type === 'income' ? 'Pemasukan' : 'Pengeluaran';
      return `✅ *${label} dicatat* (#${tx.id})\n• Nominal: *${formatIDR(tx.amount)}*\n• Keterangan: ${tx.description}\n• Tanggal: ${tx.occurred_date}\n_React ❌ untuk batalkan._`;
    }

    case '/rekap': {
      const range = resolvePeriodRange(args[0], today, 'today');
      return formatFinanceReport(
        ctx.db,
        ctx.chatId,
        range.label,
        range.startDate ?? today,
        range.endDate ?? today
      );
    }

    case '/export': {
      const range = resolvePeriodRange(args[0], today, 'month');
      const exported = await exportFinanceCsv(ctx.db, ctx.gowa, {
        chatId: ctx.chatId,
        periodLabel: range.label,
        startDate: range.startDate,
        endDate: range.endDate,
        fileSlug: range.fileSlug,
      });

      if (exported.count === 0) {
        return `Belum ada transaksi pada periode *${range.label}* untuk di-export.`;
      }
      return `✅ File *${exported.filename}* (${exported.count} transaksi) sudah dikirim.`;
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

    case '/memori':
    case '/memory': {
      if ((args[0] ?? '').toLowerCase() === 'hapus' || (args[0] ?? '').toLowerCase() === 'delete') {
        const key = args[1];
        if (!key) {
          return 'Format: `/memori hapus <key>`\nLihat daftar key dengan `/memori`.';
        }
        const ok = deleteMemory(ctx.db, ctx.chatId, key);
        return ok
          ? `✅ Memori *${key}* berhasil dihapus.`
          : `Memori *${key}* tidak ditemukan di chat ini.`;
      }
      const memories = listMemories(ctx.db, ctx.chatId, 30);
      return formatMemoriesList(memories);
    }

    case '/ingatkan':
    case '/reminder':
    case '/reminders': {
      if ((args[0] ?? '').toLowerCase() === 'hapus' || (args[0] ?? '').toLowerCase() === 'delete') {
        const id = Number.parseInt(args[1] ?? '', 10);
        if (!Number.isInteger(id) || id <= 0) {
          return 'Format: `/ingatkan hapus <id>`\nLihat ID pengingat dengan `/ingatkan`.';
        }
        const ok = deleteReminder(ctx.db, ctx.chatId, id);
        return ok
          ? `✅ Pengingat #${id} dihapus.`
          : `Pengingat #${id} tidak ditemukan di chat ini.`;
      }
      const reminders = listReminders(ctx.db, ctx.chatId, 'pending');
      return formatRemindersList(reminders, ctx.timeZone);
    }

    case '/alert':
    case '/alerts': {
      if (args.length === 0) {
        const alerts = listPriceAlerts(ctx.db, ctx.chatId, 'active');
        return formatPriceAlertsList(alerts);
      }

      const first = args[0].toLowerCase();
      if (first === 'hapus' || first === 'delete') {
        const id = Number.parseInt(args[1] ?? '', 10);
        if (!Number.isInteger(id) || id <= 0) {
          return 'Format: `/alert hapus <id>`\nLihat ID alert dengan `/alert`.';
        }
        const ok = deletePriceAlert(ctx.db, ctx.chatId, id);
        return ok
          ? `✅ Price alert #${id} dihapus.`
          : `Price alert #${id} tidak ditemukan di chat ini.`;
      }

      const dirRaw = (args[1] ?? '').toLowerCase();
      const direction: AlertDirection | null =
        dirRaw === 'diatas' || dirRaw === 'above' || dirRaw === 'naik' || dirRaw === '>'
          ? 'above'
          : dirRaw === 'dibawah' || dirRaw === 'below' || dirRaw === 'turun' || dirRaw === '<'
            ? 'below'
            : null;
      const priceNum = Number(
        (args[2] ?? '').replace(/[$,]/g, '')
      );

      if (!direction || !Number.isFinite(priceNum) || priceNum <= 0) {
        return 'Format salah. Gunakan:\n`/alert <BTC|ETH|SOL> <diatas|dibawah> <harga_usd>`\nContoh: `/alert BTC diatas 100000`';
      }

      try {
        const alert = addPriceAlert(ctx.db, {
          chat_id: ctx.chatId,
          symbol: args[0],
          direction,
          target_price: priceNum,
        });
        const condText = alert.direction === 'above' ? 'di atas' : 'di bawah';
        return `✅ *Price alert #${alert.id} aktif*\n• Pair: *${alert.symbol}*\n• Kondisi: ${condText} *${formatUSD(alert.target_price)}*`;
      } catch (err) {
        return err instanceof Error ? err.message : 'Gagal membuat price alert.';
      }
    }

    case '/subscribe':
    case '/unsubscribe': {
      const enabled = cmd === '/subscribe';
      const feature = parseFeatureArg(args[0]);
      if (!feature) {
        return `Format salah. Gunakan:\n\`${cmd} <btc|report|tagihan|threads|all>\``;
      }
      const sub = setSubscription(ctx.db, ctx.chatId, feature, enabled);
      const hoursStr = (ctx.threadsScheduleHours ?? [8, 13, 20])
        .map((h) => `${String(h).padStart(2, '0')}:00`)
        .join(', ');
      const threadsLabel =
        sub.threads_mode === 'auto'
          ? `🤖 Full Auto-Post (${hoursStr})`
          : sub.threads_mode === 'review'
            ? `📝 Auto-Draft Review (${hoursStr})`
            : '❌ Nonaktif';
      return [
        `✅ Langganan diperbarui (${enabled ? 'AKTIF' : 'NONAKTIF'}).`,
        '',
        `*Status Chat Ini:*`,
        `• Analisa BTC (tiap 3 jam): ${sub.btc_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Laporan Keuangan (23:00): ${sub.finance_report_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Pengingat Tagihan (${String(ctx.billReminderHour).padStart(2, '0')}:00): ${sub.bill_reminder_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Shopee Threads: ${threadsLabel}`,
      ].join('\n');
    }

    case '/status': {
      const sub = getSubscription(ctx.db, ctx.chatId);
      const hoursStr = (ctx.threadsScheduleHours ?? [8, 13, 20])
        .map((h) => `${String(h).padStart(2, '0')}:00`)
        .join(', ');
      const threadsLabel =
        sub.threads_mode === 'auto'
          ? `🤖 Full Auto-Post (${hoursStr})`
          : sub.threads_mode === 'review'
            ? `📝 Auto-Draft Review (${hoursStr})`
            : '❌ Nonaktif';
      return [
        '*ℹ️ Status Asisten Chat Ini*',
        `• Chat ID: \`${ctx.chatId}\``,
        `• Timezone: ${ctx.timeZone}`,
        `• Gaya Respon: *${RESPONSE_STYLE_META[sub.response_style].label}* (\`/gaya\`)`,
        '',
        '*Jadwal Otomatis:*',
        `• Analisa BTC (tiap 3 jam): ${sub.btc_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Laporan Keuangan (23:00): ${sub.finance_report_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Pengingat Tagihan (${String(ctx.billReminderHour).padStart(2, '0')}:00): ${sub.bill_reminder_enabled ? '✅ Aktif' : '❌ Nonaktif'}`,
        `• Shopee Threads: ${threadsLabel}`,
      ].join('\n');
    }

    case '/affiliate':
    case '/produk':
    case '/shopee': {
      const subCmd = (args[0] ?? '').toLowerCase();
      if (!subCmd || subCmd === 'list') {
        return formatAffiliateProductsList(
          listAffiliateProducts(ctx.db, ctx.chatId)
        );
      }
      if (subCmd === 'hapus' || subCmd === 'delete') {
        const id = Number.parseInt(args[1] ?? '', 10);
        if (!Number.isInteger(id) || id <= 0) {
          return 'Format: `/produk hapus <id>`\nLihat ID dengan `/produk`.';
        }
        const ok = deleteAffiliateProduct(ctx.db, ctx.chatId, id);
        return ok
          ? `✅ Produk #${id} dihapus dari stok.`
          : `Produk #${id} tidak ditemukan.`;
      }

      const rawInput =
        subCmd === 'tambah' || subCmd === 'add'
          ? trimmed.replace(/^\/\S+\s+\S+\s*/i, '')
          : trimmed.replace(/^\/\S+\s*/i, '');

      if (!rawInput.trim()) {
        return 'Contoh simpan stok produk:\n`/produk Lampu Monitor Baseus anti silau 300rb https://s.shopee.co.id/xxx`';
      }

      try {
        const saved = await saveProductFromFreeText(
          { db: ctx.db, ai: ctx.ai, model: ctx.model },
          { chatId: ctx.chatId, rawText: rawInput }
        );
        return [
          `✅ *Produk #${saved.id} Masuk Stok Autopilot*`,
          `• Nama: *${saved.name}*`,
          `• Info: ${saved.selling_points}`,
          `• Link: ${saved.affiliate_url}`,
          '',
          '_Ketik `/threads buat` untuk review draf, `/threads post` untuk langsung tayang, atau `/threads auto` untuk jalan otomatis tiap hari._',
        ].join('\n');
      } catch (err) {
        return err instanceof Error ? `⚠️ ${err.message}` : 'Gagal menyimpan produk.';
      }
    }

    case '/threads':
    case '/kurasi': {
      try {
        const subCmd = (args[0] ?? '').toLowerCase();
        const threads =
          ctx.threadsClient ??
          new ThreadsClient({ userId: '', accessToken: '' });
        const scheduleHours = ctx.threadsScheduleHours ?? [8, 13, 20];
        const hoursStr = scheduleHours
          .map((h) => `${String(h).padStart(2, '0')}:00`)
          .join(', ');

        if (!subCmd || subCmd === 'menu') {
          await sendThreadsHubInteractive(
            { db: ctx.db, gowa: ctx.gowa, scheduleHours },
            ctx.chatId
          );
          return '';
        }

        if (subCmd === 'auto' || subCmd === 'autopilot' || subCmd === 'on') {
          setThreadsScheduleMode(ctx.db, ctx.chatId, 'auto');
          const count = listAffiliateProducts(ctx.db, ctx.chatId).length;
          return [
            `🤖 *Threads Full Autopilot AKTIF*`,
            `• Jam tayang otomatis: *${hoursStr}*`,
            `• Stok produk Shopee saat ini: *${count} produk*`,
            `• Link Shopee: *Auto-reply di komentar saat ≥${ctx.threadsAutoLinkMinViews ?? 50} views atau ${ctx.threadsAutoLinkMaxWaitMinutes ?? 30} menit*`,
            '',
            '_Gunakan `/threads review` jika ingin konfirmasi manual dulu, atau `/threads off` untuk mematikan._',
          ].join('\n');
        }

        if (subCmd === 'review') {
          const explicitId = args[1] ? Number.parseInt(args[1], 10) : undefined;
          if (!explicitId) {
            setThreadsScheduleMode(ctx.db, ctx.chatId, 'review');
            return `📝 *Mode Jadwal Review AKTIF* (${hoursStr}).\nBot akan mengirim draf ke WA terlebih dahulu sebelum tayang ke Threads.`;
          }
          const draft = getThreadPostById(ctx.db, ctx.chatId, explicitId);
          if (!draft || draft.status !== 'draft') {
            return `Draft #${explicitId} tidak ditemukan atau sudah diproses.`;
          }
          await sendDraftReviewInteractive(
            { db: ctx.db, gowa: ctx.gowa },
            ctx.chatId,
            draft
          );
          return '';
        }

        if (subCmd === 'off' || subCmd === 'stop') {
          setThreadsScheduleMode(ctx.db, ctx.chatId, 'off');
          return '⏸️ Jadwal otomatis Shopee Threads dimatikan.';
        }

        if (subCmd === 'post') {
          const topic = args.slice(1).join(' ').trim() || undefined;
          await generateAndAutoPublish({
            db: ctx.db,
            gowa: ctx.gowa,
            ai: ctx.ai,
            threads,
            model: ctx.model,
            timeZone: ctx.timeZone,
            chatId: ctx.chatId,
            topic,
            autoLinkMinViews: ctx.threadsAutoLinkMinViews ?? 50,
            maxWaitMinutes: ctx.threadsAutoLinkMaxWaitMinutes ?? 30,
            headerPrefix: '🚀 Post Otomatis Tayang!',
          });
          return '';
        }

        if (subCmd === 'buat' || subCmd === 'create' || subCmd === 'curate') {
          const topic = args.slice(1).join(' ').trim() || undefined;
          const draft = await generateAndStoreCuratedDraft(
            {
              db: ctx.db,
              ai: ctx.ai,
              model: ctx.model,
              timeZone: ctx.timeZone,
              autoLinkMinViews: ctx.threadsAutoLinkMinViews ?? 50,
            },
            { chatId: ctx.chatId, topic }
          );
          await sendDraftReviewInteractive(
            { db: ctx.db, gowa: ctx.gowa },
            ctx.chatId,
            draft
          );
          return '';
        }

        if (subCmd === 'draft') {
          const explicitId = args[1] ? Number.parseInt(args[1], 10) : undefined;
          const draft =
            explicitId && Number.isInteger(explicitId)
              ? getThreadPostById(ctx.db, ctx.chatId, explicitId)
              : listThreadPosts(ctx.db, ctx.chatId, {
                  status: 'draft',
                  limit: 1,
                })[0];
          if (!draft || draft.status !== 'draft') {
            return 'Belum ada draf pending. Buat dengan `/threads buat` atau langsung paste link Shopee ke chat.';
          }
          await sendDraftReviewInteractive(
            { db: ctx.db, gowa: ctx.gowa },
            ctx.chatId,
            draft
          );
          return '';
        }

        if (subCmd === 'approve' || subCmd === 'publish') {
          const id = Number.parseInt(args[1] ?? '', 10);
          if (!Number.isInteger(id) || id <= 0) {
            return 'Format: `/threads approve <id> [now]`';
          }
          await approveAndPublishDraft(
            {
              db: ctx.db,
              gowa: ctx.gowa,
              threads,
              maxWaitMinutes: ctx.threadsAutoLinkMaxWaitMinutes ?? 30,
            },
            {
              chatId: ctx.chatId,
              draftId: id,
              immediateAffiliateLink: (args[2] ?? '').toLowerCase() === 'now',
            }
          );
          return '';
        }

        if (subCmd === 'revisi' || subCmd === 'revise') {
          const id = Number.parseInt(args[1] ?? '', 10);
          const instruction = args.slice(2).join(' ').trim();
          if (!Number.isInteger(id) || id <= 0 || !instruction) {
            return 'Format: `/threads revisi <id> <catatan>`';
          }
          const revised = await reviseAndStoreDraft(
            { db: ctx.db, ai: ctx.ai, model: ctx.model },
            { chatId: ctx.chatId, draftId: id, instruction }
          );
          await sendDraftReviewInteractive(
            { db: ctx.db, gowa: ctx.gowa },
            ctx.chatId,
            revised,
            `✏️ Hasil Revisi Draft #${revised.id}`
          );
          return '';
        }

        if (subCmd === 'reject' || subCmd === 'tolak') {
          const id = Number.parseInt(args[1] ?? '', 10);
          if (!Number.isInteger(id) || id <= 0) {
            return 'Format: `/threads reject <id>`';
          }
          const ok = markThreadPostRejected(ctx.db, ctx.chatId, id);
          return ok
            ? `❌ Draft Threads #${id} dibatalkan.`
            : `Draft #${id} tidak ditemukan atau sudah diproses.`;
        }

        if (subCmd === 'insights' || subCmd === 'stats') {
          const id = args[1] ? Number.parseInt(args[1], 10) : undefined;
          await sendPostInsightsInteractive(
            { db: ctx.db, gowa: ctx.gowa, threads },
            ctx.chatId,
            id && Number.isInteger(id) ? id : undefined
          );
          return '';
        }

        if (subCmd === 'list' || subCmd === 'tayang') {
          return formatPublishedThreadsSummary(
            listThreadPosts(ctx.db, ctx.chatId, {
              status: 'published',
              limit: 8,
            })
          );
        }

        return [
          '*🛍️ Perintah Shopee → Threads:*',
          '• *Paste link Shopee langsung ke chat* — Simpan & buat kartu review otomatis',
          '• `/threads` — Dashboard interaktif',
          '• `/threads auto` — Aktifkan Full Autopilot (tayang otomatis terjadwal)',
          '• `/threads review` — Jadwal kirim draf dulu ke WA sebelum tayang',
          '• `/threads off` — Matikan jadwal otomatis',
          '• `/threads post [topik]` — Buat & langsung publish sekarang juga',
          '• `/threads buat [topik]` — Buat draf untuk direview dulu',
          '• `/threads insights [id]` — Cek views & likes',
          '• `/produk` — Kelola stok produk Shopee Affiliate',
        ].join('\n');
      } catch (err) {
        console.error('[commands:threads] Error:', err);
        const rawMsg =
          err instanceof Error ? err.message : 'Terjadi kesalahan internal.';
        return `⚠️ *Gagal menjalankan perintah Threads:*\n${rawMsg.slice(0, 280)}`;
      }
    }

    default:
      return null;
  }
}
