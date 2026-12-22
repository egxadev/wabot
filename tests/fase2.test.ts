import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initDatabase, type AppDatabase } from '../src/db/index.js';
import { deleteMemory, listMemories, setMemory } from '../src/db/memories.js';
import {
  addReminder,
  completeOrAdvanceReminder,
  deleteReminder,
  getDueReminders,
  listReminders,
} from '../src/db/reminders.js';
import {
  addPriceAlert,
  deletePriceAlert,
  listAllActivePriceAlerts,
  listPriceAlerts,
  markPriceAlertTriggered,
  normalizeCryptoSymbol,
} from '../src/db/price-alerts.js';
import {
  fetchSpotPrices,
  isPriceAlertTriggered,
} from '../src/services/alerts.js';
import {
  formatUtcIsoToLocal,
  localDateTimeToUtcIso,
} from '../src/utils/date.js';

describe('Fase 2: timezone datetime helpers', () => {
  it('converts local Asia/Jakarta datetime to UTC ISO and back accurately', () => {
    const utc = localDateTimeToUtcIso('2026-12-22 22:30', 'Asia/Jakarta');
    expect(utc).toBe('2026-12-22T15:30:00.000Z');
    expect(formatUtcIsoToLocal(utc, 'Asia/Jakarta')).toBe('2026-12-22 22:30');
  });
});

describe('Fase 2: memories, dynamic reminders, and crypto price alerts', () => {
  let db: AppDatabase;
  const chatA = '628111@s.whatsapp.net';
  const chatB = '120363000@g.us';

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('stores, updates, isolates, and deletes long-term memories per chat', () => {
    setMemory(db, chatA, 'Budget Makan Bulanan', '2000000');
    setMemory(db, chatA, 'budget_makan_bulanan', '2500000');
    setMemory(db, chatB, 'budget_makan_bulanan', '5000000');

    const memA = listMemories(db, chatA);
    expect(memA).toHaveLength(1);
    expect(memA[0].key).toBe('budget_makan_bulanan');
    expect(memA[0].value).toBe('2500000');

    // Cross-chat delete must fail
    expect(deleteMemory(db, chatB, 'nonexistent')).toBe(false);
    expect(deleteMemory(db, chatA, 'budget_makan_bulanan')).toBe(true);
    expect(listMemories(db, chatA)).toHaveLength(0);
    expect(listMemories(db, chatB)).toHaveLength(1);
  });

  it('fires due one-time reminders and advances recurring reminders cleanly', () => {
    const oneTime = addReminder(db, {
      chat_id: chatA,
      message: 'Matikan kompor',
      remind_at: '2026-12-22T15:00:00.000Z',
      recurrence: 'none',
    });
    const daily = addReminder(db, {
      chat_id: chatA,
      message: 'Minum vitamin',
      remind_at: '2026-12-22T00:00:00.000Z', // 07:00 WIB
      recurrence: 'daily',
    });
    const future = addReminder(db, {
      chat_id: chatA,
      message: 'Meeting besok',
      remind_at: '2026-12-23T02:00:00.000Z',
      recurrence: 'none',
    });

    const nowUtc = '2026-12-22T15:05:00.000Z';
    const due = getDueReminders(db, nowUtc);
    expect(due.map((r) => r.id)).toEqual([daily.id, oneTime.id]);

    const res1 = completeOrAdvanceReminder(db, oneTime, 'Asia/Jakarta', nowUtc);
    expect(res1.nextRemindAt).toBeNull();

    const res2 = completeOrAdvanceReminder(db, daily, 'Asia/Jakarta', nowUtc);
    expect(res2.nextRemindAt).toBe('2026-12-23T00:00:00.000Z');
    expect(formatUtcIsoToLocal(res2.nextRemindAt!, 'Asia/Jakarta')).toBe('2026-12-23 07:00');

    const stillPending = listReminders(db, chatA, 'pending');
    expect(stillPending.map((r) => r.id)).toEqual([daily.id, future.id]);

    // Isolated deletion
    expect(deleteReminder(db, chatB, future.id)).toBe(false);
    expect(deleteReminder(db, chatA, future.id)).toBe(true);
  });

  it('normalizes symbols, triggers price alerts accurately, and falls back to CoinGecko', async () => {
    expect(normalizeCryptoSymbol('btc')).toBe('BTCUSDT');
    expect(normalizeCryptoSymbol('Ethereum')).toBe('ETHUSDT');
    expect(normalizeCryptoSymbol('SOLUSDT')).toBe('SOLUSDT');
    expect(normalizeCryptoSymbol('$$$')).toBeNull();

    const a1 = addPriceAlert(db, {
      chat_id: chatA,
      symbol: 'btc',
      direction: 'above',
      target_price: 100_000,
    });
    const a2 = addPriceAlert(db, {
      chat_id: chatB,
      symbol: 'eth',
      direction: 'below',
      target_price: 3_000,
    });

    expect(listAllActivePriceAlerts(db)).toHaveLength(2);
    expect(isPriceAlertTriggered(a1, 99_999)).toBe(false);
    expect(isPriceAlertTriggered(a1, 100_000)).toBe(true);
    expect(isPriceAlertTriggered(a2, 3_001)).toBe(false);
    expect(isPriceAlertTriggered(a2, 2_950)).toBe(true);

    markPriceAlertTriggered(db, a1.id);
    expect(listPriceAlerts(db, chatA, 'active')).toHaveLength(0);
    expect(listPriceAlerts(db, chatA, 'triggered')).toHaveLength(1);
    expect(deletePriceAlert(db, chatA, a2.id)).toBe(false);
    expect(deletePriceAlert(db, chatB, a2.id)).toBe(true);

    // Binance primary batch fetch
    const binanceFetch = vi.fn(async () =>
      new Response(
        JSON.stringify([
          { symbol: 'BTCUSDT', price: '101250.50' },
          { symbol: 'ETHUSDT', price: '2950.00' },
        ]),
        { status: 200 }
      )
    );
    const prices1 = await fetchSpotPrices(
      ['BTCUSDT', 'ETHUSDT'],
      binanceFetch as unknown as typeof fetch
    );
    expect(prices1.get('BTCUSDT')).toBe(101250.5);
    expect(prices1.get('ETHUSDT')).toBe(2950);

    // CoinGecko fallback when Binance returns 451
    const fallbackFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('binance.com')) {
        return new Response('blocked', { status: 451 });
      }
      return new Response(
        JSON.stringify({ bitcoin: { usd: 98500 }, solana: { usd: 145 } }),
        { status: 200 }
      );
    });
    const prices2 = await fetchSpotPrices(
      ['BTCUSDT', 'SOLUSDT'],
      fallbackFetch as unknown as typeof fetch
    );
    expect(prices2.get('BTCUSDT')).toBe(98500);
    expect(prices2.get('SOLUSDT')).toBe(145);
  });
});
