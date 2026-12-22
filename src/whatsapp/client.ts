import type { SendMessageRequest, SendMessageResponse } from './types.js';

export interface GowaClientOptions {
  baseUrl: string;
  username: string;
  password: string;
  deviceId: string;
  fetchImpl?: typeof fetch;
}

export class GowaClient {
  private readonly baseUrl: string;
  private readonly authHeader: string;
  private readonly deviceId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GowaClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.authHeader = `Basic ${Buffer.from(`${options.username}:${options.password}`).toString('base64')}`;
    this.deviceId = options.deviceId;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: this.authHeader,
      'X-Device-Id': this.deviceId,
      'Content-Type': 'application/json',
    };
  }

  async sendMessage(req: SendMessageRequest): Promise<{ messageId?: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/send/message`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        phone: req.phone,
        message: req.message,
        ...(req.reply_message_id ? { reply_message_id: req.reply_message_id } : {}),
        ...(req.mentions && req.mentions.length > 0 ? { mentions: req.mentions } : {}),
      }),
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`GOWA sendMessage failed (${res.status}): ${errorText}`);
    }

    const data = (await res.json().catch(() => ({}))) as SendMessageResponse;
    return { messageId: data.results?.message_id };
  }

  async sendChatPresence(phone: string, action: 'start' | 'stop'): Promise<void> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/send/chat-presence`, {
        method: 'POST',
        headers: this.headers(),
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
}
