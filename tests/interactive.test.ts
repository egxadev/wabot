import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../src/config.js';
import { addBill, getBillById } from '../src/db/bills.js';
import { initDatabase, type AppDatabase } from '../src/db/index.js';
import { recordMessageAction } from '../src/db/message-actions.js';
import { listReminders } from '../src/db/reminders.js';
import { listTransactions } from '../src/db/transactions.js';
import { registerWebhookRoutes } from '../src/handlers/webhook.js';
import { AssistantService } from '../src/services/ai.js';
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
    wapiWebhookSecret: 'secret-123',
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

describe('Paket Interaktif Inti: live progress, read receipt, reactions, edit, revoke', () => {
  let db: AppDatabase;
  const chatId = '628999111222@s.whatsapp.net';

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  function setupTestApp(aiResponseText = 'Jawaban final AI') {
    let msgCounter = 0;
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });
      if (url.endsWith('/send/message')) {
        msgCounter += 1;
        return new Response(
          JSON.stringify({ results: { message_id: `BOT-MSG-${msgCounter}` } }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ code: 'SUCCESS' }), { status: 200 });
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
      models: {
        generateContent: vi
          .fn()
          .mockResolvedValue({ functionCalls: [], text: aiResponseText }),
      },
    } as unknown as GoogleGenAI;
    const assistant = new AssistantService(
      db,
      fakeAi,
      gowa,
      config.geminiModel,
      config.timezone
    );

    const app = new Hono();
    const webhook = registerWebhookRoutes(app, {
      db,
      gowa,
      ai: fakeAi,
      assistant,
      config,
    });

    const postWebhook = async (eventObj: Record<string, unknown>) => {
      const raw = JSON.stringify(eventObj);
      return app.request('/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': computeWebhookSignature(raw, config.wapiWebhookSecret),
        },
        body: raw,
      });
    };

    return { app, calls, postWebhook, waitForIdle: webhook.waitForIdle };
  }

  it('sends read receipt, sets online presence, and routes typing presence to @lid for 1:1 and @g.us for group', async () => {
    const { calls, postWebhook, waitForIdle } = setupTestApp('Halo Ega, siap membantu!');

    const res = await postWebhook({
      event: 'message',
      payload: {
        id: 'U-PROGRESS-1',
        chat_id: chatId,
        from: chatId,
        from_lid: '251556368777322:14@lid',
        is_from_me: false,
        body: 'halo asisten',
      },
    });
    expect(res.status).toBe(200);
    await waitForIdle();

    // Read receipt & online presence called BEFORE chat-presence start
    const presenceIdx = calls.findIndex(
      (c) => c.url.endsWith('/send/presence') && c.body.type === 'available'
    );
    const startIdx = calls.findIndex(
      (c) =>
        c.url.endsWith('/send/chat-presence') &&
        c.body.phone === '251556368777322@lid' &&
        c.body.action === 'start'
    );
    const sendIdx = calls.findIndex((c) => c.url.endsWith('/send/message'));
    const stopIdx = calls.findIndex(
      (c) =>
        c.url.endsWith('/send/chat-presence') &&
        c.body.phone === '251556368777322@lid' &&
        c.body.action === 'stop'
    );

    expect(
      calls.some((c) => c.url.endsWith('/message/U-PROGRESS-1/read') && c.body.phone === chatId)
    ).toBe(true);
    expect(presenceIdx).toBeGreaterThanOrEqual(0);
    expect(startIdx).toBeGreaterThan(presenceIdx);
    expect(stopIdx).toBeGreaterThan(startIdx);
    expect(sendIdx).toBeGreaterThan(startIdx);
    // No ⏳ or ✅ reaction sent on normal replies
    expect(calls.some((c) => c.url.includes('/reaction'))).toBe(false);

    // Group chat must keep group JID (@g.us) even when sender has from_lid
    const groupJid = '120363432881947711@g.us';
    await postWebhook({
      event: 'message',
      payload: {
        id: 'G-TYPING-1',
        chat_id: groupJid,
        from: chatId,
        from_lid: '251556368777322@lid',
        is_from_me: false,
        body: '!ai halo grup',
      },
    });
    await waitForIdle();
    expect(
      calls.some(
        (c) =>
          c.url.endsWith('/send/chat-presence') &&
          c.body.phone === groupJid &&
          c.body.action === 'start'
      )
    ).toBe(true);
    expect(calls.some((c) => c.url.includes('/reaction'))).toBe(false);
  });

  it('undoes created transaction only when user reacts with ❌', async () => {
    const { calls, postWebhook, waitForIdle } = setupTestApp();

    await postWebhook({
      event: 'message',
      payload: {
        id: 'U-TX-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: '/catat keluar 50rb bensin pertamax',
      },
    });
    await waitForIdle();
    expect(listTransactions(db, chatId)).toHaveLength(1);

    // Other emojis (e.g. 🗑️) are ignored
    await postWebhook({
      event: 'message.reaction',
      timestamp: 1000,
      payload: {
        id: 'REACT-IGNORED',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        reaction: '🗑️',
        reacted_message_id: 'BOT-MSG-1',
      },
    });
    await waitForIdle();
    expect(listTransactions(db, chatId)).toHaveLength(1);

    // User reacts ❌ on BOT-MSG-1
    await postWebhook({
      event: 'message.reaction',
      timestamp: 1001,
      payload: {
        id: 'REACT-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        reaction: '❌',
        reacted_message_id: 'BOT-MSG-1',
      },
    });
    await waitForIdle();
    expect(listTransactions(db, chatId)).toHaveLength(0);

    const editCall = calls.find((c) => c.url.endsWith('/message/BOT-MSG-1/update'));
    expect(editCall).toBeDefined();
    expect(String(editCall?.body.message)).toContain('Dibatalkan via reaction');
  });

  it('marks bill paid + logs expense on ✅ reaction, and snoozes reminder +15m on ⏰ reaction', async () => {
    const { calls, postWebhook } = setupTestApp();

    // Seed a scheduled bill reminder linked to BOT-BILL-MSG
    const bill = addBill(db, {
      chat_id: chatId,
      name: 'WiFi IndiHome',
      amount: 350_000,
      due_date: '2026-12-25',
      recurrence: 'monthly',
    });
    recordMessageAction(db, {
      chat_id: chatId,
      bot_wa_id: 'BOT-BILL-MSG',
      entity_type: 'bill_reminder',
      entity_id: bill.id,
    });

    await postWebhook({
      event: 'message.reaction',
      timestamp: 2001,
      payload: {
        id: 'REACT-BILL-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        reaction: '✅',
        reacted_message_id: 'BOT-BILL-MSG',
      },
    });

    await vi.waitFor(() => {
      expect(getBillById(db, chatId, bill.id)?.due_date).toBe('2027-01-25');
    });
    expect(listTransactions(db, chatId)).toHaveLength(1);
    expect(listTransactions(db, chatId)[0].amount).toBe(350_000);
    expect(
      calls.some(
        (c) =>
          c.url.endsWith('/message/BOT-BILL-MSG/update') &&
          String(c.body.message).includes('Tagihan Lunas')
      )
    ).toBe(true);

    // Seed a fired dynamic reminder linked to BOT-REM-MSG
    recordMessageAction(db, {
      chat_id: chatId,
      bot_wa_id: 'BOT-REM-MSG',
      entity_type: 'fired_reminder',
      entity_id: 99,
      meta: 'Matikan kompor',
    });

    await postWebhook({
      event: 'message.reaction',
      timestamp: 2002,
      payload: {
        id: 'REACT-REM-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        reaction: '⏰',
        reacted_message_id: 'BOT-REM-MSG',
      },
    });

    await vi.waitFor(() => {
      expect(listReminders(db, chatId, 'pending')).toHaveLength(1);
    });
    expect(listReminders(db, chatId, 'pending')[0].message).toBe('Matikan kompor');
  });

  it('syncs message.edited (replaces typo transaction & edits bot bubble) and message.revoked', async () => {
    const { calls, postWebhook } = setupTestApp();

    // 1. User sends typo 250rb
    await postWebhook({
      event: 'message',
      payload: {
        id: 'U-EDIT-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: '/catat keluar 250rb kopi',
      },
    });

    await vi.waitFor(() => {
      expect(listTransactions(db, chatId)[0]?.amount).toBe(250_000);
    });

    // 2. User edits message in WhatsApp to 25rb
    await postWebhook({
      event: 'message.edited',
      timestamp: 3001,
      payload: {
        id: 'EDIT-EVT-1',
        original_message_id: 'U-EDIT-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: '/catat keluar 25rb kopi',
      },
    });

    await vi.waitFor(() => {
      const txs = listTransactions(db, chatId);
      expect(txs).toHaveLength(1);
      expect(txs[0].amount).toBe(25_000);
    });

    // Bot edited its existing BOT-MSG-1 bubble in-place
    const botUpdates = calls.filter((c) => c.url.endsWith('/message/BOT-MSG-1/update'));
    expect(botUpdates.length).toBeGreaterThanOrEqual(1);
    expect(String(botUpdates[botUpdates.length - 1].body.message)).toContain('Rp 25.000');
    expect(String(botUpdates[botUpdates.length - 1].body.message)).toContain('(diperbarui)');

    // 3. User revokes (deletes for everyone) the message
    await postWebhook({
      event: 'message.revoked',
      timestamp: 3002,
      payload: {
        id: 'REV-EVT-1',
        revoked_message_id: 'U-EDIT-1',
        revoked_chat: chatId,
        revoked_from_me: false,
      },
    });

    await vi.waitFor(() => {
      expect(listTransactions(db, chatId)).toHaveLength(0);
      expect(
        calls.some((c) => c.url.endsWith('/message/BOT-MSG-1/revoke'))
      ).toBe(true);
    });
  });
});
