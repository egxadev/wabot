import type { Hono } from 'hono';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/index.js';
import {
  isBotMessageId,
  isWebhookProcessed,
  markWebhookProcessed,
  saveMessage,
} from '../db/messages.js';
import type { GowaClient } from '../whatsapp/client.js';
import type { GowaMessagePayload, GowaWebhookEvent } from '../whatsapp/types.js';
import {
  extractPhoneFromJid,
  normalizeJid,
  verifyWebhookSignature,
} from '../whatsapp/signature.js';
import type { AssistantService } from '../services/ai.js';
import { handleCommand } from './commands.js';

export interface ShouldProcessOptions {
  deviceJid?: string;
  botPhone?: string;
  botPrefix: string;
  allowedChats: string[];
  isBotReplyTarget: (repliedToId: string | undefined) => boolean;
}

export interface ShouldProcessResult {
  shouldProcess: boolean;
  isGroup: boolean;
  cleanedText: string;
  reason: string;
}

function previewText(text: string, maxLen = 80): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen)}...`;
}

export function shouldProcessMessage(
  payload: GowaMessagePayload,
  opts: ShouldProcessOptions
): ShouldProcessResult {
  const chatId = payload.chat_id ?? '';
  const isGroup = chatId.endsWith('@g.us');
  const rawBody = (payload.body ?? '').trim();

  if (payload.is_from_me === true) {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'is_from_me' };
  }
  if (!chatId) {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'missing_chat_id' };
  }
  if (chatId === 'status@broadcast') {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'status_broadcast' };
  }
  if (!rawBody) {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'empty_body' };
  }
  if (opts.allowedChats.length > 0 && !opts.allowedChats.includes(chatId)) {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'not_in_allowed_chats' };
  }

  // Personal chat responds to all messages
  if (!isGroup) {
    return { shouldProcess: true, isGroup: false, cleanedText: rawBody, reason: 'personal_chat' };
  }

  // Group chat: command or prefix trigger
  if (rawBody.startsWith('/')) {
    return { shouldProcess: true, isGroup: true, cleanedText: rawBody, reason: 'group_command' };
  }

  const prefix = opts.botPrefix.trim();
  if (prefix) {
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const prefixRegex = new RegExp(`^${escapedPrefix}(?:\\s+|$)`, 'i');
    if (prefixRegex.test(rawBody)) {
      const stripped = rawBody.replace(prefixRegex, '').trim();
      return {
        shouldProcess: true,
        isGroup: true,
        cleanedText: stripped || 'Halo, ada yang bisa dibantu?',
        reason: 'group_prefix',
      };
    }
  }

  const normalizedDeviceJid = normalizeJid(opts.deviceJid);
  const botPhoneDigits = (
    opts.botPhone || extractPhoneFromJid(normalizedDeviceJid)
  ).replace(/\D/g, '');

  const isTargetJid = (jid: string | undefined): boolean => {
    const norm = normalizeJid(jid);
    if (!norm) return false;
    if (normalizedDeviceJid && norm === normalizedDeviceJid) return true;
    if (botPhoneDigits && extractPhoneFromJid(norm) === botPhoneDigits) return true;
    return false;
  };

  // Group chat: @mention trigger
  const mentionedViaList = (payload.mentions ?? []).some((m) => isTargetJid(m));
  const mentionedViaText =
    botPhoneDigits.length > 0 && new RegExp(`@${botPhoneDigits}\\b`).test(rawBody);

  if (mentionedViaList || mentionedViaText) {
    const cleaned = botPhoneDigits
      ? rawBody.replace(new RegExp(`@${botPhoneDigits}\\b`, 'g'), '').trim()
      : rawBody;
    return {
      shouldProcess: true,
      isGroup: true,
      cleanedText: cleaned || 'Halo, ada yang bisa dibantu?',
      reason: 'group_mention',
    };
  }

  // Group chat: reply to a bot message
  if (
    isTargetJid(payload.replied_to_sender) ||
    opts.isBotReplyTarget(payload.replied_to_id)
  ) {
    return {
      shouldProcess: true,
      isGroup: true,
      cleanedText: rawBody,
      reason: 'group_reply_to_bot',
    };
  }

  return { shouldProcess: false, isGroup: true, cleanedText: '', reason: 'group_no_trigger' };
}

export interface WebhookDependencies {
  db: AppDatabase;
  gowa: GowaClient;
  ai: GoogleGenAI;
  assistant: AssistantService;
  config: AppConfig;
}

async function processIncomingMessage(
  deps: WebhookDependencies,
  payload: GowaMessagePayload,
  isGroup: boolean,
  cleanedText: string
): Promise<void> {
  const { db, gowa, ai, assistant, config } = deps;
  const chatId = payload.chat_id;
  const senderJid = payload.from || chatId;
  const senderName =
    payload.sender_display_name?.trim() ||
    payload.from_name?.trim() ||
    extractPhoneFromJid(senderJid) ||
    'User';

  const startedAt = Date.now();
  await gowa.sendChatPresence(chatId, 'start');
  try {
    let via: 'command' | 'gemini' = 'command';
    let replyText = await handleCommand({
      db,
      ai,
      model: config.geminiModel,
      timeZone: config.timezone,
      billReminderHour: config.billReminderHour,
      chatId,
      senderJid,
      senderName,
      text: cleanedText,
    });

    if (replyText === null) {
      via = 'gemini';
      console.log(`[webhook] Handling id=${payload.id} chat=${chatId} via=${via}`);
      replyText = await assistant.reply({
        chatId,
        isGroup,
        senderJid,
        senderName,
        userText: cleanedText,
        quotedBody: payload.quoted_body,
      });
    } else {
      console.log(`[webhook] Handling id=${payload.id} chat=${chatId} via=${via}`);
    }

    saveMessage(db, {
      chat_id: chatId,
      wa_message_id: payload.id,
      role: 'user',
      sender_name: senderName,
      content: cleanedText,
    });

    const sent = await gowa.sendMessage({
      phone: chatId,
      message: replyText,
      reply_message_id: isGroup ? payload.id : undefined,
    });

    saveMessage(db, {
      chat_id: chatId,
      wa_message_id: sent.messageId ?? null,
      role: 'assistant',
      sender_name: 'Assistant',
      content: replyText,
    });

    console.log(
      `[webhook] Replied id=${payload.id} chat=${chatId} via=${via} sentId=${sent.messageId ?? '-'} durationMs=${Date.now() - startedAt}`
    );
  } catch (err) {
    console.error(`[webhook] Failed processing message ${payload.id}:`, err);
    try {
      const sent = await gowa.sendMessage({
        phone: chatId,
        message: 'Maaf, terjadi kendala saat memproses pesanmu. Silakan coba lagi sebentar lagi.',
        reply_message_id: isGroup ? payload.id : undefined,
      });
      if (sent.messageId) {
        saveMessage(db, {
          chat_id: chatId,
          wa_message_id: sent.messageId,
          role: 'assistant',
          sender_name: 'Assistant',
          content: '(error response)',
        });
      }
    } catch (sendErr) {
      console.error('[webhook] Failed sending error message:', sendErr);
    }
  } finally {
    await gowa.sendChatPresence(chatId, 'stop');
  }
}

export function registerWebhookRoutes(app: Hono, deps: WebhookDependencies): void {
  const { db, config } = deps;

  app.get('/health', (c) => {
    return c.json({
      status: 'ok',
      time: new Date().toISOString(),
    });
  });

  app.post('/webhook', async (c) => {
    const rawBody = await c.req.text();

    if (config.wapiWebhookSecret) {
      const signature = c.req.header('X-Hub-Signature-256');
      if (!verifyWebhookSignature(rawBody, signature, config.wapiWebhookSecret)) {
        console.warn(`[webhook] 401 invalid signature (headerPresent=${Boolean(signature)})`);
        return c.json({ ok: false, error: 'Invalid signature' }, 401);
      }
    }

    let event: GowaWebhookEvent;
    try {
      event = JSON.parse(rawBody) as GowaWebhookEvent;
    } catch {
      console.warn('[webhook] 400 invalid JSON body');
      return c.json({ ok: false, error: 'Invalid JSON' }, 400);
    }

    if (event.event !== 'message' || !event.payload) {
      console.log(
        `[webhook] Ignored event=${String(event.event ?? 'unknown')} hasPayload=${Boolean(event.payload)} keys=${Object.keys(event).join(',')}`
      );
      return c.json({ ok: true, ignored: true });
    }

    const payload = event.payload;
    if (payload.id && isWebhookProcessed(db, payload.id)) {
      console.log(`[webhook] Ignored duplicate id=${payload.id}`);
      return c.json({ ok: true, duplicate: true });
    }

    const decision = shouldProcessMessage(payload, {
      deviceJid: event.device_jid,
      botPhone: config.botPhone,
      botPrefix: config.botPrefix,
      allowedChats: config.allowedChats,
      isBotReplyTarget: (repliedToId) => isBotMessageId(db, repliedToId),
    });

    console.log(
      `[webhook] Incoming id=${payload.id ?? '-'} chat=${payload.chat_id ?? '-'} from=${payload.from ?? '-'} isFromMe=${Boolean(payload.is_from_me)} isGroup=${decision.isGroup} process=${decision.shouldProcess} reason=${decision.reason} body="${previewText(payload.body ?? '')}"`
    );

    if (payload.id) {
      markWebhookProcessed(db, payload.id);
    }

    if (!decision.shouldProcess) {
      return c.json({ ok: true, ignored: true });
    }

    // Respond immediately so GOWA never times out waiting for Gemini/external APIs
    void processIncomingMessage(deps, payload, decision.isGroup, decision.cleanedText);
    return c.json({ ok: true });
  });
}
