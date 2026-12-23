import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../config.js';
import { RESPONSE_STYLE_META, type ResponseStyle } from '../db/chats.js';
import type { AppDatabase } from '../db/index.js';
import { saveMessage } from '../db/messages.js';
import { recordMessageAction } from '../db/message-actions.js';
import { addScheduledMessage } from '../db/scheduled-messages.js';
import {
  closePoll,
  getLatestGroupPoll,
  getPollById,
  getPollVotes,
  recordPollVote,
  resolveSelectedPollOptions,
  savePoll,
  type StoredPoll,
  type StoredPollVote,
} from '../db/polls.js';
import { deleteTransactionsByRange } from '../db/transactions.js';
import { formatUtcIsoToLocal, getTodayDate } from '../utils/date.js';
import {
  MAX_WHATSAPP_TEXT_LENGTH,
  type GowaClient,
} from '../whatsapp/client.js';
import {
  extractPhoneFromJid,
  resolveSenderName,
} from '../whatsapp/signature.js';
import type { GowaMessagePayload } from '../whatsapp/types.js';
import { handleCommand } from './commands.js';
import { getInitialProgressLabel } from './interactive.js';

const QUICK_MENU_ACTIONS: Record<string, string> = {
  '📊 Analisa Market BTC': '/btc',
  '💰 Rekap Keuangan Hari Ini': '/rekap hari',
  '📅 Rekap Keuangan Bulan Ini': '/rekap bulan',
  '📈 Grafik Pengeluaran Bulan Ini': '/chart keuangan bulan',
  '🧾 Cek Tagihan Belum Dibayar': '/tagihan',
  '⏰ Cek Pengingat Aktif': '/ingatkan',
};

const STYLE_POLL_ACTIONS: Record<string, string> = {
  [RESPONSE_STYLE_META.profesional.pollOption]: '/gaya profesional',
  [RESPONSE_STYLE_META.kasual.pollOption]: '/gaya kasual',
  [RESPONSE_STYLE_META.to_the_point.pollOption]: '/gaya to_the_point',
  [RESPONSE_STYLE_META.humoris.pollOption]: '/gaya humoris',
};

export const APPROVAL_YES_OPTION = '✅ Ya, Hapus Sekarang';
const APPROVAL_NO_OPTION = '❌ Batal';
export const OUTBOUND_APPROVE_OPTION = '✅ Ya, Kirim / Jadwalkan';

export async function sendQuickMenuPoll(
  db: AppDatabase,
  gowa: GowaClient,
  chatId: string
): Promise<string | undefined> {
  const question = '🤖 Menu Cepat AI Assistant — Tap salah satu opsi:';
  const options = Object.keys(QUICK_MENU_ACTIONS);
  const sent = await gowa.sendPoll({
    phone: chatId,
    question,
    options,
    max_answer: 1,
  });

  if (sent.messageId) {
    savePoll(db, {
      poll_wa_id: sent.messageId,
      chat_id: chatId,
      kind: 'menu',
      question,
      options,
      meta: { actions: QUICK_MENU_ACTIONS },
    });
  }
  return sent.messageId;
}

export async function sendStylePickerPoll(
  db: AppDatabase,
  gowa: GowaClient,
  chatId: string,
  currentStyle: ResponseStyle
): Promise<string | undefined> {
  const currentLabel = RESPONSE_STYLE_META[currentStyle].label;
  const question = `🎭 Pilih Gaya Respon Bot (aktif: ${currentLabel}):`;
  const options = Object.keys(STYLE_POLL_ACTIONS);
  const sent = await gowa.sendPoll({
    phone: chatId,
    question,
    options,
    max_answer: 1,
  });

  if (sent.messageId) {
    savePoll(db, {
      poll_wa_id: sent.messageId,
      chat_id: chatId,
      kind: 'menu',
      question,
      options,
      meta: { actions: STYLE_POLL_ACTIONS },
    });
  }
  return sent.messageId;
}

