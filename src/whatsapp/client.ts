import type {
  DownloadedMedia,
  DownloadMediaResponse,
  SendFileRequest,
  SendImageRequest,
  SendMessageRequest,
  SendMessageResponse,
} from './types.js';

export interface GowaClientOptions {
  baseUrl: string;
  username: string;
  password: string;
  deviceId: string;
  fetchImpl?: typeof fetch;
  sendTimeoutMs?: number;
  presenceTimeoutMs?: number;
  downloadTimeoutMs?: number;
}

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

export class GowaClient {
  private readonly baseUrl: string;
  private readonly baseOrigin: string;
  private readonly authHeader: string;
  private readonly deviceId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sendTimeoutMs: number;
  private readonly presenceTimeoutMs: number;
  private readonly downloadTimeoutMs: number;

  constructor(options: GowaClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.baseOrigin = new URL(this.baseUrl).origin;
    this.authHeader = `Basic ${Buffer.from(`${options.username}:${options.password}`).toString('base64')}`;
    this.deviceId = options.deviceId;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sendTimeoutMs = options.sendTimeoutMs ?? 15_000;
    this.presenceTimeoutMs = options.presenceTimeoutMs ?? 5_000;
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? 20_000;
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
      const res = await this.fetchImpl(`${this.baseUrl}/send/message`, {
        method: 'POST',
        headers: this.jsonHeaders(),
        signal: AbortSignal.timeout(this.sendTimeoutMs),
        body: JSON.stringify({
          phone: req.phone,
          message: chunks[i],
          ...(isFirst && req.reply_message_id
            ? { reply_message_id: req.reply_message_id }
            : {}),
          ...(isFirst && req.mentions && req.mentions.length > 0
            ? { mentions: req.mentions }
            : {}),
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
    const blobPart =
      typeof req.content === 'string'
        ? req.content
        : new Uint8Array(req.content);
    const blob = new Blob([blobPart], { type: req.mimeType });
    formData.append('file', blob, req.filename);

    const res = await this.fetchImpl(`${this.baseUrl}/send/file`, {
      method: 'POST',
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(this.sendTimeoutMs),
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
      signal: AbortSignal.timeout(this.sendTimeoutMs),
      body: formData,
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GOWA sendImage failed (${res.status}): ${errorText}`);
    }

    const data = (await res.json().catch(() => ({}))) as SendMessageResponse;
    return { messageId: data.results?.message_id };
  }

  async sendChatPresence(phone: string, action: 'start' | 'stop'): Promise<void> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/send/chat-presence`, {
        method: 'POST',
        headers: this.jsonHeaders(),
        signal: AbortSignal.timeout(this.presenceTimeoutMs),
        body: JSON.stringify({ phone, action }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(`[gowa] chat-presence (${action}) failed (${res.status}): ${text}`);
      }
    } catch (err) {
      console.warn(`[gowa] chat-presence (${action}) error:`, err);
    }
  }

  async sendReaction(phone: string, messageId: string, emoji: string): Promise<void> {
    if (!messageId) return;
    try {
      const res = await this.fetchImpl(
        `${this.baseUrl}/message/${encodeURIComponent(messageId)}/reaction`,
        {
          method: 'POST',
          headers: this.jsonHeaders(),
          signal: AbortSignal.timeout(this.presenceTimeoutMs),
          body: JSON.stringify({ phone, emoji }),
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(`[gowa] reaction (${emoji}) failed (${res.status}): ${text}`);
      }
    } catch (err) {
      console.warn(`[gowa] reaction (${emoji}) error:`, err);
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
      signal: AbortSignal.timeout(this.downloadTimeoutMs),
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
      fileName,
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
        signal: AbortSignal.timeout(this.downloadTimeoutMs),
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
          fileName: params.fileName,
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
