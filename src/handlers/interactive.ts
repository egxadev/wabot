import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/index.js';
import { deleteBill, getBillById, markBillPaid } from '../db/bills.js';
import {
  deleteActionsByBotMessageId,
  deleteActionsByUserMessageId,
  deleteBotReplyPair,
  getActionsByBotMessageId,
  getActionsByUserMessageId,
  getBotReplyForUserMessage,
  recordMessageAction,
  type MessageActionRow,
} from '../db/message-actions.js';
import {
  deleteMessagesByWaIds,
  updateStoredMessageByWaId,
} from '../db/messages.js';
import { addReminder, deleteReminder } from '../db/reminders.js';
import { cancelScheduledMessage } from '../db/scheduled-messages.js';
import { addTransaction, deleteTransaction } from '../db/transactions.js';
import {
  formatIDR,
  formatUtcIsoToLocal,
  getTodayDate,
} from '../utils/date.js';
import type { GowaClient } from '../whatsapp/client.js';
import { resolveSenderName } from '../whatsapp/signature.js';
import type { GowaMessagePayload } from '../whatsapp/types.js';
import type { SupportedMediaKind } from './webhook.js';

export interface InteractiveDeps {
  db: AppDatabase;
  gowa: GowaClient;
  config: AppConfig;
}

const UNDO_EMOJIS = new Set(['🗑️', '🗑', '❌', '✖️', '✖']);
const PAY_BILL_EMOJIS = new Set(['✅', '☑️', '✔️', '👍']);
const SNOOZE_EMOJIS = new Set(['⏰', '⏳', '💤', '🔁']);

const TOOL_PROGRESS_LABELS: Record<string, string> = {
  get_btc_analysis: '📊 _Mengambil data market & indikator BTC..._',
  web_search: '🔍 _Mencari informasi terbaru di Google..._',
  summarize_group_chat: '📝 _Merangkum percakapan grup..._',
  send_btc_chart: '📈 _Merender grafik BTC/USDT..._',
  send_finance_chart: '📊 _Merender grafik pengeluaran..._',
  export_transactions_csv: '📄 _Menyiapkan file CSV laporan keuangan..._',
  record_transaction: '💰 _Mencatat transaksi keuangan..._',
  add_bill: '🧾 _Menyimpan pengingat tagihan..._',
  create_reminder: '⏰ _Menjadwalkan pengingat..._',
  create_price_alert: '🔔 _Mengaktifkan price alert crypto..._',
  create_poll: '📊 _Membuat poll interaktif..._',
  get_group_members: '👥 _Mengambil daftar anggota grup..._',
  send_voice_note: '🎙️ _Menyiapkan balasan Voice Note..._',
  search_contacts: '📇 _Mencari kontak WhatsApp..._',
  request_outbound_message_poll: '📨 _Menyiapkan konfirmasi pengiriman pesan..._',
};

export function getToolProgressLabel(toolName: string): string | null {
  return TOOL_PROGRESS_LABELS[toolName] ?? null;
}

export function getInitialProgressLabel(
  cleanedText: string,
  mediaKind?: SupportedMediaKind
): string | null {
  if (mediaKind === 'image') return '⏳ _Sedang membaca gambar..._';
  if (mediaKind === 'audio') return '⏳ _Sedang mendengarkan voice note..._';
  if (mediaKind === 'document') return '⏳ _Sedang membaca dokumen PDF..._';

  const trimmed = cleanedText.trim();
  if (trimmed.startsWith('/')) {
    const cmd = trimmed.split(/\s+/)[0].toLowerCase();
    if (cmd === '/btc') return '⏳ _Sedang menganalisa market BTC..._';
    if (cmd === '/cari' || cmd === '/search') {
      return '⏳ _Sedang mencari informasi terbaru..._';
    }
    if (cmd === '/rangkum' || cmd === '/summary') {
      return '⏳ _Sedang merangkum obrolan grup..._';
    }
    if (cmd === '/chart' || cmd === '/grafik') {
      return '⏳ _Sedang menyiapkan grafik..._';
    }
    if (cmd === '/suara' || cmd === '/vn') {
      return '🎙️ _Sedang menyiapkan Voice Note..._';
    }
    return null;
  }

  return '⏳ _Sedang memproses..._';
}

