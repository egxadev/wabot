import type {
  DownloadedMedia,
  DownloadMediaResponse,
  GowaContact,
  GowaGroupParticipant,
  GowaMessagePayload,
  SendAudioRequest,
  SendFileRequest,
  SendImageRequest,
  SendInteractiveRequest,
  SendMessageRequest,
  SendMessageResponse,
  SendPollRequest,
} from './types.js';

interface GowaClientOptions {
  baseUrl: string;
  username: string;
  password: string;
  deviceId: string;
  fetchImpl?: typeof fetch;
}

const SEND_TIMEOUT_MS = 15_000;
const PRESENCE_TIMEOUT_MS = 5_000;
const DOWNLOAD_TIMEOUT_MS = 20_000;

export const DEFAULT_MAX_MEDIA_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_WHATSAPP_TEXT_LENGTH = 3800;

export function splitWhatsAppMessage(
  text: string,
  maxLen = MAX_WHATSAPP_TEXT_LENGTH
): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;

  while (remaining.length > maxLen) {
    const window = remaining.slice(0, maxLen);
    let splitAt = window.lastIndexOf('\n\n');
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = window.lastIndexOf('\n');
    }
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = window.lastIndexOf(' ');
    }
    if (splitAt <= 0) {
      splitAt = maxLen;
    }

    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

const EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
};

export function normalizeMimeType(raw: string | undefined): string {
  if (!raw) return '';
  return raw.split(';')[0].trim().toLowerCase();
}

export function inferMimeTypeFromPath(pathOrName: string | undefined): string {
  if (!pathOrName) return '';
  const clean = pathOrName.split('?')[0].toLowerCase();
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx < 0) return '';
  return EXT_TO_MIME[clean.slice(dotIdx)] ?? '';
}

export function extractMentionJidsFromText(text: string): string[] {
  const seen = new Set<string>();
  const regex = /@(\d{8,15})\b/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    seen.add(`${match[1]}@s.whatsapp.net`);
  }
  return Array.from(seen);
}

export function extractInteractiveSelectionId(
  payload: Pick<GowaMessagePayload, 'selected_id' | 'selection' | 'body'>
): string {
  const direct =
    payload.selected_id?.trim() || payload.selection?.selected_id?.trim();
  if (direct) return direct;
  const match = /^Selected option\s+(\S+)$/i.exec((payload.body ?? '').trim());
  return match ? match[1].trim() : '';
}

export async function startTypingSession(
  gowa: Pick<GowaClient, 'sendPresence' | 'sendChatPresence'>,
  targetJid: string
): Promise<{ refresh: () => Promise<void>; stop: () => Promise<void> }> {
  await gowa.sendPresence('available');
  await gowa.sendChatPresence(targetJid, 'start');
  const timer = setInterval(() => {
    void gowa.sendChatPresence(targetJid, 'start');
  }, 5000);
  timer.unref?.();

  let stopped = false;
  return {
    refresh: async () => {
      if (!stopped) await gowa.sendChatPresence(targetJid, 'start');
    },
    stop: async () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      await gowa.sendChatPresence(targetJid, 'stop');
    },
  };
}

export class GowaClient {
  private readonly baseUrl: string;
  private readonly baseOrigin: string;
  private readonly authHeader: string;
  private readonly deviceId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GowaClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.baseOrigin = new URL(this.baseUrl).origin;
    this.authHeader = `Basic ${Buffer.from(`${options.username}:${options.password}`).toString('base64')}`;
    this.deviceId = options.deviceId;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private authHeaders(): Record<string, string> {
    return {
      Authorization: this.authHeader,
      'X-Device-Id': this.deviceId,
    };
  }

  private jsonHeaders(): Record<string, string> {
    return {
      ...this.authHeaders(),
      'Content-Type': 'application/json',
    };
  }

