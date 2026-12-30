import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../src/config.js';
import { setSubscription } from '../src/db/chats.js';
import { initDatabase, type AppDatabase } from '../src/db/index.js';
import {
  getThreadPostById,
  listAffiliateProducts,
  listThreadPosts,
} from '../src/db/threads.js';
import { registerWebhookRoutes } from '../src/handlers/webhook.js';
import { AssistantService } from '../src/services/ai.js';
import {
  runAutoLinkInsightsTick,
  runScheduledThreadsCuratorTick,
  ThreadsClient,
} from '../src/services/threads.js';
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
    threadsUserId: '99887766',
    threadsAccessToken: 'th_secret_token',
    threadsApiBaseUrl: 'https://graph.threads.net/v1.0',
    threadsAutoLinkMinViews: 100,
    threadsCuratorHour: 10,
  };
}

describe('Threads Niche Curator & Affiliate Media Network + GOWA /send/interactive', () => {
  let db: AppDatabase;
  const chatId = '628999111222@s.whatsapp.net';

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  function setupHarness(opts?: { interactiveFails?: boolean }) {
    let waMsgSeq = 0;
    let threadsContainerSeq = 0;
    let threadsPublishSeq = 0;
    let mockViews = 40;

    const gowaCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const threadsCalls: Array<{
      url: string;
      method: string;
      auth: string | null;
      body: Record<string, unknown>;
    }> = [];

    const gowaFetch = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const body =
          init?.body && typeof init.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        gowaCalls.push({ url, body });

        if (url.endsWith('/send/interactive')) {
          if (opts?.interactiveFails) {
            return new Response('experimental interactive unsupported', {
              status: 500,
            });
          }
          waMsgSeq += 1;
          return new Response(
            JSON.stringify({ results: { message_id: `WA-INT-${waMsgSeq}` } }),
            { status: 200 }
          );
        }

        if (url.endsWith('/send/message')) {
          waMsgSeq += 1;
          return new Response(
            JSON.stringify({ results: { message_id: `WA-MSG-${waMsgSeq}` } }),
            { status: 200 }
          );
        }

        return new Response(JSON.stringify({ code: 'SUCCESS' }), {
          status: 200,
        });
      }
    );

    const threadsFetch = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        const body =
          init?.body && typeof init.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        threadsCalls.push({
          url,
          method,
          auth: headers.get('Authorization'),
          body,
        });

        if (url.endsWith('/99887766/threads') && method === 'POST') {
          threadsContainerSeq += 1;
          return new Response(
            JSON.stringify({ id: `CONT-${threadsContainerSeq}` }),
            { status: 200 }
          );
        }

        if (url.endsWith('/99887766/threads_publish') && method === 'POST') {
          threadsPublishSeq += 1;
          return new Response(
            JSON.stringify({ id: `TH-PUB-${threadsPublishSeq}` }),
            { status: 200 }
          );
        }

        if (url.includes('?fields=id,permalink')) {
          return new Response(
            JSON.stringify({
              id: 'TH-PUB-1',
              permalink: 'https://www.threads.net/@deskcurator/post/ABC123',
            }),
            { status: 200 }
          );
        }

        if (url.includes('/insights?metric=')) {
          return new Response(
            JSON.stringify({
              data: [
                { name: 'views', values: [{ value: mockViews }] },
                { name: 'likes', values: [{ value: 19 }] },
                { name: 'replies', values: [{ value: 4 }] },
                { name: 'reposts', values: [{ value: 2 }] },
              ],
            }),
            { status: 200 }
          );
        }

        return new Response('not found', { status: 404 });
      }
    );

    const config = makeConfig();
    const gowa = new GowaClient({
      baseUrl: config.wapiBaseUrl,
      username: config.wapiUsername,
      password: config.wapiPassword,
      deviceId: config.wapiDeviceId,
      fetchImpl: gowaFetch as unknown as typeof fetch,
    });
    const threads = new ThreadsClient({
      userId: config.threadsUserId!,
      accessToken: config.threadsAccessToken!,
      baseUrl: config.threadsApiBaseUrl,
      fetchImpl: threadsFetch as unknown as typeof fetch,
      retryDelayMs: 0,
    });

    const generateContent = vi.fn().mockImplementation(async (req: { contents: unknown }) => {
      const promptText = JSON.stringify(req.contents);
      if (promptText.includes('Revisi draf utas Threads')) {
        return {
          functionCalls: [],
          text: [
            '```json',
            JSON.stringify({
              topic: '3 Upgrade Meja WFH Anti Pegal (Versi Santai)',
              posts: [
                'Mata sering pedes pas lembur WFH? Ini 2 hal kecil di meja kerja yang paling kerasa efeknya:',
                '1. Lampu bar monitor biar cahaya fokus ke meja, nggak mantul ke layar.\n2. Posisi tinggi monitor sejajar mata.',
              ],
              affiliate_reply:
                'Lampu monitor Baseus yang gue pakai sehari-hari bisa dicek di sini:\nhttps://s.shopee.co.id/baseus-lightbar',
            }),
            '```',
          ].join('\n'),
        };
      }

      return {
        functionCalls: [],
        text: [
          '```json',
          JSON.stringify({
            topic: 'Upgrade Desk Setup WFH Hemat Mata',
            posts: [
              'Banyak yang ngira mata cepat lelah pas WFH itu gara-gara monitor murah, padahal seringnya karena pencahayaan meja yang salah. https://s.shopee.co.id/baseus-lightbar',
              'Pakai screenbar di atas monitor bikin meja terang merata tanpa glare sama sekali dibanding lampu belajar biasa.',
            ],
            selected_product_id: 1,
            affiliate_reply:
              'Yang penasaran lampu monitor Baseus anti-glare 300 ribuan, cek detailnya di sini ya:',
          }),
          '```',
        ].join('\n'),
      };
    });

    const fakeAi = {
      models: { generateContent },
    } as unknown as GoogleGenAI;

    const assistant = new AssistantService(
      db,
      fakeAi,
      gowa,
      config.geminiModel,
      config.timezone,
      config.geminiTtsModel,
      config.geminiTtsVoice,
      threads,
      config.threadsAutoLinkMinViews
    );

    const app = new Hono();
    const webhook = registerWebhookRoutes(app, {
      db,
      gowa,
      ai: fakeAi,
      assistant,
      config,
      threads,
    });

    const postWebhook = async (eventObj: Record<string, unknown>) => {
      const raw = JSON.stringify(eventObj);
      return app.request('/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': computeWebhookSignature(
            raw,
            config.wapiWebhookSecret
          ),
        },
        body: raw,
      });
    };

    return {
      gowa,
      threads,
      fakeAi,
      config,
      gowaCalls,
      threadsCalls,
      postWebhook,
      waitForIdle: webhook.waitForIdle,
      setMockViews: (v: number) => {
        mockViews = v;
      },
    };
  }

  it('runs full flow: add affiliate -> curate draft (/send/interactive) -> revise -> approve (auto-link) -> auto-reply when views hit threshold -> check insights', async () => {
    const {
      gowa,
      threads,
      gowaCalls,
      threadsCalls,
      postWebhook,
      waitForIdle,
      setMockViews,
    } = setupHarness();

    // 1. Add affiliate product via command
    await postWebhook({
      event: 'message',
      payload: {
        id: 'MSG-AFF-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: '/affiliate tambah Lampu Monitor Baseus | Desk Setup | https://s.shopee.co.id/baseus-lightbar | Anti silau layar, 3 warna, 300 ribuan',
      },
    });
    await waitForIdle();

    const products = listAffiliateProducts(db, chatId);
    expect(products).toHaveLength(1);
    expect(products[0].name).toBe('Lampu Monitor Baseus');

    // 2. Generate curated draft -> dispatches GOWA POST /send/interactive
    await postWebhook({
      event: 'message',
      payload: {
        id: 'MSG-CURATE-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: '/threads buat',
      },
    });
    await waitForIdle();

    const draft = getThreadPostById(db, chatId, 1);
    expect(draft).toBeDefined();
    expect(draft?.status).toBe('draft');
    // Main post must have affiliate URL stripped so organic reach isn't throttled
    expect(draft?.posts[0]).not.toContain('https://s.shopee.co.id/baseus-lightbar');
    // Affiliate reply must guarantee the exact affiliate URL is present
    expect(draft?.affiliate_reply_text).toContain(
      'https://s.shopee.co.id/baseus-lightbar'
    );

    const reviewCardCall = gowaCalls.find((c) =>
      c.url.endsWith('/send/interactive')
    );
    expect(reviewCardCall).toBeDefined();
    expect(reviewCardCall?.body.header).toBeUndefined();
    const reviewButtons = reviewCardCall?.body.buttons as Array<{
      name: string;
      params: Record<string, string>;
    }>;
    expect(reviewButtons.map((b) => b.params.id)).toEqual([
      'threads:approve_auto:1',
      'threads:revise:1',
      'threads:reject:1',
    ]);

    // 3. User taps "✏️ Revisi Draft" button on WhatsApp interactive message
    await postWebhook({
      event: 'message',
      timestamp: 1010,
      payload: {
        id: 'BTN-REV-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        kind: 'interactive',
        selected_id: 'threads:revise:1',
        body: '✏️ Revisi Draft',
      },
    });
    await waitForIdle();
    expect(getThreadPostById(db, chatId, 1)?.awaiting_revision).toBe(true);

    // User sends plain text revision notes -> revises draft & sends updated interactive card
    await postWebhook({
      event: 'message',
      timestamp: 1011,
      payload: {
        id: 'MSG-REV-NOTE-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: 'buat gaya bahasanya lebih santai buat pekerja WFH',
      },
    });
    await waitForIdle();

    const revisedDraft = getThreadPostById(db, chatId, 1);
    expect(revisedDraft?.awaiting_revision).toBe(false);
    expect(revisedDraft?.topic).toContain('Versi Santai');

    const interactiveCallsAfterRevise = gowaCalls.filter((c) =>
      c.url.endsWith('/send/interactive')
    );
    expect(interactiveCallsAfterRevise).toHaveLength(2);

    // 4. User taps "⏳ Approve (Auto ≥100 views)" (testing GOWA's "Selected option <id>" fallback too!)
    await postWebhook({
      event: 'message',
      timestamp: 1012,
      payload: {
        id: 'BTN-APP-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: 'Selected option threads:approve_auto:1',
      },
    });
    await waitForIdle();

    const published = getThreadPostById(db, chatId, 1);
    expect(published?.status).toBe('published');
    expect(published?.root_thread_id).toBe('TH-PUB-1');
    expect(published?.last_thread_id).toBe('TH-PUB-2');
    expect(published?.permalink).toBe(
      'https://www.threads.net/@deskcurator/post/ABC123'
    );
    // Affiliate reply MUST still be null (queued until views >= 100)
    expect(published?.affiliate_reply_thread_id).toBeNull();

    // Verify Threads API chained Utas 2 to Utas 1 with Bearer token
    const createCalls = threadsCalls.filter((c) =>
      c.url.endsWith('/99887766/threads')
    );
    expect(createCalls).toHaveLength(2);
    expect(createCalls[0].auth).toBe('Bearer th_secret_token');
    expect(createCalls[0].body.reply_to_id).toBeUndefined();
    expect(createCalls[1].body.reply_to_id).toBe('TH-PUB-1');

    // Published confirmation card sent via /send/interactive using pure quick_reply schema
    const pubCard = gowaCalls
      .filter((c) => c.url.endsWith('/send/interactive'))
      .pop();
    expect(pubCard?.body.phone).toBe('628999111222');
    expect(String(pubCard?.body.body)).toContain(
      'https://www.threads.net/@deskcurator/post/ABC123'
    );
    const pubButtons = pubCard?.body.buttons as Array<{
      name: string;
      params: Record<string, string>;
    }>;
    expect(pubButtons.every((b) => b.name === 'quick_reply')).toBe(true);
    expect(pubButtons.some((b) => b.params.id === 'threads:insights:1')).toBe(
      true
    );
    expect(pubButtons.some((b) => b.params.id === 'threads:post_link:1')).toBe(
      true
    );

    // 5. Cron tick 1: views = 40 (< 100) -> updates views, holds affiliate link
    setMockViews(40);
    const tick1 = await runAutoLinkInsightsTick({ db, gowa, threads });
    expect(tick1).toEqual({ checked: 1, autoLinked: 0 });
    expect(getThreadPostById(db, chatId, 1)?.views).toBe(40);
    expect(getThreadPostById(db, chatId, 1)?.affiliate_reply_thread_id).toBeNull();

    // 6. Cron tick 2: views = 145 (>= 100) -> auto-replies affiliate link on Threads & notifies WA!
    setMockViews(145);
    const tick2 = await runAutoLinkInsightsTick({ db, gowa, threads });
    expect(tick2).toEqual({ checked: 1, autoLinked: 1 });

    const afterAutoLink = getThreadPostById(db, chatId, 1);
    expect(afterAutoLink?.views).toBe(145);
    expect(afterAutoLink?.affiliate_reply_thread_id).toBe('TH-PUB-3');

    // Verify 3rd Threads container replied to TH-PUB-2 with the Shopee affiliate link
    const thirdContainer = threadsCalls
      .filter((c) => c.url.endsWith('/99887766/threads'))
      .pop();
    expect(thirdContainer?.body.reply_to_id).toBe('TH-PUB-2');
    expect(String(thirdContainer?.body.text)).toContain(
      'https://s.shopee.co.id/baseus-lightbar'
    );

    // 7. User taps "📊 Cek Insights" button
    setMockViews(320);
    await postWebhook({
      event: 'message',
      timestamp: 1020,
      payload: {
        id: 'BTN-INS-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        selection: {
          kind: 'interactive',
          selected_id: 'threads:insights:1',
        },
      },
    });
    await waitForIdle();
    expect(getThreadPostById(db, chatId, 1)?.views).toBe(320);
  });

  it('supports /threads interactive single_select hub, scheduled daily curation, reject button, and graceful fallback when /send/interactive fails', async () => {
    const { gowa, fakeAi, config, gowaCalls, postWebhook, waitForIdle } =
      setupHarness({ interactiveFails: true });

    // Enable daily Threads auto-curator subscription
    setSubscription(db, chatId, 'threads', true);

    const generated = await runScheduledThreadsCuratorTick({
      db,
      gowa,
      ai: fakeAi,
      model: config.geminiModel,
      timeZone: config.timezone,
      autoLinkMinViews: 100,
    });
    expect(generated).toBe(1);
    expect(listThreadPosts(db, chatId, { status: 'draft' })).toHaveLength(1);

    // Because interactiveFails=true, bot gracefully fell back to /send/message with manual commands
    expect(gowaCalls.some((c) => c.url.endsWith('/send/interactive'))).toBe(true);
    const fallbackMsg = gowaCalls.find((c) => c.url.endsWith('/send/message'));
    expect(String(fallbackMsg?.body.message)).toContain('/threads approve 1');

    // User taps Reject button -> draft marked rejected
    await postWebhook({
      event: 'message',
      timestamp: 2001,
      payload: {
        id: 'BTN-REJ-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        selected_id: 'threads:reject:1',
      },
    });
    await waitForIdle();
    expect(getThreadPostById(db, chatId, 1)?.status).toBe('rejected');

    // When custom topic triggers googleSearch and googleSearch throws 429 quota error, it falls back cleanly
    vi.mocked(fakeAi.models.generateContent)
      .mockRejectedValueOnce(new Error('429 RESOURCE_EXHAUSTED: Search Grounding quota'))
      .mockResolvedValueOnce({
        functionCalls: [],
        text: JSON.stringify({
          topic: 'Tips Meja Kerja Minimalis',
          posts: ['Meja rapi bikin fokus naik.', 'Kurangi kabel berantakan di meja.'],
          selected_product_id: null,
          affiliate_reply: null,
        }),
      } as never);

    await postWebhook({
      event: 'message',
      timestamp: 2002,
      payload: {
        id: 'MSG-CURATE-FALLBACK',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: '/threads buat tips meja kerja minimalis',
      },
    });
    await waitForIdle();
    expect(getThreadPostById(db, chatId, 2)?.topic).toBe('Tips Meja Kerja Minimalis');
  });
});
