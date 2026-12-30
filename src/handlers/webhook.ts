import type { Hono } from 'hono';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/index.js';
import {
  deleteMessagesByWaIds,
  isBotMessageId,
  isWebhookProcessed,
  markWebhookProcessed,
  saveMessage,
} from '../db/messages.js';
import {
  deleteActionsByBotMessageId,
  deleteActionsByUserMessageId,
  getActionsByUserMessageId,
  getBotReplyForUserMessage,
  recordBotReplyPair,
  recordMessageAction,
  type CreatedEntity,
} from '../db/message-actions.js';
import { logGroupMessage } from '../db/group-logs.js';
import {
  getAwaitingRevisionDraft,
  setThreadDraftAwaitingRevision,
} from '../db/threads.js';
import {
  DEFAULT_MAX_MEDIA_BYTES,
  extractInteractiveSelectionId,
  inferMimeTypeFromPath,
  MAX_WHATSAPP_TEXT_LENGTH,
  normalizeMimeType,
  startTypingSession,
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
  resolveChatPresenceTarget,
  resolveSenderName,
  verifyWebhookSignature,
} from '../whatsapp/signature.js';
import type { AssistantMedia, AssistantService } from '../services/ai.js';
import { handleCommand } from './commands.js';
import {
  handleReactionEvent,
  handleRevokedEvent,
  rollbackEntities,
} from './interactive.js';
import { handlePollVoteEvent } from './polls.js';
import {
  createThreadsClientFromConfig,
  extractShopeeUrl,
  handleThreadsInteractiveSelection,
  ingestShopeeLinkAndCreateDraft,
  reviseAndStoreDraft,
  sendDraftReviewInteractive,
  THREADS_BUTTON_PREFIX,
  type ThreadsClient,
} from '../services/threads.js';

type SupportedMediaKind = 'image' | 'audio' | 'document';

interface MediaDescriptor {
  kind: SupportedMediaKind;
  mimeType?: string;
  fileName?: string;
  fileLength?: number;
  fallbackPath?: string;
}

interface ShouldProcessOptions {
  deviceJid?: string;
  botPhone?: string;
  botPrefix: string;
  allowedChats: string[];
  isBotReplyTarget: (repliedToId: string | undefined) => boolean;
}

