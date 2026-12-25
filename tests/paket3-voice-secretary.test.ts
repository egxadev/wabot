import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../src/config.js';
import { initDatabase, type AppDatabase } from '../src/db/index.js';
import {
  getDueScheduledMessages,
  listScheduledMessages,
} from '../src/db/scheduled-messages.js';
import {
  OUTBOUND_APPROVE_OPTION,
  sendOutboundMessageApprovalPoll,
} from '../src/handlers/polls.js';
import { registerWebhookRoutes } from '../src/handlers/webhook.js';
import { AssistantService } from '../src/services/ai.js';
import { executeAssistantTool } from '../src/services/ai-tools.js';
import {
  normalizeRecipientJid,
  searchContacts,
} from '../src/services/secretary.js';
import {
  sendVoiceNoteReply,
  wrapPcm16InWav,
} from '../src/services/tts.js';
import { GowaClient } from '../src/whatsapp/client.js';
import { computeWebhookSignature } from '../src/whatsapp/signature.js';

function makeConfig(): AppConfig {
  return {
    port: 3000,
    timezone: 'Asia/Jakarta',
    dbPath: ':memory:',
    wapiBaseUrl: 'https://wapi.example.com',
    wapiUsername: 'u',
    wapiPassword: 'p',
    wapiDeviceId: 'dev-1',
    wapiWebhookSecret: 'secret-voice',
    botPhone: '628111000222',
    botPrefix: '!ai',
    defaultChatId: '',
    allowedChats: [],
    geminiApiKey: 'test-key',
    geminiModel: 'gemini-2.5-flash',
    geminiTtsModel: 'gemini-2.5-flash-preview-tts',
    geminiTtsVoice: 'Kore',
    billReminderHour: 9,
  };
}

