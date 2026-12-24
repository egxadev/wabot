import type { GoogleGenAI } from '@google/genai';
import { formatIDR, formatUSD, getCurrentDateTimeString } from '../utils/date.js';

interface OhlcCandle {
  high: number;
  low: number;
  close: number;
}

interface TimeframeSignals {
  ema20: number | null;
  ema50: number | null;
  rsi14: number | null;
  support: number | null;
  resistance: number | null;
}

interface BtcMarketSnapshot {
  source: 'binance' | 'coingecko';
  priceUsd: number;
  priceIdr: number | null;
  change24hPct: number;
  volume24hUsd: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  tf1h: TimeframeSignals | null;
  tf4h: TimeframeSignals | null;
  fetchedAt: string;
}

export function calculateEMA(closes: number[], period: number): number | null {
  if (period <= 0 || closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((sum, v) => sum + v, 0) / period;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return ema;
}

export function calculateRSI(closes: number[], period = 14): number | null {
  if (period <= 0 || closes.length < period + 1) return null;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function findSupportResistance(
  highs: number[],
  lows: number[],
  lookback = 24
): { support: number | null; resistance: number | null } {
  if (highs.length === 0 || lows.length === 0) {
    return { support: null, resistance: null };
  }
  const recentHighs = highs.slice(-lookback);
  const recentLows = lows.slice(-lookback);
  return {
    support: Math.min(...recentLows),
    resistance: Math.max(...recentHighs),
  };
}

function computeSignals(candles: OhlcCandle[]): TimeframeSignals {
  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const { support, resistance } = findSupportResistance(highs, lows);
  return {
    ema20: calculateEMA(closes, 20),
    ema50: calculateEMA(closes, 50),
    rsi14: calculateRSI(closes, 14),
    support,
    resistance,
  };
}

function parseBinanceKlines(raw: unknown): OhlcCandle[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((k): k is Array<string | number> => Array.isArray(k) && k.length >= 5)
    .map((k) => ({
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
    }))
    .filter((c) => Number.isFinite(c.close));
}

async function fetchJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchCoinGeckoPrice(fetchImpl: typeof fetch): Promise<{
  usd: number;
  idr: number | null;
  change24hPct: number;
  volume24hUsd: number | null;
} | null> {
  try {
    const data = (await fetchJson(
      fetchImpl,
      'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd,idr&include_24hr_change=true&include_24hr_vol=true'
    )) as {
      bitcoin?: {
        usd?: number;
        idr?: number;
        usd_24h_change?: number;
        usd_24h_vol?: number;
      };
    };
    const btc = data.bitcoin;
    if (!btc || typeof btc.usd !== 'number') return null;
    return {
      usd: btc.usd,
      idr: typeof btc.idr === 'number' ? btc.idr : null,
      change24hPct: typeof btc.usd_24h_change === 'number' ? btc.usd_24h_change : 0,
      volume24hUsd: typeof btc.usd_24h_vol === 'number' ? btc.usd_24h_vol : null,
    };
  } catch {
    return null;
  }
}

const BTC_CACHE_TTL_MS = 45_000;
let cachedSnapshot: { expiresAt: number; data: BtcMarketSnapshot } | null = null;

export async function fetchBtcMarketSnapshot(
  fetchImpl: typeof fetch = fetch
): Promise<BtcMarketSnapshot> {
  const useDefaultCache = fetchImpl === fetch;
  if (useDefaultCache && cachedSnapshot && Date.now() < cachedSnapshot.expiresAt) {
    return cachedSnapshot.data;
  }

  const fetchedAt = new Date().toISOString();

  // Primary: Binance public API
  try {
    const [tickerRaw, klines1hRaw, klines4hRaw, cgPrice] = await Promise.all([
      fetchJson(fetchImpl, 'https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT'),
      fetchJson(fetchImpl, 'https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=60'),
      fetchJson(fetchImpl, 'https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=4h&limit=60'),
      fetchCoinGeckoPrice(fetchImpl),
    ]);

    const ticker = tickerRaw as {
      lastPrice?: string;
      priceChangePercent?: string;
      quoteVolume?: string;
      highPrice?: string;
      lowPrice?: string;
    };
    const priceUsd = Number(ticker.lastPrice);
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
      throw new Error('Invalid Binance BTCUSDT ticker price');
    }

    const candles1h = parseBinanceKlines(klines1hRaw);
    const candles4h = parseBinanceKlines(klines4hRaw);

    const snap: BtcMarketSnapshot = {
      source: 'binance',
      priceUsd,
      priceIdr: cgPrice?.idr ?? null,
      change24hPct: Number(ticker.priceChangePercent ?? 0),
      volume24hUsd: Number.isFinite(Number(ticker.quoteVolume))
        ? Number(ticker.quoteVolume)
        : null,
      high24hUsd: Number.isFinite(Number(ticker.highPrice))
        ? Number(ticker.highPrice)
        : null,
      low24hUsd: Number.isFinite(Number(ticker.lowPrice))
        ? Number(ticker.lowPrice)
        : null,
      tf1h: candles1h.length > 0 ? computeSignals(candles1h) : null,
      tf4h: candles4h.length > 0 ? computeSignals(candles4h) : null,
      fetchedAt,
    };
    if (useDefaultCache) {
      cachedSnapshot = { expiresAt: Date.now() + BTC_CACHE_TTL_MS, data: snap };
    }
    return snap;
  } catch {
    // Fallback: CoinGecko
  }

  const cgPrice = await fetchCoinGeckoPrice(fetchImpl);
  if (!cgPrice) {
    throw new Error('Gagal mengambil data market BTC dari Binance maupun CoinGecko.');
  }

  let tf4h: TimeframeSignals | null = null;
  try {
    const ohlcRaw = await fetchJson(
      fetchImpl,
      'https://api.coingecko.com/api/v3/coins/bitcoin/ohlc?vs_currency=usd&days=7'
    );
    if (Array.isArray(ohlcRaw)) {
      const candles = ohlcRaw
        .filter((k): k is number[] => Array.isArray(k) && k.length >= 5)
        .map((k) => ({ high: k[2], low: k[3], close: k[4] }));
      if (candles.length > 0) {
        tf4h = computeSignals(candles);
      }
    }
  } catch {
    // OHLC is optional when falling back to CoinGecko
  }

  const fallbackSnap: BtcMarketSnapshot = {
    source: 'coingecko',
    priceUsd: cgPrice.usd,
    priceIdr: cgPrice.idr,
    change24hPct: cgPrice.change24hPct,
    volume24hUsd: cgPrice.volume24hUsd,
    high24hUsd: null,
    low24hUsd: null,
    tf1h: null,
    tf4h,
    fetchedAt,
  };
  if (useDefaultCache) {
    cachedSnapshot = { expiresAt: Date.now() + BTC_CACHE_TTL_MS, data: fallbackSnap };
  }
  return fallbackSnap;
}

function fmtNum(val: number | null, digits = 2): string {
  if (val === null || !Number.isFinite(val)) return '-';
  return val.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatSignalsSummary(label: string, s: TimeframeSignals | null): string {
  if (!s) return `• ${label}: data tidak tersedia`;
  return [
    `• *${label}*`,
    `  - EMA20: $${fmtNum(s.ema20)} | EMA50: $${fmtNum(s.ema50)}`,
    `  - RSI(14): ${fmtNum(s.rsi14, 1)}`,
    `  - Support: $${fmtNum(s.support)} | Resistance: $${fmtNum(s.resistance)}`,
  ].join('\n');
}

function formatRawBtcSnapshot(
  snapshot: BtcMarketSnapshot,
  timeZone: string
): string {
  const sign = snapshot.change24hPct >= 0 ? '+' : '';
  const lines = [
    `*📊 Analisa Market BTC*`,
    `_${getCurrentDateTimeString(timeZone)}_ (sumber: ${snapshot.source})`,
    '',
    `• Harga: *${formatUSD(snapshot.priceUsd)}*${snapshot.priceIdr ? ` (~${formatIDR(snapshot.priceIdr)})` : ''}`,
    `• Perubahan 24j: *${sign}${snapshot.change24hPct.toFixed(2)}%*`,
  ];
  if (snapshot.high24hUsd !== null && snapshot.low24hUsd !== null) {
    lines.push(
      `• Range 24j: $${fmtNum(snapshot.low24hUsd)} – $${fmtNum(snapshot.high24hUsd)}`
    );
  }
  if (snapshot.volume24hUsd !== null) {
    lines.push(`• Volume 24j: $${fmtNum(snapshot.volume24hUsd / 1e9, 2)}B`);
  }
  if (snapshot.tf1h || snapshot.tf4h) {
    lines.push('', '*Indikator Teknikal*');
    if (snapshot.tf1h) lines.push(formatSignalsSummary('Timeframe 1H', snapshot.tf1h));
    if (snapshot.tf4h) lines.push(formatSignalsSummary('Timeframe 4H', snapshot.tf4h));
  }
  lines.push('', '_Disclaimer: Bukan saran finansial. Selalu DYOR._');
  return lines.join('\n');
}

export async function generateBtcAnalysis(
  ai: GoogleGenAI,
  model: string,
  timeZone: string,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const snapshot = await fetchBtcMarketSnapshot(fetchImpl);
  const rawSummary = formatRawBtcSnapshot(snapshot, timeZone);

  try {
    const prompt = [
      'Buat ringkasan analisa market Bitcoin (BTC) dalam bahasa Indonesia untuk dikirim ke WhatsApp.',
      'Gunakan format WhatsApp (*bold*, _italic_, bullet •). Jangan gunakan markdown heading (#) atau tabel.',
      'Gunakan emoticon/emoji seperlunya saja (cukup di header jika perlu, jangan menaruh emoji di setiap poin/kalimat).',
      'Maksimal 220 kata, padat, objektif, dan mudah dibaca di layar HP.',
      'Struktur wajib:',
      '1. Header *📊 Analisa Market BTC* + waktu',
      '2. Ringkasan Harga (USD & IDR jika ada), Perubahan 24j, Volume/Range 24j',
      '3. Sinyal Teknikal (EMA20/EMA50, RSI-14, apakah bullish/bearish/netral/overbought/oversold)',
      '4. Level Support & Resistance kunci',
      '5. Outlook singkat jangka pendek ( skenario naik & turun )',
      '6. Tutup dengan disclaimer singkat: _Bukan saran finansial, selalu DYOR._',
      '',
      'Data market aktual (jangan mengarang angka di luar data ini):',
      JSON.stringify(snapshot, null, 2),
      `Waktu lokal: ${getCurrentDateTimeString(timeZone)}`,
    ].join('\n');

    const response = await ai.models.generateContent({
      model,
      contents: prompt,
    });

    const text = response.text?.trim();
    return text && text.length > 0 ? text : rawSummary;
  } catch (err) {
    console.warn('[btc] Gemini analysis failed, using raw snapshot:', err);
    return rawSummary;
  }
}