interface ShouldProcessResult {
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

function extractSupportedMedia(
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

function previewText(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= 80) return collapsed;
  return `${collapsed.slice(0, 80)}...`;
}

function stripBotPrefix(
  text: string,
  rawPrefix: string
): { matched: boolean; stripped: string } {
  const prefix = rawPrefix.trim();
  if (!prefix) return { matched: false, stripped: text };
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefixRegex = new RegExp(`^${escapedPrefix}(?:\\s+|$)`, 'i');
  if (!prefixRegex.test(text)) return { matched: false, stripped: text };
  return { matched: true, stripped: text.replace(prefixRegex, '').trim() };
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
    const prefixed = stripBotPrefix(rawBody, opts.botPrefix);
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

  const groupPrefixed = stripBotPrefix(rawBody, opts.botPrefix);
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

interface WebhookDependencies {
  db: AppDatabase;
  gowa: GowaClient;
  ai: GoogleGenAI;
  assistant: AssistantService;
  config: AppConfig;
  threads?: ThreadsClient;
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

interface ProcessMessageOptions {
  targetUserWaId?: string;
  existingBotWaId?: string;
  isEdited?: boolean;
}

async function processIncomingMessage(
  deps: WebhookDependencies,
  payload: GowaMessagePayload,
  isGroup: boolean,
  cleanedText: string,
  media?: MediaDescriptor,
  options: ProcessMessageOptions = {}
): Promise<void> {
  const { db, gowa, ai, assistant, config } = deps;
  const chatId = payload.chat_id;
  const targetUserWaId = options.targetUserWaId || payload.id;
  const senderJid = payload.from || chatId;
  const senderName = resolveSenderName(payload);

  const startedAt = Date.now();
  const [, typing] = await Promise.all([
    gowa.markMessageAsRead(chatId, targetUserWaId),
    startTypingSession(gowa, resolveChatPresenceTarget(payload)),
  ]);

  const existingBotMessageId = options.existingBotWaId;

  const createdEntities: CreatedEntity[] = [];
  const onEntityCreated = (entity: CreatedEntity) => {
    createdEntities.push(entity);
  };
  try {
    let via: 'command' | 'gemini' | 'gemini+media' = 'command';
    let replyText: string | null = null;
    const threadsClient =
      deps.threads ?? createThreadsClientFromConfig(config);

    // Handle active Threads draft revision mode before normal command/Gemini flow
    if (!media && !cleanedText.startsWith('/')) {
      const awaitingDraft = getAwaitingRevisionDraft(db, chatId);
      if (awaitingDraft) {
        if (/^(batal|cancel)$/i.test(cleanedText)) {
          setThreadDraftAwaitingRevision(db, chatId, awaitingDraft.id, false);
          replyText = `❎ Mode revisi untuk Draft Threads #${awaitingDraft.id} dibatalkan.`;
        } else {
          const revised = await reviseAndStoreDraft(
            { db, ai, model: config.geminiModel },
            {
              chatId,
              draftId: awaitingDraft.id,
              instruction: cleanedText,
            }
          );
          await sendDraftReviewInteractive(
            { db, gowa },
            chatId,
            revised,
            `✏️ Hasil Revisi Draft #${revised.id}`
          );
          replyText = '';
        }
      }
    }

    if (!media && replyText === null) {
      replyText = await handleCommand({
        db,
        ai,
        gowa,
        model: config.geminiModel,
        ttsModel: config.geminiTtsModel,
        ttsVoice: config.geminiTtsVoice,
        timeZone: config.timezone,
        billReminderHour: config.billReminderHour,
        threadsScheduleHours: config.threadsScheduleHours,
        threadsAutoLinkMinViews: config.threadsAutoLinkMinViews,
        threadsAutoLinkMaxWaitMinutes: config.threadsAutoLinkMaxWaitMinutes,
        threadsClient,
        chatId,
        isGroup,
        senderJid,
        senderName,
        text: cleanedText,
        replyToMessageId: targetUserWaId,
        onEntityCreated,
      });
    }

    if (replyText === null) {
      let assistantMedia: AssistantMedia | undefined;
      if (media) {
        if (media.fileLength && media.fileLength > DEFAULT_MAX_MEDIA_BYTES) {
          throw new Error('Ukuran file terlalu besar (maksimal 15 MB).');
        }
        const downloaded = await gowa.downloadMedia({
          messageId: targetUserWaId,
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
        };
        via = 'gemini+media';
      } else {
        via = 'gemini';
      }

      // Fast-path: pasting a Shopee link (with optional product screenshot) auto-saves & generates interactive draft
      const shopeeUrl = !cleanedText.startsWith('/')
        ? extractShopeeUrl(cleanedText)
        : null;
      if (shopeeUrl) {
        const { draft } = await ingestShopeeLinkAndCreateDraft(
          {
            db,
            ai,
            model: config.geminiModel,
            timeZone: config.timezone,
            autoLinkMinViews: config.threadsAutoLinkMinViews ?? 50,
          },
          {
            chatId,
            rawText: cleanedText,
            shopeeUrl,
            media: assistantMedia?.mimeType.startsWith('image/')
              ? assistantMedia
              : undefined,
          }
        );
        await sendDraftReviewInteractive(
          { db, gowa },
          chatId,
          draft,
          `🛍️ Draft Shopee #${draft.id}`
        );
        replyText = '';
      } else {
        console.log(
          `[webhook] Handling id=${targetUserWaId} chat=${chatId} via=${via}${options.isEdited ? ' (edited)' : ''}${assistantMedia ? ` mime=${assistantMedia.mimeType}` : ''}`
        );
        replyText = await assistant.reply({
          chatId,
          isGroup,
          senderJid,
          senderName,
          userText: cleanedText,
          quotedBody: payload.quoted_body,
          media: assistantMedia,
          onEntityCreated,
          onTypingRefresh: typing.refresh,
        });
      }
    } else {
      console.log(
        `[webhook] Handling id=${targetUserWaId} chat=${chatId} via=${via}${options.isEdited ? ' (edited)' : ''}`
      );
    }

    if (createdEntities.length > 0 && !replyText.includes('_React ❌')) {
      replyText = `${replyText}\n\n_React ❌ untuk batalkan._`;
    }
    if (options.isEdited) {
      replyText = `${replyText}\n_(diperbarui)_`;
    }

    saveMessage(db, {
      chat_id: chatId,
      wa_message_id: targetUserWaId,
      role: 'user',
      sender_name: senderName,
      content: formatStoredUserContent(cleanedText, media),
    });

    // Commands like /menu, /poll, /reset already dispatched a native Poll directly and returned ''
    if (replyText === '') {
      await typing.stop();
      console.log(
        `[webhook] Handled native poll command id=${targetUserWaId} chat=${chatId} durationMs=${Date.now() - startedAt}`
      );
      return;
    }

    await typing.stop();

    let finalBotMessageId: string | undefined;
    if (existingBotMessageId && replyText.length <= MAX_WHATSAPP_TEXT_LENGTH) {
      const updated = await gowa.updateMessage(chatId, existingBotMessageId, replyText);
      if (updated) {
        finalBotMessageId = existingBotMessageId;
      }
    }

    if (!finalBotMessageId) {
      if (existingBotMessageId) {
        await gowa.revokeMessage(chatId, existingBotMessageId);
      }
      const sent = await gowa.sendMessage({
        phone: chatId,
        message: replyText,
        reply_message_id: isGroup ? targetUserWaId : undefined,
      });
      finalBotMessageId = sent.messageId;
    }

    saveMessage(db, {
      chat_id: chatId,
      wa_message_id: finalBotMessageId ?? null,
      role: 'assistant',
      sender_name: 'Assistant',
      content: replyText,
    });

    if (targetUserWaId && finalBotMessageId) {
      recordBotReplyPair(db, chatId, targetUserWaId, finalBotMessageId);
    }
    for (const entity of createdEntities) {
      recordMessageAction(db, {
        chat_id: chatId,
        user_wa_id: targetUserWaId || null,
        bot_wa_id: finalBotMessageId ?? null,
        entity_type: entity.entityType,
        entity_id: entity.entityId,
        meta: entity.meta ?? null,
      });
    }

    console.log(
      `[webhook] Replied id=${targetUserWaId} chat=${chatId} via=${via} sentId=${finalBotMessageId ?? '-'} durationMs=${Date.now() - startedAt}`
    );
  } catch (err) {
    console.error(`[webhook] Failed processing message ${targetUserWaId}:`, err);
    const errMsg =
      err instanceof Error &&
      (err.message.includes('Ukuran') || err.message.includes('Format media'))
        ? `Maaf, ${err.message}`
        : 'Maaf, terjadi kendala saat memproses pesanmu. Silakan coba lagi sebentar lagi.';
    try {
      await typing.stop();
      let errSentId: string | undefined;
      if (existingBotMessageId) {
        const updated = await gowa.updateMessage(chatId, existingBotMessageId, errMsg);
        if (updated) {
          errSentId = existingBotMessageId;
        }
      }
      if (!errSentId) {
        const sent = await gowa.sendMessage({
          phone: chatId,
          message: errMsg,
          reply_message_id: isGroup ? targetUserWaId : undefined,
        });
        errSentId = sent.messageId;
      }
      if (errSentId) {
        saveMessage(db, {
          chat_id: chatId,
          wa_message_id: errSentId,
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
    await typing.stop();
  }
}

async function handleEditedMessageEvent(
  deps: WebhookDependencies,
  event: GowaWebhookEvent,
  payload: GowaMessagePayload
): Promise<void> {
  const { db, config } = deps;
  if (payload.is_from_me === true) return;

  const originalUserWaId = (payload.original_message_id || payload.id || '').trim();
  const updatedBody = (payload.body ?? '').trim();

  if (!originalUserWaId || !updatedBody || !payload.chat_id) return;

  const syntheticPayload: GowaMessagePayload = {
    ...payload,
    id: originalUserWaId,
    body: updatedBody,
  };

  const existingBotWaId = getBotReplyForUserMessage(
    db,
    payload.chat_id,
    originalUserWaId
  );

  const decision = shouldProcessMessage(syntheticPayload, {
    deviceJid: event.device_jid,
    botPhone: config.botPhone,
    botPrefix: config.botPrefix,
    allowedChats: config.allowedChats,
    isBotReplyTarget: (repliedToId) => isBotMessageId(db, repliedToId),
  });

  // If this message was never processed before AND still doesn't trigger the bot, ignore
  if (!decision.shouldProcess && !existingBotWaId) {
    return;
  }

  // Roll back previous side effects & stale history before re-running
  const prevActions = getActionsByUserMessageId(db, payload.chat_id, originalUserWaId);
  if (prevActions.length > 0) {
    const rolled = rollbackEntities(db, payload.chat_id, prevActions);
    deleteActionsByUserMessageId(db, payload.chat_id, originalUserWaId);
    console.log(
      `[interactive] Rolled back ${rolled.total} entity(ies) before re-running edited msg=${originalUserWaId}`
    );
  }
  if (existingBotWaId) {
    deleteActionsByBotMessageId(db, payload.chat_id, existingBotWaId);
  }
  deleteMessagesByWaIds(db, payload.chat_id, [originalUserWaId, existingBotWaId]);

  if (!decision.shouldProcess) {
    return;
  }

  await processIncomingMessage(
    deps,
    syntheticPayload,
    decision.isGroup,
    decision.cleanedText,
    undefined,
    {
      targetUserWaId: originalUserWaId,
      existingBotWaId,
      isEdited: true,
    }
  );
}

export function registerWebhookRoutes(
  app: Hono,
  deps: WebhookDependencies
): { waitForIdle: (timeoutMs?: number) => Promise<void> } {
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

    if (!event.payload) {
      console.log(
        `[webhook] Ignored event=${String(event.event ?? 'unknown')} hasPayload=false`
      );
      return c.json({ ok: true, ignored: true });
    }

    const payload = event.payload;

    // Route interactive lifecycle events (reaction, edit, revoke)
    if (event.event === 'message.reaction') {
      const dedupKey = `react:${payload.id ?? ''}:${payload.reacted_message_id ?? ''}:${payload.reaction ?? ''}:${String(event.timestamp ?? '')}`;
      if (isWebhookProcessed(db, dedupKey)) {
        return c.json({ ok: true, duplicate: true });
      }
      markWebhookProcessed(db, dedupKey);
      if (payload.chat_id && payload.is_from_me !== true && payload.reaction) {
        enqueueChatTask(payload.chat_id, () => handleReactionEvent(deps, payload));
      }
      return c.json({ ok: true });
    }

    if (event.event === 'message.revoked') {
      const targetId = payload.revoked_message_id || payload.id || '';
      const dedupKey = `revoke:${targetId}`;
      if (targetId && isWebhookProcessed(db, dedupKey)) {
        return c.json({ ok: true, duplicate: true });
      }
      if (targetId) markWebhookProcessed(db, dedupKey);
      const chatId = payload.revoked_chat || payload.chat_id;
      if (chatId) {
        enqueueChatTask(chatId, () => handleRevokedEvent(deps, payload));
      }
      return c.json({ ok: true });
    }

    if (event.event === 'message.edited') {
      const origId = payload.original_message_id || payload.id || '';
      const newText = payload.body ?? '';
      const dedupKey = `edit:${origId}:${String(event.timestamp ?? '')}:${newText.slice(0, 64)}`;
      if (isWebhookProcessed(db, dedupKey)) {
        return c.json({ ok: true, duplicate: true });
      }
      markWebhookProcessed(db, dedupKey);
      if (payload.chat_id && payload.is_from_me !== true) {
        enqueueChatTask(payload.chat_id, () =>
          handleEditedMessageEvent(deps, event, payload)
        );
      }
      return c.json({ ok: true });
    }

    if (event.event !== 'message') {
      console.log(
        `[webhook] Ignored event=${String(event.event ?? 'unknown')} hasPayload=true keys=${Object.keys(event).join(',')}`
      );
      return c.json({ ok: true, ignored: true });
    }

    // Handle experimental GOWA /send/interactive button & list selections
    const selectedButtonId = extractInteractiveSelectionId(payload);
    if (selectedButtonId.startsWith(THREADS_BUTTON_PREFIX)) {
      const btnKey = `ibtn:${payload.id ?? ''}:${selectedButtonId}:${String(event.timestamp ?? '')}`;
      if (isWebhookProcessed(db, btnKey)) {
        return c.json({ ok: true, duplicate: true });
      }
      markWebhookProcessed(db, btnKey);
      if (payload.chat_id && payload.is_from_me !== true) {
        enqueueChatTask(payload.chat_id, async () => {
          await handleThreadsInteractiveSelection(
            deps,
            payload,
            selectedButtonId
          );
        });
      }
      return c.json({ ok: true });
    }

    // Handle native WhatsApp Poll vote interactions (delivered inside event="message")
    if (payload.poll?.type === 'vote' && payload.poll.poll_id) {
      const voteKey = `pollvote:${payload.id ?? ''}:${payload.poll.poll_id}:${(payload.poll.selected_option_hashes ?? payload.poll.selected_options ?? []).join(',')}:${String(event.timestamp ?? '')}`;
      if (isWebhookProcessed(db, voteKey)) {
        return c.json({ ok: true, duplicate: true });
      }
      markWebhookProcessed(db, voteKey);
      if (payload.chat_id && payload.is_from_me !== true) {
        enqueueChatTask(payload.chat_id, () => handlePollVoteEvent(deps, payload));
      }
      return c.json({ ok: true });
    }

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
      `[webhook] Incoming id=${payload.id ?? '-'} chat=${payload.chat_id ?? '-'} from=${payload.from ?? '-'} fromLid=${payload.from_lid ?? '-'} isFromMe=${Boolean(payload.is_from_me)} isGroup=${decision.isGroup} media=${decision.media?.kind ?? 'none'} process=${decision.shouldProcess} reason=${decision.reason} body="${previewText(payload.body ?? '')}"`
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
      if (
        rawLogText &&
        !rawLogText.startsWith('/') &&
        !stripBotPrefix(rawLogText, config.botPrefix).matched
      ) {
        logGroupMessage(
          db,
          payload.chat_id,
          resolveSenderName(payload, 'Anggota'),
          rawLogText
        );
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

  return {
    waitForIdle: async (timeoutMs = 8000): Promise<void> => {
      const pending = Array.from(chatQueues.values());
      if (pending.length === 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled(pending),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}
