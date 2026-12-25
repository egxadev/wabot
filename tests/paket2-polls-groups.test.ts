import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../src/config.js';
import { initDatabase, type AppDatabase } from '../src/db/index.js';
import { hashPollOption } from '../src/db/polls.js';
import { addTransaction, listTransactions } from '../src/db/transactions.js';
import { APPROVAL_YES_OPTION } from '../src/handlers/polls.js';
import { registerWebhookRoutes } from '../src/handlers/webhook.js';
import { AssistantService } from '../src/services/ai.js';
import { fetchGroupRoster } from '../src/services/groups.js';
import {
  extractMentionJidsFromText,
  GowaClient,
} from '../src/whatsapp/client.js';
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
    wapiWebhookSecret: 'secret-poll',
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

describe('Paket 2: Interactive Polls, Approval Polls, Group Roster & Auto-Mentions', () => {
  let db: AppDatabase;
  const groupId = '120363777888@g.us';
  const userA = '6289500001111@s.whatsapp.net';
  const userB = '6289500002222@s.whatsapp.net';

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  function setupApp() {
    let counter = 0;
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });

      if (url.endsWith('/send/poll')) {
        counter += 1;
        return new Response(
          JSON.stringify({ results: { message_id: `POLL-${counter}` } }),
          { status: 200 }
        );
      }
      if (url.endsWith('/send/message')) {
        counter += 1;
        return new Response(
          JSON.stringify({ results: { message_id: `MSG-${counter}` } }),
          { status: 200 }
        );
      }
      if (url.includes('/group/participants')) {
        return new Response(
          JSON.stringify({
            results: {
              data: [
                {
                  jid: '6289500001111:3@s.whatsapp.net',
                  phone_number: '6289500001111',
                  display_name: 'Budi Santoso',
                  is_admin: true,
                },
                {
                  jid: '6289500002222@s.whatsapp.net',
                  phone_number: '6289500002222',
                  is_admin: false,
                },
              ],
            },
          }),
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
      models: { generateContent: vi.fn() },
    } as unknown as GoogleGenAI;
    const assistant = new AssistantService(
      db,
      fakeAi,
      gowa,
      config.geminiModel,
      config.timezone
    );

    const app = new Hono();
    registerWebhookRoutes(app, { db, gowa, ai: fakeAi, assistant, config });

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

    return { gowa, calls, postWebhook };
  }

  it('dispatches /menu Quick Menu Poll and executes command even via SHA-256 hash fallback', async () => {
    const { calls, postWebhook } = setupApp();

    await postWebhook({
      event: 'message',
      payload: {
        id: 'CMD-MENU-1',
        chat_id: groupId,
        from: userA,
        is_from_me: false,
        body: '/menu',
      },
    });

    await vi.waitFor(() => {
      expect(calls.some((c) => c.url.endsWith('/send/poll'))).toBe(true);
    });

    // Vote for "💰 Rekap Keuangan Hari Ini" using ONLY selected_option_hashes (simulating definition_missing)
    const optionHash = hashPollOption('💰 Rekap Keuangan Hari Ini');
    await postWebhook({
      event: 'message',
      timestamp: 5001,
      payload: {
        id: 'VOTE-MENU-1',
        chat_id: groupId,
        from: userA,
        from_name: 'Budi',
        is_from_me: false,
        poll: {
          type: 'vote',
          poll_id: 'POLL-1',
          selected_options: [],
          selected_option_hashes: [optionHash],
          resolution_status: 'definition_missing',
        },
      },
    });

    await vi.waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url.endsWith('/send/message') &&
            String(c.body.message).includes('Laporan Keuangan — Hari Ini')
        )
      ).toBe(true);
    });
  });

  it('protects /reset with 1-tap Approval Poll and closes poll after approval', async () => {
    const { calls, postWebhook } = setupApp();

    addTransaction(db, {
      chat_id: groupId,
      type: 'expense',
      amount: 100_000,
      category: 'Makanan',
      description: 'Snack rapat',
      occurred_date: '2026-12-23',
    });
    expect(listTransactions(db, groupId)).toHaveLength(1);

    await postWebhook({
      event: 'message',
      payload: {
        id: 'CMD-RESET-1',
        chat_id: groupId,
        from: userA,
        is_from_me: false,
        body: '/reset semua',
      },
    });

    await vi.waitFor(() => {
      expect(calls.some((c) => c.url.endsWith('/send/poll'))).toBe(true);
    });
    // Not deleted before approval vote
    expect(listTransactions(db, groupId)).toHaveLength(1);

    // Tap approve
    await postWebhook({
      event: 'message',
      timestamp: 6001,
      payload: {
        id: 'VOTE-APPROVE-1',
        chat_id: groupId,
        from: userA,
        is_from_me: false,
        poll: {
          type: 'vote',
          poll_id: 'POLL-1',
          selected_options: [APPROVAL_YES_OPTION],
        },
      },
    });

    await vi.waitFor(() => {
      expect(listTransactions(db, groupId)).toHaveLength(0);
    });
  });

  it('tracks group voting polls (vote, change, withdraw) and reports tally via /hasilpoll', async () => {
    const { calls, postWebhook } = setupApp();

    await postWebhook({
      event: 'message',
      payload: {
        id: 'CMD-POLL-1',
        chat_id: groupId,
        from: userA,
        is_from_me: false,
        body: '/poll Makan siang? | Nasi Padang | Bakso | Sushi',
      },
    });

    await vi.waitFor(() => {
      expect(calls.some((c) => c.url.endsWith('/send/poll'))).toBe(true);
    });

    // Budi votes Nasi Padang, Ani votes Bakso, then Ani changes vote to Nasi Padang
    await postWebhook({
      event: 'message',
      timestamp: 7001,
      payload: {
        id: 'V-1',
        chat_id: groupId,
        from: userA,
        from_name: 'Budi',
        is_from_me: false,
        poll: { type: 'vote', poll_id: 'POLL-1', selected_options: ['Nasi Padang'] },
      },
    });
    await postWebhook({
      event: 'message',
      timestamp: 7002,
      payload: {
        id: 'V-2',
        chat_id: groupId,
        from: userB,
        from_name: 'Ani',
        is_from_me: false,
        poll: { type: 'vote', poll_id: 'POLL-1', selected_options: ['Bakso'] },
      },
    });
    await postWebhook({
      event: 'message',
      timestamp: 7003,
      payload: {
        id: 'V-3',
        chat_id: groupId,
        from: userB,
        from_name: 'Ani',
        is_from_me: false,
        poll: { type: 'vote', poll_id: 'POLL-1', selected_options: ['Nasi Padang'] },
      },
    });

    await postWebhook({
      event: 'message',
      payload: {
        id: 'CMD-HASIL-1',
        chat_id: groupId,
        from: userA,
        is_from_me: false,
        body: '/hasilpoll',
      },
    });

    await vi.waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url.endsWith('/send/message') &&
            String(c.body.message).includes('*Nasi Padang*: *2* suara') &&
            String(c.body.message).includes('Budi, Ani')
        )
      ).toBe(true);
    });
  });

  it('fetches group roster with local name enrichment and auto-populates mentions on group sends', async () => {
    const { gowa, calls } = setupApp();

    // Seed local sender name for userB (whose display_name was omitted by GOWA)
    addTransaction(db, {
      chat_id: groupId,
      sender_jid: userB,
      sender_name: 'Ani Wijaya',
      type: 'expense',
      amount: 20_000,
      category: 'Kopi',
      description: 'Kopi',
      occurred_date: '2026-12-23',
    });

    const roster = await fetchGroupRoster(db, gowa, groupId);
    expect(roster).toHaveLength(2);
    expect(roster.map((m) => m.name)).toEqual(['Ani Wijaya', 'Budi Santoso']);
    expect(roster.find((m) => m.name === 'Budi Santoso')?.isAdmin).toBe(true);

    expect(
      extractMentionJidsFromText('Tagihan makan: @6289500001111 dan @6289500002222 masing-masing 75rb')
    ).toEqual(['6289500001111@s.whatsapp.net', '6289500002222@s.whatsapp.net']);

    await gowa.sendMessage({
      phone: groupId,
      message: 'Patungan makan siang: @6289500001111 & @6289500002222 Rp 75.000/orang',
    });

    const sendCall = calls.find((c) => c.url.endsWith('/send/message'));
    expect(sendCall?.body.mentions).toEqual([
      '6289500001111@s.whatsapp.net',
      '6289500002222@s.whatsapp.net',
    ]);
  });
});