describe('Paket 3: Gemini TTS Voice Note PTT & Personal Secretary', () => {
  let db: AppDatabase;
  const ownerChat = '62895606093680@s.whatsapp.net';
  const targetBudi = '6281299998888@s.whatsapp.net';

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('wraps raw PCM16 in valid RIFF/WAV header and preserves existing WAV headers', () => {
    const rawPcm = Buffer.alloc(480, 0x11);
    const wav = wrapPcm16InWav(rawPcm, 24000, 1);
    expect(wav.byteLength).toBe(44 + 480);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.readUInt32LE(40)).toBe(480);

    // Passing already-wrapped WAV is idempotent
    expect(wrapPcm16InWav(wav, 24000, 1).byteLength).toBe(wav.byteLength);
  });

  it('synthesizes Gemini TTS audio, sends PTT=true, and gracefully falls back to PTT=false when ffmpeg is absent', async () => {
    const fakePcmBase64 = Buffer.alloc(320, 0x22).toString('base64');
    const fakeAi = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/L16;codec=pcm;rate=24000',
                      data: fakePcmBase64,
                    },
                  },
                ],
              },
            },
          ],
        }),
      },
    } as unknown as GoogleGenAI;

    const pttAttempts: string[] = [];
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const fd = init?.body as FormData;
      const pttVal = String(fd.get('ptt'));
      pttAttempts.push(pttVal);
      if (pttVal === 'true') {
        return new Response('ffmpeg executable not found', { status: 500 });
      }
      return new Response(
        JSON.stringify({ results: { message_id: 'VN-FALLBACK-1' } }),
        { status: 200 }
      );
    });

    const gowa = new GowaClient({
      baseUrl: 'https://wapi.example.com',
      username: 'u',
      password: 'p',
      deviceId: 'dev-1',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const res = await sendVoiceNoteReply(fakeAi, gowa, {
      chatId: ownerChat,
      spokenText: 'Halo! Ini ringkasan suara hari ini.',
      ttsModel: 'gemini-2.5-flash-preview-tts',
      voiceName: 'Kore',
    });

    expect(pttAttempts).toEqual(['true', 'false']);
    expect(res.pttUsed).toBe(false);
    expect(res.messageId).toBe('VN-FALLBACK-1');
  });

  it('searches contacts, blocks cross-chat secretary tools in groups, and schedules/sends only after 1-tap Poll approval', async () => {
    expect(normalizeRecipientJid('0812-9999-8888')).toBe('6281299998888@s.whatsapp.net');
    expect(normalizeRecipientJid('6281299998888')).toBe('6281299998888@s.whatsapp.net');
    expect(normalizeRecipientJid('abc')).toBeNull();

    let seq = 0;
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/user/my/contacts')) {
        return new Response(
          JSON.stringify({
            results: {
              data: [
                { jid: targetBudi, name: 'Pak Budi Vendor' },
                { jid: '6281377776666@s.whatsapp.net', name: 'Siti Finance' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });
      seq += 1;
      return new Response(
        JSON.stringify({ results: { message_id: `W-${seq}` } }),
        { status: 200 }
      );
    });

    const config = makeConfig();
    const gowa = new GowaClient({
      baseUrl: config.wapiBaseUrl,
      username: config.wapiUsername,
      password: config.wapiPassword,
      deviceId: config.wapiDeviceId,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const fakeAi = {
      models: { generateContent: vi.fn() },
    } as unknown as GoogleGenAI;

    // 1. Contact search matches by name
    const found = await searchContacts(gowa, 'budi');
    expect(found).toHaveLength(1);
    expect(found[0].jid).toBe(targetBudi);

    // 2. Group chat is blocked from invoking search_contacts or request_outbound_message_poll
    const groupBlocked = await executeAssistantTool(
      { db, ai: fakeAi, gowa, model: config.geminiModel, timeZone: config.timezone },
      {
        chatId: '120363111@g.us',
        isGroup: true,
        senderJid: ownerChat,
        senderName: 'Guest',
        userText: 'cari kontak',
      },
      'search_contacts',
      { query: 'budi' }
    );
    expect(groupBlocked.success).toBe(false);

    // 3. Approval Poll for future scheduled message + 1-tap approval + reaction 🗑️ undo
    const assistant = new AssistantService(
      db,
      fakeAi,
      gowa,
      config.geminiModel,
      config.timezone
    );
    const app = new Hono();
    registerWebhookRoutes(app, { db, gowa, ai: fakeAi, assistant, config });

    const futureMs = Date.now() + 24 * 60 * 60 * 1000;
    const futureUtc = new Date(futureMs).toISOString();
    const afterFutureUtc = new Date(futureMs + 5 * 60 * 1000).toISOString();
    const pollId = await sendOutboundMessageApprovalPoll(db, gowa, {
      requesterChatId: ownerChat,
      targetJid: targetBudi,
      targetLabel: 'Pak Budi Vendor',
      message: 'Pak, invoice sudah saya kirim ya.',
      sendAtUtc: futureUtc,
      timeZone: config.timezone,
    });
    expect(pollId).toBe('W-1');
    expect(listScheduledMessages(db, ownerChat, 'pending')).toHaveLength(0);

    // Vote approve on Poll W-1
    const postWebhook = async (obj: Record<string, unknown>) => {
      const raw = JSON.stringify(obj);
      return app.request('/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': computeWebhookSignature(raw, config.wapiWebhookSecret),
        },
        body: raw,
      });
    };

    await postWebhook({
      event: 'message',
      timestamp: 9001,
      payload: {
        id: 'VOTE-OUT-1',
        chat_id: ownerChat,
        from: ownerChat,
        is_from_me: false,
        poll: {
          type: 'vote',
          poll_id: pollId,
          selected_options: [OUTBOUND_APPROVE_OPTION],
        },
      },
    });

    await vi.waitFor(() => {
      expect(listScheduledMessages(db, ownerChat, 'pending')).toHaveLength(1);
    });
    expect(getDueScheduledMessages(db, afterFutureUtc)).toHaveLength(1);

    // React ❌ on confirmation message W-2 -> cancels scheduled outbound message!
    await postWebhook({
      event: 'message.reaction',
      timestamp: 9002,
      payload: {
        id: 'REACT-OUT-UNDO',
        chat_id: ownerChat,
        from: ownerChat,
        is_from_me: false,
        reaction: '❌',
        reacted_message_id: 'W-2',
      },
    });

    await vi.waitFor(() => {
      expect(listScheduledMessages(db, ownerChat, 'pending')).toHaveLength(0);
    });
  });
});
