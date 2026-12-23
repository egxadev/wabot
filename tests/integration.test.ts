import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import { loadConfig, type AppConfig } from '../src/config.js';
import { initDatabase, type AppDatabase } from '../src/db/index.js';
import { getRecentGroupLogs } from '../src/db/group-logs.js';
import { listTransactions } from '../src/db/transactions.js';
import { registerWebhookRoutes } from '../src/handlers/webhook.js';
import { AssistantService } from '../src/services/ai.js';
import { GowaClient, splitWhatsAppMessage } from '../src/whatsapp/client.js';
import { computeWebhookSignature } from '../src/whatsapp/signature.js';

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 3000,
    timezone: 'Asia/Jakarta',
    dbPath: ':memory:',
    wapiBaseUrl: 'https://wapi.example.com',
    wapiUsername: 'u',
    wapiPassword: 'p',
    wapiDeviceId: 'dev-1',
    wapiWebhookSecret: 'top-secret',
    botPhone: '628111000222',
    botPrefix: '!ai',
    defaultChatId: '',
    allowedChats: [],
    geminiApiKey: 'test-key',
    geminiModel: 'gemini-2.5-flash',
    geminiTtsModel: 'gemini-2.5-flash-preview-tts',
    geminiTtsVoice: 'Kore',
    billReminderHour: 9,
    ...overrides,
  };
}

describe('config timezone validation & WhatsApp message splitting', () => {
  it('validates IANA TIMEZONE in loadConfig', () => {
    const baseEnv = {
      WAPI_BASE_URL: 'https://wapi.example.com',
      WAPI_USERNAME: 'u',
      WAPI_PASSWORD: 'p',
      WAPI_DEVICE_ID: 'dev-1',
      GEMINI_API_KEY: 'key',
    };

    expect(loadConfig({ ...baseEnv, TIMEZONE: 'Asia/Jakarta' }).timezone).toBe('Asia/Jakarta');
    expect(() => loadConfig({ ...baseEnv, TIMEZONE: 'Asia/JKT' })).toThrow(/TIMEZONE/);
  });

  it('splits long messages cleanly and only quotes reply_message_id on first chunk', async () => {
    const longText = Array.from({ length: 120 }, (_, i) => `Baris transaksi ke-${i + 1}: Rp 50.000`).join('\n');
    const chunks = splitWhatsAppMessage(longText, 500);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((c) => c.length <= 500)).toBe(true);
    expect(chunks.join('\n')).toContain('Baris transaksi ke-120');

    const sentPayloads: Array<Record<string, unknown>> = [];
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      sentPayloads.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({ results: { message_id: `SENT-${sentPayloads.length}` } }),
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

    const veryLong = `${'A'.repeat(2500)}\n\n${'B'.repeat(2500)}`;
    const res = await gowa.sendMessage({
      phone: '120363000@g.us',
      message: veryLong,
      reply_message_id: 'ORIG-1',
    });

    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[0].reply_message_id).toBe('ORIG-1');
    expect(sentPayloads[1].reply_message_id).toBeUndefined();
    expect(res.messageId).toBe('SENT-2');
  });
});

