import type { AppDatabase } from '../db/index.js';
import { getSummaryByDateRange } from '../db/transactions.js';
import type { GowaClient } from '../whatsapp/client.js';
import { formatIDR, formatUSD } from '../utils/date.js';

const QUICKCHART_URL = 'https://quickchart.io/chart';

export function calculateEmaSeries(
  closes: number[],
  period: number
): Array<number | null> {
  const result: Array<number | null> = new Array(closes.length).fill(null);
  if (period <= 0 || closes.length < period) return result;

  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((sum, v) => sum + v, 0) / period;
  result[period - 1] = Number(ema.toFixed(2));
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
    result[i] = Number(ema.toFixed(2));
  }
  return result;
}

export function buildBtcChartConfig(params: {
  labels: string[];
  closes: number[];
  ema20: Array<number | null>;
  latestPrice: number;
  changePct: number;
}): Record<string, unknown> {
  const sign = params.changePct >= 0 ? '+' : '';
  return {
    type: 'line',
    data: {
      labels: params.labels,
      datasets: [
        {
          label: 'BTC/USDT',
          data: params.closes,
          borderColor: '#f59e0b',
          backgroundColor: 'rgba(245, 158, 11, 0.12)',
          fill: true,
          borderWidth: 2.5,
          pointRadius: 0,
          tension: 0.2,
        },
        {
          label: 'EMA 20',
          data: params.ema20,
          borderColor: '#38bdf8',
          fill: false,
          borderWidth: 1.8,
          borderDash: [5, 4],
          pointRadius: 0,
          tension: 0.2,
        },
      ],
    },
    options: {
      plugins: {
        title: {
          display: true,
          text: `BTC/USDT (1H) — ${formatUSD(params.latestPrice)} (${sign}${params.changePct.toFixed(2)}%)`,
          color: '#f8fafc',
          font: { size: 16 },
        },
        legend: {
          labels: { color: '#cbd5e1' },
        },
      },
      scales: {
        x: {
          ticks: { color: '#94a3b8', maxTicksLimit: 8 },
          grid: { color: 'rgba(148, 163, 184, 0.12)' },
        },
        y: {
          ticks: { color: '#94a3b8' },
          grid: { color: 'rgba(148, 163, 184, 0.15)' },
        },
      },
    },
  };
}

export function buildFinanceChartConfig(params: {
  periodLabel: string;
  categories: Array<{ label: string; total: number }>;
  totalExpense: number;
}): Record<string, unknown> {
  const palette = [
    '#38bdf8',
    '#f59e0b',
    '#10b981',
    '#f43f5e',
    '#a855f7',
    '#eab308',
    '#ec4899',
    '#64748b',
  ];
  return {
    type: 'doughnut',
    data: {
      labels: params.categories.map((c) => c.label),
      datasets: [
        {
          data: params.categories.map((c) => Math.round(c.total)),
          backgroundColor: params.categories.map((_, i) => palette[i % palette.length]),
          borderWidth: 1,
          borderColor: '#0f172a',
        },
      ],
    },
    options: {
      plugins: {
        title: {
          display: true,
          text: `Pengeluaran ${params.periodLabel} — Total ${formatIDR(params.totalExpense)}`,
          color: '#f8fafc',
          font: { size: 15 },
        },
        legend: {
          position: 'right',
          labels: { color: '#e2e8f0', font: { size: 12 } },
        },
      },
    },
  };
}

export async function renderChartPng(
  chartConfig: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch
): Promise<Buffer> {
  const res = await fetchImpl(QUICKCHART_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      version: '4',
      width: 800,
      height: 440,
      backgroundColor: '#0f172a',
      format: 'png',
      chart: chartConfig,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`QuickChart failed (${res.status}): ${text}`);
  }

  return Buffer.from(await res.arrayBuffer());
}