export function rollbackEntities(
  db: AppDatabase,
  chatId: string,
  actions: MessageActionRow[]
): {
  transactions: number;
  bills: number;
  reminders: number;
  scheduledMessages: number;
  total: number;
} {
  let transactions = 0;
  let bills = 0;
  let reminders = 0;
  let scheduledMessages = 0;

  for (const act of actions) {
    if (act.entity_type === 'transaction') {
      if (deleteTransaction(db, chatId, act.entity_id)) transactions += 1;
    } else if (act.entity_type === 'bill') {
      if (deleteBill(db, chatId, act.entity_id)) bills += 1;
    } else if (act.entity_type === 'reminder') {
      if (deleteReminder(db, chatId, act.entity_id)) reminders += 1;
    } else if (act.entity_type === 'scheduled_message') {
      if (cancelScheduledMessage(db, chatId, act.entity_id)) scheduledMessages += 1;
    }
  }

  return {
    transactions,
    bills,
    reminders,
    scheduledMessages,
    total: transactions + bills + reminders + scheduledMessages,
  };
}

function formatRollbackSummary(counts: {
  transactions: number;
  bills: number;
  reminders: number;
  scheduledMessages: number;
}): string {
  const parts: string[] = [];
  if (counts.transactions > 0) parts.push(`${counts.transactions} transaksi`);
  if (counts.bills > 0) parts.push(`${counts.bills} tagihan`);
  if (counts.reminders > 0) parts.push(`${counts.reminders} pengingat`);
  if (counts.scheduledMessages > 0) {
    parts.push(`${counts.scheduledMessages} pesan terjadwal`);
  }
  return `🗑️ _Dibatalkan via reaction (${parts.join(', ')} dihapus)._`;
}

export async function handleReactionEvent(
  deps: InteractiveDeps,
  payload: GowaMessagePayload
): Promise<void> {
  const { db, gowa, config } = deps;
  if (payload.is_from_me === true) return;

  const chatId = (payload.chat_id ?? '').trim();
  const targetBotWaId = (payload.reacted_message_id ?? '').trim();
  const emoji = (payload.reaction ?? '').trim();

  if (!chatId || !targetBotWaId || !emoji) return;
  if (config.allowedChats.length > 0 && !config.allowedChats.includes(chatId)) {
    return;
  }

  const actions = getActionsByBotMessageId(db, chatId, targetBotWaId);
  if (actions.length === 0) return;

  // 1. Undo / Delete created entities (🗑️ / ❌)
  if (UNDO_EMOJIS.has(emoji)) {
    const undoable = actions.filter(
      (a) =>
        a.entity_type === 'transaction' ||
        a.entity_type === 'bill' ||
        a.entity_type === 'reminder' ||
        a.entity_type === 'scheduled_message'
    );
    if (undoable.length === 0) return;

    const counts = rollbackEntities(db, chatId, undoable);
    deleteActionsByBotMessageId(db, chatId, targetBotWaId);
    if (counts.total === 0) return;

    const summary = formatRollbackSummary(counts);
    updateStoredMessageByWaId(db, chatId, targetBotWaId, summary);

    const updated = await gowa.updateMessage(chatId, targetBotWaId, summary);
    if (!updated) {
      await gowa.revokeMessage(chatId, targetBotWaId);
      await gowa.sendMessage({ phone: chatId, message: summary });
    }
    console.log(
      `[interactive] Undo via reaction (${emoji}) chat=${chatId} target=${targetBotWaId} removed=${counts.total}`
    );
    return;
  }

  // 2. Mark bill paid (+ auto-log expense) via ✅
  if (PAY_BILL_EMOJIS.has(emoji)) {
    const billIds = Array.from(
      new Set(
        actions
          .filter(
            (a) => a.entity_type === 'bill_reminder' || a.entity_type === 'bill'
          )
          .map((a) => a.entity_id)
      )
    );
    if (billIds.length === 0) return;

    if (billIds.length > 1) {
      await gowa.sendMessage({
        phone: chatId,
        message: `Ada beberapa tagihan pada pesan ini (${billIds.map((id) => `#${id}`).join(', ')}). Ketik \`/bayar <id>\` untuk memilih tagihan yang sudah dibayar.`,
        reply_message_id: targetBotWaId,
      });
      return;
    }

    const billId = billIds[0];
    const existing = getBillById(db, chatId, billId);
    if (!existing) return;

    const res = markBillPaid(db, chatId, billId);
    if (!res) return;

    // Clear the bill_reminder action so double-reacting doesn't advance the next cycle
    deleteActionsByBotMessageId(db, chatId, targetBotWaId);

    const today = getTodayDate(config.timezone);
    const senderJid = payload.from || chatId;
    const senderName = resolveSenderName(payload);

    let loggedTxId: number | null = null;
    let loggedAmount: number | null = null;
    if (existing.amount !== null && existing.amount > 0) {
      const tx = addTransaction(db, {
        chat_id: chatId,
        sender_jid: senderJid,
        sender_name: senderName,
        type: 'expense',
        amount: existing.amount,
        category: 'Tagihan',
        description: `Pembayaran tagihan: ${existing.name}`,
        occurred_date: today,
      });
      loggedTxId = tx.id;
      loggedAmount = tx.amount;
    }

    const lines = [`✅ *Tagihan Lunas* — *${res.bill.name}* (#${res.bill.id})`];
    if (loggedAmount !== null) {
      lines.push(`• Pengeluaran dicatat: *${formatIDR(loggedAmount)}*`);
    }
    if (res.nextDueDate) {
      lines.push(`• Jatuh tempo berikutnya: *${res.nextDueDate}*`);
    }
    if (loggedTxId !== null) {
      lines.push('_React 🗑️ untuk batalkan pencatatan pengeluaran._');
    }
    const confirmText = lines.join('\n');

    const edited = await gowa.updateMessage(chatId, targetBotWaId, confirmText);
    let undoTargetWaId: string | undefined = edited ? targetBotWaId : undefined;
    if (!edited) {
      const sent = await gowa.sendMessage({
        phone: chatId,
        message: confirmText,
        reply_message_id: targetBotWaId,
      });
      undoTargetWaId = sent.messageId;
    }

    if (loggedTxId !== null && undoTargetWaId) {
      recordMessageAction(db, {
        chat_id: chatId,
        bot_wa_id: undoTargetWaId,
        entity_type: 'transaction',
        entity_id: loggedTxId,
      });
    }
    console.log(
      `[interactive] Paid bill #${billId} via reaction (${emoji}) chat=${chatId}`
    );
    return;
  }

  // 3. Snooze fired reminder (+15 minutes) via ⏰
  if (SNOOZE_EMOJIS.has(emoji)) {
    const remAction = actions.find(
      (a) =>
        (a.entity_type === 'fired_reminder' || a.entity_type === 'reminder') &&
        Boolean(a.meta)
    );
    if (!remAction || !remAction.meta) return;

    deleteActionsByBotMessageId(db, chatId, targetBotWaId);

    const snoozeUtc = new Date(Date.now() + 15 * 60_000).toISOString();
    const snoozed = addReminder(db, {
      chat_id: chatId,
      message: remAction.meta,
      remind_at: snoozeUtc,
      recurrence: 'none',
    });

    const localStr = formatUtcIsoToLocal(snoozeUtc, config.timezone);
    const snoozeText = [
      '⏰ *Pengingat di-snooze 15 menit*',
      `• *${snoozed.message}*`,
      `• Jadwal baru: *${localStr}*`,
      '_React 🗑️ untuk batalkan snooze._',
    ].join('\n');

    const edited = await gowa.updateMessage(chatId, targetBotWaId, snoozeText);
    let undoTargetWaId: string | undefined = edited ? targetBotWaId : undefined;
    if (!edited) {
      const sent = await gowa.sendMessage({
        phone: chatId,
        message: snoozeText,
        reply_message_id: targetBotWaId,
      });
      undoTargetWaId = sent.messageId;
    }

    if (undoTargetWaId) {
      recordMessageAction(db, {
        chat_id: chatId,
        bot_wa_id: undoTargetWaId,
        entity_type: 'reminder',
        entity_id: snoozed.id,
        meta: snoozed.message,
      });
    }
    console.log(
      `[interactive] Snoozed reminder -> #${snoozed.id} via reaction (${emoji}) chat=${chatId}`
    );
  }
}