describe('HTTP /webhook and AssistantService integration', () => {
  let db: AppDatabase;

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('enforces payload size limit, HMAC verification, command execution, dedup, and passive group logging', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} });
      return new Response(JSON.stringify({ results: { message_id: 'BOT-REPLY-1' } }), {
        status: 200,
      });
    });

    const config = makeTestConfig();
    const gowa = new GowaClient({
      baseUrl: config.wapiBaseUrl,
      username: config.wapiUsername,
      password: config.wapiPassword,
      deviceId: config.wapiDeviceId,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const fakeAi = {
      models: {
        generateContent: vi.fn().mockResolvedValue({ functionCalls: [], text: 'Halo!' }),
      },
    } as unknown as GoogleGenAI;
    const assistant = new AssistantService(db, fakeAi, gowa, config.geminiModel, config.timezone);

    const app = new Hono();
    registerWebhookRoutes(app, { db, gowa, ai: fakeAi, assistant, config });

    // 1. Rejects oversized payload (> 1 MB)
    const hugeRes = await app.request('/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'x'.repeat(1024 * 1024 + 10),
    });
    expect(hugeRes.status).toBe(413);

    // 2. Rejects invalid HMAC signature
    const badSigRes = await app.request('/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': 'sha256=invalid',
      },
      body: JSON.stringify({ event: 'message' }),
    });
    expect(badSigRes.status).toBe(401);

    // 3. Valid /catat command in personal chat
    const chatId = '628999888777@s.whatsapp.net';
    const cmdBody = JSON.stringify({
      event: 'message',
      payload: {
        id: 'MSG-CMD-1',
        chat_id: chatId,
        from: chatId,
        from_name: 'Ega',
        is_from_me: false,
        body: '/catat keluar 35rb kopi susu',
      },
    });
    const cmdSig = computeWebhookSignature(cmdBody, config.wapiWebhookSecret);
    const okRes = await app.request('/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': cmdSig,
      },
      body: cmdBody,
    });
    expect(okRes.status).toBe(200);

    // Wait briefly for queued async processing
    await vi.waitFor(() => {
      expect(calls.some((c) => c.url.endsWith('/send/message'))).toBe(true);
      expect(calls.some((c) => c.url.endsWith('/reaction') && c.body.emoji === '✅')).toBe(true);
    });

    const txs = listTransactions(db, chatId);
    expect(txs).toHaveLength(1);
    expect(txs[0].amount).toBe(35_000);
    expect(txs[0].description).toBe('kopi susu');

    // 4. Duplicate webhook ID is ignored
    const dupRes = await app.request('/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': cmdSig,
      },
      body: cmdBody,
    });
    expect(await dupRes.json()).toEqual({ ok: true, duplicate: true });
    expect(listTransactions(db, chatId)).toHaveLength(1);

    // 5. Passive group logging archives chatter but skips /command and !ai prefix
    const groupId = '120363999888@g.us';
    const postGroup = async (id: string, body: string) => {
      const raw = JSON.stringify({
        event: 'message',
        payload: {
          id,
          chat_id: groupId,
          from: chatId,
          from_name: 'Ega',
          is_from_me: false,
          body,
        },
      });
      await app.request('/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': computeWebhookSignature(raw, config.wapiWebhookSecret),
        },
        body: raw,
      });
    };

    await postGroup('G-1', 'Besok rapat jam 10 pagi ya');
    await postGroup('G-2', '/status');
    await postGroup('G-3', '!ai halo bot');

    // Wait for G-2 & G-3 queued background handlers to finish before afterEach closes db
    await vi.waitFor(() => {
      const doneReactions = calls.filter(
        (c) =>
          c.url.includes('/message/G-3/reaction') &&
          c.body.emoji === '✅'
      );
      expect(doneReactions).toHaveLength(1);
    });

    const logs = getRecentGroupLogs(db, groupId);
    expect(logs.map((l) => l.content)).toEqual(['Besok rapat jam 10 pagi ya']);
  });

  it('executes AssistantService multi-turn Gemini tool loop end-to-end', async () => {
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        functionCalls: [
          {
            name: 'record_transaction',
            args: {
              type: 'expense',
              amount: 45_000,
              category: 'Makanan',
              description: 'Bakso urat',
            },
          },
        ],
        candidates: [
          {
            content: {
              role: 'model',
              parts: [
                {
                  functionCall: {
                    name: 'record_transaction',
                    args: {
                      type: 'expense',
                      amount: 45_000,
                      category: 'Makanan',
                      description: 'Bakso urat',
                    },
                  },
                },
              ],
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: '✅ Pengeluaran *Bakso urat* sebesar *Rp 45.000* sudah dicatat.',
      });

    const fakeAi = { models: { generateContent } } as unknown as GoogleGenAI;
    const gowa = new GowaClient({
      baseUrl: 'https://wapi.example.com',
      username: 'u',
      password: 'p',
      deviceId: 'dev-1',
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    const assistant = new AssistantService(db, fakeAi, gowa, 'gemini-2.5-flash', 'Asia/Jakarta');

    const reply = await assistant.reply({
      chatId: '628111@s.whatsapp.net',
      isGroup: false,
      senderJid: '628111@s.whatsapp.net',
      senderName: 'Ega',
      userText: 'tadi beli bakso urat 45rb',
    });

    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(reply).toContain('Rp 45.000');
    const txs = listTransactions(db, '628111@s.whatsapp.net');
    expect(txs).toHaveLength(1);
    expect(txs[0].category).toBe('Makanan');
    expect(txs[0].amount).toBe(45_000);
  });
});
