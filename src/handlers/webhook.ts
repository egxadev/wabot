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
import { logGroupMessage } from '../db/group-logs.js';
import {
  DEFAULT_MAX_MEDIA_BYTES,
  inferMimeTypeFromPath,
  normalizeMimeType,
  type GowaClient,
} from '../whatsapp/client.js';
import type {
  GowaMediaObject,
  GowaMessagePayload,
  GowaWebhookEvent,
} from '../whatsapp/types.js';
import {
  extractPhoneFromJid,
  normalizeJid,
  verifyWebhookSignature,
} from '../whatsapp/signature.js';
import type { AssistantMedia, AssistantService } from '../services/ai.js';
import { handleCommand } from './commands.js';

export type SupportedMediaKind = 'image' | 'audio' | 'document';

export interface MediaDescriptor {
  kind: SupportedMediaKind;
  mimeType?: string;
  fileName?: string;
  fileLength?: number;
  fallbackPath?: string;
}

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
  media?: MediaDescriptor;
}

const SUPPORTED_GEMINI_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/webm',
  'audio/aac',
  'audio/flac',
  'application/pdf',
]);

const DEFAULT_MEDIA_PROMPTS: Record<SupportedMediaKind, string> = {
  image:
    'Analisa gambar ini. Jika ini struk belanja, nota, atau bukti transfer, ekstrak detailnya dan catat sebagai transaksi keuangan (atau tagihan jika belum dibayar). Jika bukan, jelaskan singkat atau bantu sesuai konteks gambar.',
  audio:
    'Dengarkan voice note ini, pahami maksud pengirim, dan jalankan tool yang sesuai atau jawab pertanyaannya dengan singkat.',
  document:
    'Baca dokumen PDF ini. Jika ini tagihan/invoice atau bukti pembayaran, ekstrak detail pentingnya dan catat dengan tool yang sesuai. Jika bukan, rangkum poin utamanya.',
};

function readMediaObject(
  field: string | GowaMediaObject | undefined
): { path?: string; caption?: string; filename?: string } {
  if (!field) return {};
  if (typeof field === 'string') return { path: field };
  return {
    path: field.url || field.path,
    caption: field.caption,
    filename: field.filename,
  };
}

