import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../src/config.js';
import { getSubscription } from '../src/db/chats.js';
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
    threadsAutoLinkMinViews: 50,
    threadsAutoLinkMaxWaitMinutes: 30,
    threadsScheduleHours: [8, 13, 20],
  };
}

describe('Shopee Affiliate -> Threads Autopilot + GOWA /send/interactive', () => {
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
    let mockViews = 15;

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
              permalink: 'https://www.threads.net/@codewithegxa/post/ABC123',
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

    const generateContent = vi
      .fn()
      .mockImplementation(async (req: { contents: unknown }) => {
        const promptText = JSON.stringify(req.contents);
        if (promptText.includes('Revisi draf konten Threads')) {
          return {
            functionCalls: [],
            text: JSON.stringify({
              topic: '3 Upgrade Meja WFH Anti Pegal (Versi Santai)',
              posts: [
                'Mata sering pedes pas lembur WFH? Ini efek lampu screenbar di atas monitor.',
                'Cahaya fokus ke meja tanpa mantul sama sekali ke layar.',
              ],
              affiliate_reply: 'Spill link lampu monitor Baseus-nya di sini ya:',
            }),
          };
        }

        if (promptText.includes('Ekstrak data produk Shopee Affiliate')) {
          return {
            functionCalls: [],
            text: JSON.stringify({
              name: 'Kipas Mini Jisulife',
              niche: 'Gadget',
              selling_points: 'Baterai tahan 15 jam, angin kencang, 150 ribuan',
            }),
          };
        }

        return {
          functionCalls: [],
          text: JSON.stringify({
            name: 'Lampu Monitor Baseus',
            niche: 'Desk Setup',
            selling_points: 'Anti silau layar, 3 mode warna, 300 ribuan',
            topic: 'Upgrade Desk Setup WFH Hemat Mata',
            posts: [
              'Banyak yang ngira mata cepat lelah pas WFH itu gara-gara monitor murah, padahal karena lampu meja mantul ke layar. https://s.shopee.co.id/baseus-lightbar',
              'Pakai screenbar di atas monitor bikin meja terang merata tanpa glare.',
            ],
            selected_product_id: 1,
            affiliate_reply: 'Buat yang nyari lampu monitor Baseus 300 ribuan, cek di sini:',
          }),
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
      config.threadsAutoLinkMinViews,
      config.threadsAutoLinkMaxWaitMinutes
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

  it('zero-command Shopee link paste -> auto-saves product & sends interactive draft -> revise -> approve -> hybrid auto-link on views or 30m timeout', async () => {
    const {
      gowa,
      threads,
      gowaCalls,
      threadsCalls,
      postWebhook,
      waitForIdle,
      setMockViews,
    } = setupHarness();

    // 1. User simply pastes Shopee share text directly into chat (NO slash command!)
    await postWebhook({
      event: 'message',
      payload: {
        id: 'MSG-PASTE-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: 'Cek Baseus Screenbar Lampu Monitor LED Anti Silau Rp329.000 di Shopee! https://s.shopee.co.id/baseus-lightbar',
      },
    });
    await waitForIdle();

    const products = listAffiliateProducts(db, chatId);
    expect(products).toHaveLength(1);
    expect(products[0].name).toBe('Lampu Monitor Baseus');
    expect(products[0].post_count).toBe(1);

    const draft = getThreadPostById(db, chatId, 1);
    expect(draft?.status).toBe('draft');
    // Main post stripped of Shopee link
    expect(draft?.posts[0]).not.toContain('https://s.shopee.co.id/baseus-lightbar');
    // Affiliate reply guaranteed to contain exact Shopee link
    expect(draft?.affiliate_reply_text).toContain(
      'https://s.shopee.co.id/baseus-lightbar'
    );

    const reviewCardCall = gowaCalls.find((c) =>
      c.url.endsWith('/send/interactive')
    );
    expect(reviewCardCall?.body.phone).toBe('628999111222');
    const reviewButtons = reviewCardCall?.body.buttons as Array<{
      name: string;
      params: Record<string, string>;
    }>;
    expect(reviewButtons.map((b) => b.params.id)).toEqual([
      'threads:approve_auto:1',
      'threads:revise:1',
      'threads:reject:1',
    ]);

    // 2. User taps "✏️ Revisi" and replies with plain text instruction
    await postWebhook({
      event: 'message',
      timestamp: 1010,
      payload: {
        id: 'BTN-REV-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        selected_id: 'threads:revise:1',
      },
    });
    await waitForIdle();

    await postWebhook({
      event: 'message',
      timestamp: 1011,
      payload: {
        id: 'MSG-REV-NOTE-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: 'buat lebih santai',
      },
    });
    await waitForIdle();
    expect(getThreadPostById(db, chatId, 1)?.topic).toContain('Versi Santai');

    // 3. User taps "✅ Approve"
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
    expect(published?.affiliate_reply_thread_id).toBeNull();

    // 4. Cron tick at +10 mins with views=15 (< 50, < 30m) -> holds Shopee link
    setMockViews(15);
    const tenMinsLater = Date.parse(published!.published_at!) + 10 * 60_000;
    const tick1 = await runAutoLinkInsightsTick({
      db,
      gowa,
      threads,
      maxWaitMinutes: 30,
      nowMs: tenMinsLater,
    });
    expect(tick1).toEqual({ checked: 1, autoLinked: 0 });

    // 5. Cron tick at +31 mins STILL with views=15 (< 50, >= 30m) -> Hybrid fallback drops Shopee link anyway!
    const thirtyOneMinsLater = Date.parse(published!.published_at!) + 31 * 60_000;
    const tick2 = await runAutoLinkInsightsTick({
      db,
      gowa,
      threads,
      maxWaitMinutes: 30,
      nowMs: thirtyOneMinsLater,
    });
    expect(tick2).toEqual({ checked: 1, autoLinked: 1 });
    expect(getThreadPostById(db, chatId, 1)?.affiliate_reply_thread_id).toBe(
      'TH-PUB-3'
    );

    const thirdContainer = threadsCalls
      .filter((c) => c.url.endsWith('/99887766/threads'))
      .pop();
    expect(thirdContainer?.body.reply_to_id).toBe('TH-PUB-2');
    expect(String(thirdContainer?.body.text)).toContain(
      'https://s.shopee.co.id/baseus-lightbar'
    );
  });

  it('supports free-text /produk stock saving, /threads auto Full Autopilot publishing, and fallback on /send/interactive error', async () => {
    const {
      gowa,
      threads,
      fakeAi,
      config,
      threadsCalls,
      postWebhook,
      waitForIdle,
    } = setupHarness({ interactiveFails: true });

    // 1. Free-text /produk save (no pipe columns needed!)
    await postWebhook({
      event: 'message',
      payload: {
        id: 'MSG-PROD-FREE-1',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: '/produk Kipas Mini Jisulife tahan 15 jam https://s.shopee.co.id/jisulife-fan',
      },
    });
    await waitForIdle();

    const products = listAffiliateProducts(db, chatId);
    expect(products).toHaveLength(1);
    expect(products[0].name).toBe('Kipas Mini Jisulife');

    // 2. Enable Full Autopilot via "/threads auto"
    await postWebhook({
      event: 'message',
      payload: {
        id: 'MSG-AUTO-ON',
        chat_id: chatId,
        from: chatId,
        is_from_me: false,
        body: '/threads auto',
      },
    });
    await waitForIdle();
    expect(getSubscription(db, chatId).threads_mode).toBe('auto');

    // 3. Scheduled Autopilot tick -> generates AND publishes straight to Threads without manual waiting!
    const processed = await runScheduledThreadsCuratorTick({
      db,
      gowa,
      ai: fakeAi,
      threads,
      model: config.geminiModel,
      timeZone: config.timezone,
      autoLinkMinViews: 50,
      maxWaitMinutes: 30,
    });
    expect(processed).toBe(1);

    const publishedPosts = listThreadPosts(db, chatId, { status: 'published' });
    expect(publishedPosts).toHaveLength(1);
    expect(
      threadsCalls.some((c) => c.url.endsWith('/99887766/threads_publish'))
    ).toBe(true);
  });
});