  private resolveMediaUrl(pathOrUrl: string): string {
    const trimmed = pathOrUrl.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }
    return `${this.baseUrl}/${trimmed.replace(/^\/+/, '')}`;
  }

  private headersForUrl(targetUrl: string): Record<string, string> {
    try {
      const origin = new URL(targetUrl).origin;
      if (origin === this.baseOrigin) {
        return this.authHeaders();
      }
    } catch {
      // ignore invalid URL; caller will handle fetch failure
    }
    return {};
  }

  async sendMessage(req: SendMessageRequest): Promise<{ messageId?: string }> {
    const chunks = splitWhatsAppMessage(req.message);
    let lastMessageId: string | undefined;

    for (let i = 0; i < chunks.length; i++) {
      const isFirst = i === 0;
      const chunkText = chunks[i];
      const autoMentions = req.phone.endsWith('@g.us')
        ? extractMentionJidsFromText(chunkText)
        : [];
      const mergedMentions = Array.from(
        new Set([...(isFirst && req.mentions ? req.mentions : []), ...autoMentions])
      );

      const res = await this.fetchImpl(`${this.baseUrl}/send/message`, {
        method: 'POST',
        headers: this.jsonHeaders(),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        body: JSON.stringify({
          phone: req.phone,
          message: chunkText,
          ...(isFirst && req.reply_message_id
            ? { reply_message_id: req.reply_message_id }
            : {}),
          ...(mergedMentions.length > 0 ? { mentions: mergedMentions } : {}),
        }),
      });

      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        throw new Error(`GOWA sendMessage failed (${res.status}): ${errorText}`);
      }

      const data = (await res.json().catch(() => ({}))) as SendMessageResponse;
      if (data.results?.message_id) {
        lastMessageId = data.results.message_id;
      }
    }

    return { messageId: lastMessageId };
  }

  async sendFile(req: SendFileRequest): Promise<{ messageId?: string }> {
    const formData = new FormData();
    formData.append('phone', req.phone);
    if (req.caption) {
      formData.append('caption', req.caption);
    }
    const blob = new Blob([new Uint8Array(req.content)], { type: req.mimeType });
    formData.append('file', blob, req.filename);

    const res = await this.fetchImpl(`${this.baseUrl}/send/file`, {
      method: 'POST',
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      body: formData,
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GOWA sendFile failed (${res.status}): ${errorText}`);
    }

    const data = (await res.json().catch(() => ({}))) as SendMessageResponse;
    return { messageId: data.results?.message_id };
  }

  async sendImage(req: SendImageRequest): Promise<{ messageId?: string }> {
    const formData = new FormData();
    formData.append('phone', req.phone);
    if (req.caption) {
      formData.append('caption', req.caption);
    }
    formData.append('compress', String(req.compress ?? false));
    const blob = new Blob([new Uint8Array(req.content)], { type: req.mimeType });
    formData.append('image', blob, req.filename);

    const res = await this.fetchImpl(`${this.baseUrl}/send/image`, {
      method: 'POST',
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      body: formData,
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GOWA sendImage failed (${res.status}): ${errorText}`);
    }

    const data = (await res.json().catch(() => ({}))) as SendMessageResponse;
    return { messageId: data.results?.message_id };
  }

  async sendAudio(req: SendAudioRequest): Promise<{ messageId?: string; pttUsed: boolean }> {
    const attemptSend = async (ptt: boolean): Promise<Response> => {
      const formData = new FormData();
      formData.append('phone', req.phone);
      formData.append('ptt', String(ptt));
      if (req.reply_message_id) {
        formData.append('reply_message_id', req.reply_message_id);
      }
      const blob = new Blob([new Uint8Array(req.content)], { type: req.mimeType });
      formData.append('audio', blob, req.filename);

      return this.fetchImpl(`${this.baseUrl}/send/audio`, {
        method: 'POST',
        headers: this.authHeaders(),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        body: formData,
      });
    };

    const wantPtt = req.ptt ?? true;
    let res = await attemptSend(wantPtt);
    let pttUsed = wantPtt;

    // Graceful fallback if GOWA host lacks ffmpeg for PTT Opus transcoding
    if (!res.ok && wantPtt) {
      const errText = await res.text().catch(() => '');
      console.warn(
        `[gowa] sendAudio ptt=true failed (${res.status}: ${errText}), retrying with ptt=false`
      );
      res = await attemptSend(false);
      pttUsed = false;
    }

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GOWA sendAudio failed (${res.status}): ${errorText}`);
    }

    const data = (await res.json().catch(() => ({}))) as SendMessageResponse;
    return { messageId: data.results?.message_id, pttUsed };
  }

  async getMyContacts(): Promise<GowaContact[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/user/my/contacts`, {
      method: 'GET',
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GOWA getMyContacts failed (${res.status}): ${errorText}`);
    }

    const json = (await res.json().catch(() => ({}))) as {
      results?: { data?: GowaContact[] };
    };
    return Array.isArray(json.results?.data) ? json.results.data : [];
  }

  async sendPoll(req: SendPollRequest): Promise<{ messageId?: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/send/poll`, {
      method: 'POST',
      headers: this.jsonHeaders(),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      body: JSON.stringify({
        phone: req.phone,
        question: req.question,
        options: req.options,
        max_answer: req.max_answer ?? 1,
      }),
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GOWA sendPoll failed (${res.status}): ${errorText}`);
    }

    const data = (await res.json().catch(() => ({}))) as SendMessageResponse;
    return { messageId: data.results?.message_id };
  }

  async sendInteractive(
    req: SendInteractiveRequest
  ): Promise<{ messageId?: string }> {
    const normalizedPhone = req.phone
      .trim()
      .replace(/@s\.whatsapp\.net$/i, '');
    const payload: Record<string, unknown> = {
      phone: normalizedPhone,
      body: req.body.trim(),
      buttons: req.buttons,
    };
    if (req.title?.trim()) {
      payload.title = req.title.trim();
    }
    if (req.footer?.trim()) {
      payload.footer = req.footer.trim().slice(0, 200);
    }

    const res = await this.fetchImpl(`${this.baseUrl}/send/interactive`, {
      method: 'POST',
      headers: this.jsonHeaders(),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GOWA sendInteractive failed (${res.status}): ${errorText}`);
    }

    const data = (await res.json().catch(() => ({}))) as SendMessageResponse;
    return { messageId: data.results?.message_id };
  }

  async getGroupParticipants(groupId: string): Promise<GowaGroupParticipant[]> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/group/participants?group_id=${encodeURIComponent(groupId)}`,
      {
        method: 'GET',
        headers: this.authHeaders(),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      }
    );

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GOWA getGroupParticipants failed (${res.status}): ${errorText}`);
    }

    const json = (await res.json().catch(() => ({}))) as {
      results?: { data?: GowaGroupParticipant[] };
    };
    return Array.isArray(json.results?.data) ? json.results.data : [];
  }

  async sendPresence(type: 'available' | 'unavailable'): Promise<void> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/send/presence`, {
        method: 'POST',
        headers: this.jsonHeaders(),
        signal: AbortSignal.timeout(PRESENCE_TIMEOUT_MS),
        body: JSON.stringify({ type }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(`[gowa] presence (${type}) failed (${res.status}): ${text}`);
      }
    } catch (err) {
      console.warn(`[gowa] presence (${type}) error:`, err);
    }
  }

  async sendChatPresence(phone: string, action: 'start' | 'stop'): Promise<void> {
    if (!phone) return;
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/send/chat-presence`, {
        method: 'POST',
        headers: this.jsonHeaders(),
        signal: AbortSignal.timeout(PRESENCE_TIMEOUT_MS),
        body: JSON.stringify({ phone, action }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(
          `[gowa] chat-presence (${action}) to ${phone} failed (${res.status}): ${text}`
        );
      }
    } catch (err) {
      console.warn(`[gowa] chat-presence (${action}) to ${phone} error:`, err);
    }
  }

  async updateMessage(
    phone: string,
    messageId: string,
    message: string
  ): Promise<boolean> {
    if (!messageId) return false;
    try {
      const res = await this.fetchImpl(
        `${this.baseUrl}/message/${encodeURIComponent(messageId)}/update`,
        {
          method: 'POST',
          headers: this.jsonHeaders(),
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
          body: JSON.stringify({ phone, message }),
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(`[gowa] updateMessage (${messageId}) failed (${res.status}): ${text}`);
        return false;
      }
      return true;
    } catch (err) {
      console.warn(`[gowa] updateMessage (${messageId}) error:`, err);
      return false;
    }
  }

  async revokeMessage(phone: string, messageId: string): Promise<boolean> {
    if (!messageId) return false;
    try {
      const res = await this.fetchImpl(
        `${this.baseUrl}/message/${encodeURIComponent(messageId)}/revoke`,
        {
          method: 'POST',
          headers: this.jsonHeaders(),
          signal: AbortSignal.timeout(PRESENCE_TIMEOUT_MS),
          body: JSON.stringify({ phone }),
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(`[gowa] revokeMessage (${messageId}) failed (${res.status}): ${text}`);
        return false;
      }
      return true;
    } catch (err) {
      console.warn(`[gowa] revokeMessage (${messageId}) error:`, err);
      return false;
    }
  }

  async markMessageAsRead(phone: string, messageId: string): Promise<void> {
    if (!messageId) return;
    try {
      const res = await this.fetchImpl(
        `${this.baseUrl}/message/${encodeURIComponent(messageId)}/read`,
        {
          method: 'POST',
          headers: this.jsonHeaders(),
          signal: AbortSignal.timeout(PRESENCE_TIMEOUT_MS),
          body: JSON.stringify({ phone }),
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(`[gowa] markMessageAsRead (${messageId}) failed (${res.status}): ${text}`);
      }
    } catch (err) {
      console.warn(`[gowa] markMessageAsRead (${messageId}) error:`, err);
    }
  }

  private async fetchBinaryMedia(
    url: string,
    maxBytes: number,
    expectedMimeType?: string,
    fileName?: string
  ): Promise<DownloadedMedia> {
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.headersForUrl(url),
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Media fetch failed (${res.status}): ${text}`);
    }

    const contentLengthHeader = res.headers.get('content-length');
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > maxBytes) {
        throw new Error(`Ukuran media melebihi batas ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`);
      }
    }

    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength > maxBytes) {
      throw new Error(`Ukuran media melebihi batas ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`);
    }

    const headerMime = normalizeMimeType(res.headers.get('content-type') ?? undefined);
    const resolvedMime =
      normalizeMimeType(expectedMimeType) ||
      (headerMime && headerMime !== 'application/octet-stream' ? headerMime : '') ||
      inferMimeTypeFromPath(fileName) ||
      inferMimeTypeFromPath(url) ||
      'application/octet-stream';

    return {
      buffer: Buffer.from(arrayBuf),
      mimeType: resolvedMime,
    };
  }

  async downloadMedia(params: {
    messageId: string;
    chatId: string;
    fallbackPath?: string;
    expectedMimeType?: string;
    fileName?: string;
    maxBytes?: number;
  }): Promise<DownloadedMedia> {
    const maxBytes = params.maxBytes ?? DEFAULT_MAX_MEDIA_BYTES;
    const downloadEndpoint = `${this.baseUrl}/message/${encodeURIComponent(params.messageId)}/download?phone=${encodeURIComponent(params.chatId)}`;

    let primaryError: unknown;
    try {
      const res = await this.fetchImpl(downloadEndpoint, {
        method: 'GET',
        headers: this.authHeaders(),
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`GOWA downloadMedia failed (${res.status}): ${text}`);
      }

      const contentType = normalizeMimeType(res.headers.get('content-type') ?? undefined);
      if (contentType !== 'application/json') {
        const arrayBuf = await res.arrayBuffer();
        if (arrayBuf.byteLength > maxBytes) {
          throw new Error(`Ukuran media melebihi batas ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`);
        }
        const resolvedMime =
          normalizeMimeType(params.expectedMimeType) ||
          (contentType && contentType !== 'application/octet-stream' ? contentType : '') ||
          inferMimeTypeFromPath(params.fileName) ||
          'application/octet-stream';
        return {
          buffer: Buffer.from(arrayBuf),
          mimeType: resolvedMime,
        };
      }

      const json = (await res.json()) as DownloadMediaResponse;
      const results = json.results;
      if (results?.file_size && results.file_size > maxBytes) {
        throw new Error(`Ukuran media melebihi batas ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`);
      }

      const candidatePath =
        results?.file_path && !/^https?:\/\//i.test(results.file_path)
          ? this.resolveMediaUrl(results.file_path)
          : results?.file_url || (results?.file_path ? this.resolveMediaUrl(results.file_path) : '');

      if (!candidatePath) {
        throw new Error('GOWA downloadMedia returned no file_path or file_url');
      }

      return await this.fetchBinaryMedia(
        candidatePath,
        maxBytes,
        params.expectedMimeType,
        params.fileName ?? results?.file_path?.split('/').pop()
      );
    } catch (err) {
      primaryError = err;
    }

    if (params.fallbackPath) {
      const fallbackUrl = this.resolveMediaUrl(params.fallbackPath);
      return this.fetchBinaryMedia(
        fallbackUrl,
        maxBytes,
        params.expectedMimeType,
        params.fileName ?? params.fallbackPath.split('/').pop()
      );
    }

    throw primaryError instanceof Error
      ? primaryError
      : new Error('Gagal mengunduh media dari GOWA.');
  }
}