export function extractSupportedMedia(
  payload: GowaMessagePayload
): { media: MediaDescriptor; caption: string } | null {
  const mediaType = (payload.media_type ?? '').trim().toLowerCase();
  const mimeFromInfo = normalizeMimeType(payload.media_info?.mime_type);
  const fileLength = payload.media_info?.file_length;

  const imgObj = readMediaObject(payload.image);
  const audioObj = readMediaObject(payload.audio);
  const docObj = readMediaObject(payload.document);

  let kind: SupportedMediaKind | null = null;
  let fallbackPath: string | undefined = payload.url;
  let caption = '';
  let fileName = payload.media_info?.file_name || payload.filename;

  if (mediaType === 'image' || Boolean(payload.image)) {
    kind = 'image';
    fallbackPath = imgObj.path || fallbackPath;
    caption = imgObj.caption ?? '';
  } else if (
    mediaType === 'audio' ||
    mediaType === 'ptt' ||
    mediaType === 'voice' ||
    Boolean(payload.audio)
  ) {
    kind = 'audio';
    fallbackPath = audioObj.path || fallbackPath;
  } else if (mediaType === 'document' || Boolean(payload.document)) {
    fileName = fileName || docObj.filename;
    fallbackPath = docObj.path || fallbackPath;
    caption = docObj.caption ?? '';
    const inferredMime =
      mimeFromInfo || inferMimeTypeFromPath(fileName) || inferMimeTypeFromPath(fallbackPath);
    if (inferredMime === 'application/pdf') {
      kind = 'document';
    }
  }

  if (!kind) return null;

  const mimeType =
    mimeFromInfo ||
    inferMimeTypeFromPath(fileName) ||
    inferMimeTypeFromPath(fallbackPath) ||
    undefined;

  return {
    media: {
      kind,
      ...(mimeType ? { mimeType } : {}),
      ...(fileName ? { fileName } : {}),
      ...(typeof fileLength === 'number' ? { fileLength } : {}),
      ...(fallbackPath ? { fallbackPath } : {}),
    },
    caption: caption.trim(),
  };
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
  const extractedMedia = extractSupportedMedia(payload);
  const media = extractedMedia?.media;
  const rawBody = (payload.body ?? extractedMedia?.caption ?? '').trim();

  if (payload.is_from_me === true) {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'is_from_me' };
  }
  if (!chatId) {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'missing_chat_id' };
  }
  if (chatId === 'status@broadcast') {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'status_broadcast' };
  }
  if (!rawBody && !media) {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'empty_body' };
  }
  if (opts.allowedChats.length > 0 && !opts.allowedChats.includes(chatId)) {
    return { shouldProcess: false, isGroup, cleanedText: '', reason: 'not_in_allowed_chats' };
  }

  const prefix = opts.botPrefix.trim();
  const stripBotPrefix = (text: string): { matched: boolean; stripped: string } => {
    if (!prefix) return { matched: false, stripped: text };
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const prefixRegex = new RegExp(`^${escapedPrefix}(?:\\s+|$)`, 'i');
    if (!prefixRegex.test(text)) return { matched: false, stripped: text };
    const stripped = text.replace(prefixRegex, '').trim();
    return { matched: true, stripped };
  };

  const fallbackPrompt = media
    ? DEFAULT_MEDIA_PROMPTS[media.kind]
    : 'Halo, ada yang bisa dibantu?';

  // Personal chat responds to all messages & supported media (strip optional bot prefix like !ai)
  if (!isGroup) {
    if (!rawBody && media) {
      return {
        shouldProcess: true,
        isGroup: false,
        cleanedText: fallbackPrompt,
        reason: 'personal_media',
        media,
      };
    }
    const prefixed = stripBotPrefix(rawBody);
    return {
      shouldProcess: true,
      isGroup: false,
      cleanedText: prefixed.matched ? prefixed.stripped || fallbackPrompt : rawBody,
      reason: media ? 'personal_media' : 'personal_chat',
      ...(media ? { media } : {}),
    };
  }

  // Group chat: command or prefix trigger
  if (rawBody.startsWith('/')) {
    return {
      shouldProcess: true,
      isGroup: true,
      cleanedText: rawBody,
      reason: 'group_command',
      ...(media ? { media } : {}),
    };
  }

  const groupPrefixed = stripBotPrefix(rawBody);
  if (groupPrefixed.matched) {
    return {
      shouldProcess: true,
      isGroup: true,
      cleanedText: groupPrefixed.stripped || fallbackPrompt,
      reason: 'group_prefix',
      ...(media ? { media } : {}),
    };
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
      cleanedText: cleaned || fallbackPrompt,
      reason: 'group_mention',
      ...(media ? { media } : {}),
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
      cleanedText: rawBody || fallbackPrompt,
      reason: 'group_reply_to_bot',
      ...(media ? { media } : {}),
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

function formatStoredUserContent(
  cleanedText: string,
  media?: MediaDescriptor
): string {
  if (!media) return cleanedText;
  if (media.kind === 'image') return `[Gambar] ${cleanedText}`;
  if (media.kind === 'audio') return `[Voice Note] ${cleanedText}`;
  const label = media.fileName ? `PDF: ${media.fileName}` : 'PDF';
  return `[${label}] ${cleanedText}`;
}

async function processIncomingMessage(
  deps: WebhookDependencies,
  payload: GowaMessagePayload,
  isGroup: boolean,
  cleanedText: string,
  media?: MediaDescriptor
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
  await Promise.all([
    gowa.sendChatPresence(chatId, 'start'),
    gowa.sendReaction(chatId, payload.id, '⏳'),
  ]);

  let succeeded = false;
  try {
    let via: 'command' | 'gemini' | 'gemini+media' = 'command';
    let replyText: string | null = null;

    if (!media) {
      replyText = await handleCommand({
        db,
        ai,
        gowa,
        model: config.geminiModel,
        timeZone: config.timezone,
        billReminderHour: config.billReminderHour,
        chatId,
        isGroup,
        senderJid,
        senderName,
        text: cleanedText,
      });
    }

    if (replyText === null) {
      let assistantMedia: AssistantMedia | undefined;
      if (media) {
        if (media.fileLength && media.fileLength > DEFAULT_MAX_MEDIA_BYTES) {
          throw new Error('Ukuran file terlalu besar (maksimal 15 MB).');
        }
        const downloaded = await gowa.downloadMedia({
          messageId: payload.id,
          chatId,
          fallbackPath: media.fallbackPath,
          expectedMimeType: media.mimeType,
          fileName: media.fileName,
          maxBytes: DEFAULT_MAX_MEDIA_BYTES,
        });
        if (!SUPPORTED_GEMINI_MIMES.has(downloaded.mimeType)) {
          throw new Error(`Format media tidak didukung (${downloaded.mimeType}).`);
        }
        assistantMedia = {
          dataBase64: downloaded.buffer.toString('base64'),
          mimeType: downloaded.mimeType,
          kind: media.kind,
          fileName: downloaded.fileName,
        };
        via = 'gemini+media';
      } else {
        via = 'gemini';
      }

      console.log(
        `[webhook] Handling id=${payload.id} chat=${chatId} via=${via}${assistantMedia ? ` mime=${assistantMedia.mimeType}` : ''}`
      );
      replyText = await assistant.reply({
        chatId,
        isGroup,
        senderJid,
        senderName,
        userText: cleanedText,
        quotedBody: payload.quoted_body,
        media: assistantMedia,
      });
    } else {
      console.log(`[webhook] Handling id=${payload.id} chat=${chatId} via=${via}`);
    }

    saveMessage(db, {
      chat_id: chatId,
      wa_message_id: payload.id,
      role: 'user',
      sender_name: senderName,
      content: formatStoredUserContent(cleanedText, media),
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

    succeeded = true;
    console.log(
      `[webhook] Replied id=${payload.id} chat=${chatId} via=${via} sentId=${sent.messageId ?? '-'} durationMs=${Date.now() - startedAt}`
    );
  } catch (err) {
    console.error(`[webhook] Failed processing message ${payload.id}:`, err);
    const errMsg =
      err instanceof Error &&
      (err.message.includes('Ukuran') || err.message.includes('Format media'))
        ? `Maaf, ${err.message}`
        : 'Maaf, terjadi kendala saat memproses pesanmu. Silakan coba lagi sebentar lagi.';
    try {
      const sent = await gowa.sendMessage({
        phone: chatId,
        message: errMsg,
        reply_message_id: isGroup ? payload.id : undefined,
      });
      if (sent.messageId) {
        saveMessage(db, {
          chat_id: chatId,
          wa_message_id: sent.messageId,
          role: 'assistant',
          sender_name: 'Assistant',
          content: '(error response)',
          is_broadcast: true,
        });
      }
    } catch (sendErr) {
      console.error('[webhook] Failed sending error message:', sendErr);
    }
  } finally {
    await Promise.all([
      gowa.sendChatPresence(chatId, 'stop'),
      gowa.sendReaction(chatId, payload.id, succeeded ? '✅' : '❌'),
    ]);
  }
}

export function registerWebhookRoutes(app: Hono, deps: WebhookDependencies): void {
  const { db, config } = deps;
  const chatQueues = new Map<string, Promise<void>>();

  const enqueueChatTask = (chatId: string, task: () => Promise<void>): void => {
    const prev = chatQueues.get(chatId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(task)
      .catch((err) => {
        console.error(`[webhook] Unhandled queue error for chat=${chatId}:`, err);
      })
      .finally(() => {
        if (chatQueues.get(chatId) === next) {
          chatQueues.delete(chatId);
        }
      });
    chatQueues.set(chatId, next);
  };

  app.get('/health', (c) => {
    return c.json({
      status: 'ok',
      time: new Date().toISOString(),
    });
  });

  const maxWebhookBytes = 1024 * 1024; // 1 MB

  app.post('/webhook', async (c) => {
    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > maxWebhookBytes) {
        console.warn(`[webhook] 413 payload too large (content-length=${len})`);
        return c.json({ ok: false, error: 'Payload too large' }, 413);
      }
    }

    const rawBody = await c.req.text();
    if (Buffer.byteLength(rawBody, 'utf8') > maxWebhookBytes) {
      console.warn('[webhook] 413 payload too large');
      return c.json({ ok: false, error: 'Payload too large' }, 413);
    }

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
      `[webhook] Incoming id=${payload.id ?? '-'} chat=${payload.chat_id ?? '-'} from=${payload.from ?? '-'} isFromMe=${Boolean(payload.is_from_me)} isGroup=${decision.isGroup} media=${decision.media?.kind ?? 'none'} process=${decision.shouldProcess} reason=${decision.reason} body="${previewText(payload.body ?? '')}"`
    );

    if (payload.id) {
      markWebhookProcessed(db, payload.id);
    }

    // Passively archive non-command group messages for /rangkum (only for allowed chats)
    if (
      decision.isGroup &&
      payload.is_from_me !== true &&
      decision.reason !== 'not_in_allowed_chats'
    ) {
      const rawLogText = (payload.body ?? '').trim();
      const escapedPrefix = config.botPrefix
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const isBotPrefixMsg =
        escapedPrefix.length > 0 &&
        new RegExp(`^${escapedPrefix}(?:\\s+|$)`, 'i').test(rawLogText);

      if (rawLogText && !rawLogText.startsWith('/') && !isBotPrefixMsg) {
        const senderName =
          payload.sender_display_name?.trim() ||
          payload.from_name?.trim() ||
          extractPhoneFromJid(payload.from) ||
          'Anggota';
        logGroupMessage(db, payload.chat_id, senderName, rawLogText);
      }
    }

    if (!decision.shouldProcess) {
      return c.json({ ok: true, ignored: true });
    }

    // Respond immediately so GOWA never times out waiting for Gemini/external APIs
    enqueueChatTask(payload.chat_id, () =>
      processIncomingMessage(
        deps,
        payload,
        decision.isGroup,
        decision.cleanedText,
        decision.media
      )
    );
    return c.json({ ok: true });
  });
}