export async function sendResetApprovalPoll(
  db: AppDatabase,
  gowa: GowaClient,
  chatId: string,
  scope: 'today' | 'all'
): Promise<string | undefined> {
  const label = scope === 'today' ? 'HARI INI' : 'SEMUA PERIODE';
  const question = `⚠️ Konfirmasi hapus semua catatan transaksi keuangan (${label}) di chat ini?`;
  const options = [APPROVAL_YES_OPTION, APPROVAL_NO_OPTION];
  const sent = await gowa.sendPoll({
    phone: chatId,
    question,
    options,
    max_answer: 1,
  });

  if (sent.messageId) {
    savePoll(db, {
      poll_wa_id: sent.messageId,
      chat_id: chatId,
      kind: 'approval',
      question,
      options,
      meta: { action: 'reset_transactions', scope },
    });
  }
  return sent.messageId;
}

export async function sendOutboundMessageApprovalPoll(
  db: AppDatabase,
  gowa: GowaClient,
  params: {
    requesterChatId: string;
    targetJid: string;
    targetLabel: string;
    message: string;
    sendAtUtc?: string | null;
    timeZone: string;
  }
): Promise<string | undefined> {
  const scheduleLabel = params.sendAtUtc
    ? formatUtcIsoToLocal(params.sendAtUtc, params.timeZone)
    : 'Sekarang (Segera)';
  const preview =
    params.message.length > 160
      ? `${params.message.slice(0, 160)}...`
      : params.message;

  const question = [
    '📨 Konfirmasi Kirim Pesan WhatsApp:',
    `• Tujuan: ${params.targetLabel} (${extractPhoneFromJid(params.targetJid) || params.targetJid})`,
    `• Jadwal: ${scheduleLabel}`,
    `• Pesan: "${preview}"`,
  ].join('\n');

  const options = [OUTBOUND_APPROVE_OPTION, APPROVAL_NO_OPTION];
  const sent = await gowa.sendPoll({
    phone: params.requesterChatId,
    question,
    options,
    max_answer: 1,
  });

  if (sent.messageId) {
    savePoll(db, {
      poll_wa_id: sent.messageId,
      chat_id: params.requesterChatId,
      kind: 'approval',
      question,
      options,
      meta: {
        action: 'outbound_message',
        targetJid: params.targetJid,
        targetLabel: params.targetLabel,
        message: params.message,
        sendAtUtc: params.sendAtUtc ?? null,
      },
    });
  }
  return sent.messageId;
}

export async function createGroupVotingPoll(
  db: AppDatabase,
  gowa: GowaClient,
  params: {
    chatId: string;
    question: string;
    options: string[];
    maxAnswer?: number;
  }
): Promise<StoredPoll> {
  const cleanQuestion = params.question.trim();
  const cleanOptions = Array.from(
    new Set(params.options.map((o) => o.trim()).filter((o) => o.length > 0))
  );

  if (!cleanQuestion) {
    throw new Error('Pertanyaan poll tidak boleh kosong.');
  }
  if (cleanOptions.length < 2 || cleanOptions.length > 12) {
    throw new Error('Poll harus memiliki minimal 2 dan maksimal 12 pilihan berbeda.');
  }

  const maxAnswer = Math.min(
    Math.max(Math.floor(params.maxAnswer ?? 1), 1),
    cleanOptions.length
  );

  const sent = await gowa.sendPoll({
    phone: params.chatId,
    question: cleanQuestion,
    options: cleanOptions,
    max_answer: maxAnswer,
  });

  const pollId = sent.messageId || `poll-${Date.now()}`;
  return savePoll(db, {
    poll_wa_id: pollId,
    chat_id: params.chatId,
    kind: 'group_poll',
    question: cleanQuestion,
    options: cleanOptions,
    meta: { maxAnswer },
  });
}

export function summarizePollTally(
  poll: StoredPoll,
  votes: StoredPollVote[]
): {
  totalVoters: number;
  tally: Array<{
    option: string;
    count: number;
    voters: Array<{ jid: string; phone: string; name: string }>;
  }>;
} {
  const map = new Map<
    string,
    Array<{ jid: string; phone: string; name: string }>
  >();
  for (const opt of poll.options) {
    map.set(opt, []);
  }

  for (const v of votes) {
    const phone = extractPhoneFromJid(v.voter_jid);
    const voterInfo = {
      jid: v.voter_jid,
      phone,
      name: v.voter_name || (phone ? `+${phone}` : v.voter_jid),
    };
    for (const choice of v.selected_options) {
      const bucket = map.get(choice);
      if (bucket) {
        bucket.push(voterInfo);
      }
    }
  }

  const tally = poll.options.map((option) => {
    const voters = map.get(option) ?? [];
    return {
      option,
      count: voters.length,
      voters,
    };
  });

  return {
    totalVoters: votes.length,
    tally,
  };
}