async function fetchBtcHourlySeries(
  timeZone: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ labels: string[]; closes: number[]; changePct: number }> {
  const fmtHour = (ms: number) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      hour12: false,
    })
      .format(new Date(ms))
      .replace(',', '');

  try {
    const res = await fetchImpl(
      'https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=68',
      { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }
    );
    if (res.ok) {
      const raw = (await res.json()) as Array<Array<string | number>>;
      if (Array.isArray(raw) && raw.length >= 24) {
        const labels = raw.map((k) => fmtHour(Number(k[0])));
        const closes = raw.map((k) => Number(k[4]));
        const latest = closes[closes.length - 1];
        const prev24 = closes[closes.length - 25] ?? closes[0];
        const changePct = prev24 > 0 ? ((latest - prev24) / prev24) * 100 : 0;
        return { labels, closes, changePct };
      }
    }
  } catch {
    // Fallback to CoinGecko OHLC
  }

  const res = await fetchImpl(
    'https://api.coingecko.com/api/v3/coins/bitcoin/ohlc?vs_currency=usd&days=7',
    { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }
  );
  if (!res.ok) {
    throw new Error('Gagal mengambil data candle BTC untuk grafik.');
  }
  const raw = (await res.json()) as number[][];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Data candle BTC kosong.');
  }
  const labels = raw.map((k) => fmtHour(k[0]));
  const closes = raw.map((k) => k[4]);
  const latest = closes[closes.length - 1];
  const prev = closes[Math.max(0, closes.length - 7)];
  const changePct = prev > 0 ? ((latest - prev) / prev) * 100 : 0;
  return { labels, closes, changePct };
}

export async function sendBtcChart(
  gowa: GowaClient,
  chatId: string,
  timeZone: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ latestPrice: number; changePct: number }> {
  const series = await fetchBtcHourlySeries(timeZone, fetchImpl);
  const fullEma20 = calculateEmaSeries(series.closes, 20);
  // Show last 48 points so EMA20 is warmed up and fully visible
  const sliceCount = Math.min(48, series.closes.length);
  const labels = series.labels.slice(-sliceCount);
  const closes = series.closes.slice(-sliceCount);
  const ema20 = fullEma20.slice(-sliceCount);
  const latestPrice = closes[closes.length - 1];
  const high = Math.max(...closes);
  const low = Math.min(...closes);
  const sign = series.changePct >= 0 ? '+' : '';

  const config = buildBtcChartConfig({
    labels,
    closes,
    ema20,
    latestPrice,
    changePct: series.changePct,
  });
  const png = await renderChartPng(config, fetchImpl);

  const caption = [
    `*📈 Grafik BTC/USDT*`,
    `• Harga: *${formatUSD(latestPrice)}* (${sign}${series.changePct.toFixed(2)}%)`,
    `• High / Low periode: ${formatUSD(high)} / ${formatUSD(low)}`,
    ema20[ema20.length - 1] !== null
      ? `• EMA 20: ${formatUSD(ema20[ema20.length - 1]!)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  await gowa.sendImage({
    phone: chatId,
    filename: 'btc-chart.png',
    content: png,
    mimeType: 'image/png',
    caption,
    compress: false,
  });

  return { latestPrice, changePct: series.changePct };
}

export async function sendFinanceChart(
  db: AppDatabase,
  gowa: GowaClient,
  params: {
    chatId: string;
    periodLabel: string;
    startDate: string;
    endDate: string;
  },
  fetchImpl: typeof fetch = fetch
): Promise<{ hasData: boolean; totalExpense: number; totalIncome: number }> {
  const summary = getSummaryByDateRange(
    db,
    params.chatId,
    params.startDate,
    params.endDate
  );

  const expenses = summary.byCategory
    .filter((c) => c.type === 'expense' && c.total > 0)
    .sort((a, b) => b.total - a.total);

  if (expenses.length === 0) {
    return {
      hasData: false,
      totalExpense: summary.totalExpense,
      totalIncome: summary.totalIncome,
    };
  }

  // Keep top 7 categories and roll remaining into "Lainnya"
  const top = expenses.slice(0, 7).map((c) => ({ label: c.category, total: c.total }));
  const restTotal = expenses.slice(7).reduce((sum, c) => sum + c.total, 0);
  if (restTotal > 0) {
    top.push({ label: 'Lainnya', total: restTotal });
  }

  const config = buildFinanceChartConfig({
    periodLabel: params.periodLabel,
    categories: top,
    totalExpense: summary.totalExpense,
  });
  const png = await renderChartPng(config, fetchImpl);

  const caption = [
    `*📊 Grafik Pengeluaran — ${params.periodLabel}*`,
    `• Pemasukan: *${formatIDR(summary.totalIncome)}*`,
    `• Pengeluaran: *${formatIDR(summary.totalExpense)}*`,
    `• Selisih: *${summary.balance >= 0 ? '+' : '-'}${formatIDR(Math.abs(summary.balance))}*`,
  ].join('\n');

  await gowa.sendImage({
    phone: params.chatId,
    filename: 'finance-chart.png',
    content: png,
    mimeType: 'image/png',
    caption,
    compress: false,
  });

  return {
    hasData: true,
    totalExpense: summary.totalExpense,
    totalIncome: summary.totalIncome,
  };
}