export async function handleRevokedEvent(
  deps: InteractiveDeps,
  payload: GowaMessagePayload
): Promise<void> {
  const { db, gowa, config } = deps;
  if (payload.revoked_from_me === true || payload.is_from_me === true) return;

  const chatId = (payload.revoked_chat || payload.chat_id || '').trim();
  const targetUserWaId = (payload.revoked_message_id || payload.id || '').trim();
  if (!chatId || !targetUserWaId) return;
  if (config.allowedChats.length > 0 && !config.allowedChats.includes(chatId)) {
    return;
  }

  const actions = getActionsByUserMessageId(db, chatId, targetUserWaId);
  const botWaId = getBotReplyForUserMessage(db, chatId, targetUserWaId);

  if (actions.length === 0 && !botWaId) return;

  const counts = rollbackEntities(db, chatId, actions);
  deleteActionsByUserMessageId(db, chatId, targetUserWaId);
  if (botWaId) {
    deleteActionsByBotMessageId(db, chatId, botWaId);
  }
  deleteBotReplyPair(db, chatId, targetUserWaId);
  deleteMessagesByWaIds(db, chatId, [targetUserWaId, botWaId]);

  if (botWaId) {
    await gowa.revokeMessage(chatId, botWaId);
  }
  console.log(
    `[interactive] Synced user revoke userMsg=${targetUserWaId} chat=${chatId} rolledBack=${counts.total} revokedBotMsg=${botWaId ?? '-'}`
  );
}