function formatPollResultsText(
  poll: StoredPoll,
  votes: StoredPollVote[]
): string {
  const { totalVoters, tally } = summarizePollTally(poll, votes);
  const lines = [
    `*📊 Hasil Poll: ${poll.question}*`,
    `Total pemilih: *${totalVoters}*`,
    '',
  ];

  for (const item of tally) {
    const voterNames =
      item.voters.length > 0
        ? ` — _${item.voters.map((v) => v.name).join(', ')}_`
        : '';
    lines.push(`• *${item.option}*: *${item.count}* suara${voterNames}`);
  }

  return lines.join('\n');
}

export interface PollVoteHandlerDeps {
  db: AppDatabase;
  gowa: GowaClient;
  ai: GoogleGenAI;
  config: AppConfig;
}

export async function handlePollVoteEvent(
  deps: PollVoteHandlerDeps,
  payload: GowaMessagePayload
): Promise<void> {
  const { db, gowa, ai, config } = deps;
  if (payload.is_from_me === true) return;

  const chatId = (payload.chat_id ?? '').trim();
  const pollWaId = (payload.poll?.poll_id ?? '').trim();
  if (!chatId || !pollWaId) return;
  if (config.allowedChats.length > 0 && !config.allowedChats.includes(chatId)) {
    return;
  }

  const storedPoll = getPollById(db, chatId, pollWaId);
  if (!storedPoll) return;

  const selected = resolveSelectedPollOptions(storedPoll.options, payload.poll);
  const voterJid = payload.from || chatId;
  const voterName = resolveSenderName(payload);

  // 1. Group voting poll -> store/update vote tally silently
  if (storedPoll.kind === 'group_poll') {
    recordPollVote(db, {
      chat_id: chatId,
      poll_wa_id: pollWaId,
      voter_jid: voterJid,
      voter_name: voterName,
      selected_options: selected,
    });
    console.log(
      `[poll] Recorded vote poll=${pollWaId} chat=${chatId} voter=${voterJid} choices=${JSON.stringify(selected)}`
    );
    return;
  }

  // Ignore withdrawn votes on action/menu polls
  if (selected.length === 0) return;
  const chosen = selected[0];

  // 2. Approval Poll (1-tap confirmation)
  if (storedPoll.kind === 'approval') {
    if (storedPoll.status !== 'open') return;
    closePoll(db, chatId, pollWaId);

    if (chosen === APPROVAL_NO_OPTION || chosen.startsWith('❌')) {
      await gowa.sendMessage({
        phone: chatId,
        message: '❎ Aksi dibatalkan.',
        reply_message_id: pollWaId,
      });
      return;
    }

    const meta = storedPoll.meta ?? {};
    if (meta.action === 'reset_transactions') {
      const today = getTodayDate(config.timezone);
      const isTodayOnly = meta.scope === 'today';
      const deleted = deleteTransactionsByRange(
        db,
        chatId,
        isTodayOnly ? { startDate: today, endDate: today } : {}
      );
      const scopeLabel = isTodayOnly ? `hari ini (${today})` : 'semua periode';
      await gowa.sendMessage({
        phone: chatId,
        message: `✅ *${deleted} transaksi* (${scopeLabel}) telah dihapus.`,
        reply_message_id: pollWaId,
      });
      console.log(
        `[poll] Approved reset_transactions (${String(meta.scope)}) chat=${chatId} deleted=${deleted}`
      );
    } else if (meta.action === 'outbound_message') {
      const targetJid = String(meta.targetJid ?? '');
      const targetLabel = String(meta.targetLabel ?? targetJid);
      const outMsg = String(meta.message ?? '');
      const sendAtUtc =
        typeof meta.sendAtUtc === 'string' && meta.sendAtUtc
          ? meta.sendAtUtc
          : null;

      if (!targetJid || !outMsg) return;

      const nowIso = new Date().toISOString();
      if (!sendAtUtc || sendAtUtc <= nowIso) {
        await gowa.sendMessage({ phone: targetJid, message: outMsg });
        await gowa.sendMessage({
          phone: chatId,
          message: `✅ Pesan ke *${targetLabel}* sudah dikirim sekarang.`,
          reply_message_id: pollWaId,
        });
        console.log(`[poll] Sent immediate outbound message to=${targetJid}`);
      } else {
        const scheduled = addScheduledMessage(db, {
          requester_chat_id: chatId,
          target_jid: targetJid,
          target_label: targetLabel,
          message: outMsg,
          send_at: sendAtUtc,
        });
        const localStr = formatUtcIsoToLocal(sendAtUtc, config.timezone);
        const confirmSent = await gowa.sendMessage({
          phone: chatId,
          message: `✅ Pesan ke *${targetLabel}* dijadwalkan pada *${localStr}* (#${scheduled.id}).\n_React 🗑️ untuk batalkan, atau cek \`/jadwalpesan\`._`,
          reply_message_id: pollWaId,
        });
        if (confirmSent.messageId) {
          recordMessageAction(db, {
            chat_id: chatId,
            bot_wa_id: confirmSent.messageId,
            entity_type: 'scheduled_message',
            entity_id: scheduled.id,
          });
        }
        console.log(
          `[poll] Scheduled outbound message #${scheduled.id} to=${targetJid} at=${sendAtUtc}`
        );
      }
    }
    return;
  }

  // 3. Interactive Quick Menu Poll (/menu)
  if (storedPoll.kind === 'menu') {
    const actionsMap =
      (storedPoll.meta?.actions as Record<string, string> | undefined) ??
      QUICK_MENU_ACTIONS;
    const cmdText = actionsMap[chosen];
    if (!cmdText) return;

    const isGroup = chatId.endsWith('@g.us');
    const progressLabel = getInitialProgressLabel(cmdText);
    let progressId: string | undefined;

    if (progressLabel) {
      const sentProgress = await gowa.sendMessage({
        phone: chatId,
        message: progressLabel,
        reply_message_id: isGroup ? pollWaId : undefined,
      });
      progressId = sentProgress.messageId;
    }

    try {
      const replyText = await handleCommand({
        db,
        ai,
        gowa,
        model: config.geminiModel,
        ttsModel: config.geminiTtsModel,
        ttsVoice: config.geminiTtsVoice,
        timeZone: config.timezone,
        billReminderHour: config.billReminderHour,
        chatId,
        isGroup,
        senderJid: voterJid,
        senderName: voterName,
        text: cmdText,
      });

      if (!replyText) return;

      let finalId: string | undefined;
      if (progressId && replyText.length <= MAX_WHATSAPP_TEXT_LENGTH) {
        const ok = await gowa.updateMessage(chatId, progressId, replyText);
        if (ok) finalId = progressId;
      }
      if (!finalId) {
        if (progressId) await gowa.revokeMessage(chatId, progressId);
        const sent = await gowa.sendMessage({
          phone: chatId,
          message: replyText,
          reply_message_id: isGroup ? pollWaId : undefined,
        });
        finalId = sent.messageId;
      }

      saveMessage(db, {
        chat_id: chatId,
        wa_message_id: finalId ?? null,
        role: 'assistant',
        sender_name: 'Assistant',
        content: replyText,
        is_broadcast: true,
      });
      console.log(`[poll] Executed menu action "${cmdText}" for chat=${chatId}`);
    } catch (err) {
      console.error(`[poll] Failed menu action "${cmdText}" for chat=${chatId}:`, err);
      const errMsg =
        'Maaf, terjadi kendala saat menjalankan aksi menu tersebut. Silakan coba lagi sebentar lagi.';
      const updated = progressId
        ? await gowa.updateMessage(chatId, progressId, errMsg)
        : false;
      if (!updated) {
        await gowa.sendMessage({
          phone: chatId,
          message: errMsg,
          reply_message_id: isGroup ? pollWaId : undefined,
        });
      }
    }
  }
}

export function getLatestGroupPollReport(
  db: AppDatabase,
  chatId: string
): string {
  const poll = getLatestGroupPoll(db, chatId);
  if (!poll) {
    return '*📊 Hasil Poll*\n\n_Belum ada poll yang dibuat di chat ini._\nGunakan `/poll Pertanyaan | Opsi 1 | Opsi 2` atau minta lewat chat AI.';
  }
  const votes = getPollVotes(db, chatId, poll.poll_wa_id);
  return formatPollResultsText(poll, votes);
}
