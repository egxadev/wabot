import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initDatabase, type AppDatabase } from '../src/db/index.js';
import {
  getRecentGroupLogs,
  logGroupMessage,
  pruneOldGroupLogs,
} from '../src/db/group-logs.js';
import { addTransaction } from '../src/db/transactions.js';
import { GowaClient } from '../src/whatsapp/client.js';
import {
  calculateEmaSeries,
  sendBtcChart,
  sendFinanceChart,
} from '../src/services/charts.js';
import {
  extractGroundingSources,
  formatWebSearchReply,
} from '../src/services/search.js';

describe('Fase 3: Google Search grounding helpers', () => {
  it('extracts deduplicated web sources up to 4 items and formats reply', () => {
    const fakeResponse = {
      candidates: [
        {
          groundingMetadata: {
            groundingChunks: [
              { web: { uri: 'https://example.com/a', title: 'Berita A' } },
              { web: { uri: 'https://example.com/a', title: 'Duplikat A' } },
              { web: { uri: 'https://example.com/b', title: 'Berita B' } },
              { web: { uri: 'https://example.com/c' } },
              { web: { uri: 'https://example.com/d', title: 'Berita D' } },
              { web: { uri: 'https://example.com/e', title: 'Berita E' } },
            ],
          },
        },
      ],
    };

    const sources = extractGroundingSources(fakeResponse);
    expect(sources).toHaveLength(4);
    expect(sources.map((s) => s.uri)).toEqual([
      'https://example.com/a',
      'https://example.com/b',
      'https://example.com/c',
      'https://example.com/d',
    ]);

    const formatted = formatWebSearchReply({ answer: 'Ringkasan berita.', sources });
    expect(formatted).toContain('Ringkasan berita.');
    expect(formatted).toContain('*Sumber:*');
    expect(formatted).toContain('Berita A: https://example.com/a');
  });
});

describe('Fase 3: group_logs archive & pruning', () => {
  let db: AppDatabase;
  const groupA = '1203630001@g.us';
  const groupB = '1203630002@g.us';

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('stores, filters by time window, isolates groups, and prunes old logs', () => {
    logGroupMessage(db, groupA, 'Budi', 'Pesan lama', '2026-12-01T10:00:00.000Z');
    logGroupMessage(db, groupA, 'Ani', 'Bahas jadwal rilis', '2026-12-22T12:00:00.000Z');
    logGroupMessage(db, groupA, 'Budi', 'Setuju Jumat sore', '2026-12-22T12:05:00.000Z');
    logGroupMessage(db, groupB, 'Cici', 'Grup lain', '2026-12-22T12:05:00.000Z');

    const recentA = getRecentGroupLogs(db, groupA, {
      sinceIso: '2026-12-22T00:00:00.000Z',
    });
    expect(recentA.map((l) => l.content)).toEqual([
      'Bahas jadwal rilis',
      'Setuju Jumat sore',
    ]);

    const deleted = pruneOldGroupLogs(db, {
      maxAgeDays: 7,
      maxPerChat: 1,
      now: new Date('2026-12-22T15:00:00.000Z'),
    });
    expect(deleted).toBe(2); // 1 expired + 1 overflow in groupA
    expect(getRecentGroupLogs(db, groupA)).toHaveLength(1);
    expect(getRecentGroupLogs(db, groupB)).toHaveLength(1);
  });
});

describe('Fase 3: visual charts & GOWA sendImage', () => {
  let db: AppDatabase;

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('computes EMA series with nulls before warmup period', () => {
    const closes = Array.from({ length: 25 }, (_, i) => 100 + i);
    const ema20 = calculateEmaSeries(closes, 20);
    expect(ema20).toHaveLength(25);
    expect(ema20.slice(0, 19).every((v) => v === null)).toBe(true);
    expect(ema20[19]).not.toBeNull();
    expect(ema20[24]).toBeGreaterThan(ema20[19]!);
  });

  it('renders and sends BTC chart PNG via POST /send/image', async () => {
    const klines = Array.from({ length: 68 }, (_, i) => [
      1700000000000 + i * 3600_000,
      String(90000 + i * 50),
      String(90100 + i * 50),
      String(89900 + i * 50),
      String(90020 + i * 50),
    ]);
    const fakePng = new Uint8Array([137, 80, 78, 71]);

    const mockFetch = vi.fn(
      async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('binance.com/api/v3/klines')) {
        return new Response(JSON.stringify(klines), { status: 200 });
      }
      if (url.includes('quickchart.io/chart')) {
        return new Response(fakePng, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.endsWith('/send/image')) {
        return new Response(
          JSON.stringify({ results: { message_id: 'IMG-BTC-1' } }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const gowa = new GowaClient({
      baseUrl: 'https://wapi.example.com',
      username: 'u',
      password: 'p',
      deviceId: 'dev-1',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const res = await sendBtcChart(
      gowa,
      '628111@s.whatsapp.net',
      'Asia/Jakarta',
      mockFetch as unknown as typeof fetch
    );
    expect(res.latestPrice).toBeGreaterThan(90000);

    const sendImageCall = mockFetch.mock.calls.find(([u]) =>
      String(u).endsWith('/send/image')
    );
    expect(sendImageCall).toBeDefined();
    const init = sendImageCall![1] as RequestInit;
    const fd = init.body as FormData;
    expect(fd.get('phone')).toBe('628111@s.whatsapp.net');
    expect(fd.get('compress')).toBe('false');
    expect(fd.get('image')).toBeInstanceOf(File);
  });

  it('renders and sends finance expense chart PNG and skips when no expenses exist', async () => {
    const fakePng = new Uint8Array([137, 80, 78, 71]);
    const mockFetch = vi.fn(
      async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('quickchart.io/chart')) {
        return new Response(fakePng, { status: 200 });
      }
      if (url.endsWith('/send/image')) {
        return new Response(JSON.stringify({ results: { message_id: 'IMG-FIN-1' } }), {
          status: 200,
        });
      }
      return new Response('not found', { status: 404 });
    });

    const gowa = new GowaClient({
      baseUrl: 'https://wapi.example.com',
      username: 'u',
      password: 'p',
      deviceId: 'dev-1',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const empty = await sendFinanceChart(
      db,
      gowa,
      {
        chatId: '628111@s.whatsapp.net',
        periodLabel: 'Bulan Ini',
        startDate: '2026-12-01',
        endDate: '2026-12-22',
      },
      mockFetch as unknown as typeof fetch
    );
    expect(empty.hasData).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();

    addTransaction(db, {
      chat_id: '628111@s.whatsapp.net',
      type: 'expense',
      amount: 120_000,
      category: 'Makanan',
      description: 'Makan siang',
      occurred_date: '2026-12-22',
    });
    addTransaction(db, {
      chat_id: '628111@s.whatsapp.net',
      type: 'expense',
      amount: 50_000,
      category: 'Transport',
      description: 'Bensin',
      occurred_date: '2026-12-22',
    });

    const filled = await sendFinanceChart(
      db,
      gowa,
      {
        chatId: '628111@s.whatsapp.net',
        periodLabel: 'Bulan Ini',
        startDate: '2026-12-01',
        endDate: '2026-12-22',
      },
      mockFetch as unknown as typeof fetch
    );
    expect(filled.hasData).toBe(true);
    expect(filled.totalExpense).toBe(170_000);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
