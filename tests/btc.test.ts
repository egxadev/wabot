import { describe, expect, it, vi } from 'vitest';
import {
  calculateEMA,
  calculateRSI,
  fetchBtcMarketSnapshot,
  findSupportResistance,
} from '../src/services/btc.js';

describe('BTC technical indicators', () => {
  it('calculates EMA correctly', () => {
    const closes = Array.from({ length: 25 }, (_, i) => 100 + i);
    const ema20 = calculateEMA(closes, 20);
    expect(ema20).not.toBeNull();
    expect(ema20!).toBeGreaterThan(109);
    expect(ema20!).toBeLessThan(125);
    expect(calculateEMA([1, 2, 3], 10)).toBeNull();
  });

  it('calculates RSI bounds properly', () => {
    const rising = Array.from({ length: 20 }, (_, i) => 100 + i * 2);
    expect(calculateRSI(rising, 14)).toBe(100);

    const falling = Array.from({ length: 20 }, (_, i) => 200 - i * 2);
    expect(calculateRSI(falling, 14)).toBe(0);

    const flat = Array.from({ length: 20 }, () => 100);
    expect(calculateRSI(flat, 14)).toBe(50);

    expect(calculateRSI([100, 101], 14)).toBeNull();
  });

  it('finds support and resistance over lookback window', () => {
    const res = findSupportResistance(
      [105, 110, 108, 115, 112],
      [95, 98, 92, 100, 99],
      3
    );
    expect(res).toEqual({ support: 92, resistance: 115 });
  });
});

describe('fetchBtcMarketSnapshot', () => {
  const makeBinanceKlines = (base: number) =>
    Array.from({ length: 60 }, (_, i) => [
      i,
      String(base + i * 10),
      String(base + i * 10 + 50),
      String(base + i * 10 - 50),
      String(base + i * 10 + 20),
    ]);

  it('uses Binance primary data and enriches IDR price from CoinGecko', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('binance.com/api/v3/ticker/24hr')) {
        return new Response(
          JSON.stringify({
            lastPrice: '95000.50',
            priceChangePercent: '2.35',
            quoteVolume: '2500000000',
            highPrice: '96200',
            lowPrice: '92800',
          }),
          { status: 200 }
        );
      }
      if (url.includes('binance.com/api/v3/klines')) {
        return new Response(JSON.stringify(makeBinanceKlines(94000)), { status: 200 });
      }
      if (url.includes('coingecko.com/api/v3/simple/price')) {
        return new Response(
          JSON.stringify({
            bitcoin: {
              usd: 95000,
              idr: 1520000000,
              usd_24h_change: 2.3,
              usd_24h_vol: 25000000000,
            },
          }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const snapshot = await fetchBtcMarketSnapshot(mockFetch as unknown as typeof fetch);
    expect(snapshot.source).toBe('binance');
    expect(snapshot.priceUsd).toBe(95000.5);
    expect(snapshot.priceIdr).toBe(1520000000);
    expect(snapshot.tf1h?.ema20).not.toBeNull();
    expect(snapshot.tf4h?.rsi14).not.toBeNull();
  });

  it('falls back to CoinGecko when Binance fails', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('binance.com')) {
        return new Response('blocked', { status: 451 });
      }
      if (url.includes('coingecko.com/api/v3/simple/price')) {
        return new Response(
          JSON.stringify({
            bitcoin: {
              usd: 94123,
              idr: 1505000000,
              usd_24h_change: -1.2,
              usd_24h_vol: 19000000000,
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('coingecko.com/api/v3/coins/bitcoin/ohlc')) {
        const candles = Array.from({ length: 40 }, (_, i) => [
          i,
          93000 + i * 20,
          93200 + i * 20,
          92900 + i * 20,
          93100 + i * 20,
        ]);
        return new Response(JSON.stringify(candles), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const snapshot = await fetchBtcMarketSnapshot(mockFetch as unknown as typeof fetch);
    expect(snapshot.source).toBe('coingecko');
    expect(snapshot.priceUsd).toBe(94123);
    expect(snapshot.priceIdr).toBe(1505000000);
    expect(snapshot.tf4h?.ema20).not.toBeNull();
  });
});
