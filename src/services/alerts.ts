import type { ChatMemory } from '../db/memories.js';
import type { PriceAlert } from '../db/price-alerts.js';
import type { Reminder } from '../db/reminders.js';
import { formatUSD, formatUtcIsoToLocal } from '../utils/date.js';

const COINGECKO_ID_MAP: Record<string, string> = {
  BTCUSDT: 'bitcoin',
  ETHUSDT: 'ethereum',
  SOLUSDT: 'solana',
  BNBUSDT: 'binancecoin',
  XRPUSDT: 'ripple',
  DOGEUSDT: 'dogecoin',
  ADAUSDT: 'cardano',
  TONUSDT: 'the-open-network',
  SUIUSDT: 'sui',
  AVAXUSDT: 'avalanche-2',
  LINKUSDT: 'chainlink',
};

export async function fetchSpotPrices(
  symbols: string[],
  fetchImpl: typeof fetch = fetch
): Promise<Map<string, number>> {
  const unique = Array.from(new Set(symbols));
  const prices = new Map<string, number>();
  if (unique.length === 0) return prices;

  // Primary: single batched Binance ticker/price call
  try {
    const query = encodeURIComponent(JSON.stringify(unique));
    const res = await fetchImpl(
      `https://api.binance.com/api/v3/ticker/price?symbols=${query}`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (res.ok) {
      const data = (await res.json()) as Array<{ symbol?: string; price?: string }>;
      if (Array.isArray(data)) {
        for (const item of data) {
          const p = Number(item.price);
          if (item.symbol && Number.isFinite(p) && p > 0) {
            prices.set(item.symbol, p);
          }
        }
        if (prices.size > 0) {
          return prices;
        }
      }
    }
  } catch {
    // Fallback to CoinGecko below
  }

  // Fallback: CoinGecko simple/price for known symbols
  const cgPairs = unique
    .map((sym) => ({ sym, id: COINGECKO_ID_MAP[sym] }))
    .filter((x): x is { sym: string; id: string } => Boolean(x.id));

  if (cgPairs.length === 0) return prices;

  try {
    const ids = cgPairs.map((x) => x.id).join(',');
    const res = await fetchImpl(
      `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (res.ok) {
      const data = (await res.json()) as Record<string, { usd?: number }>;
      for (const pair of cgPairs) {
        const usd = data[pair.id]?.usd;
        if (typeof usd === 'number' && Number.isFinite(usd) && usd > 0) {
          prices.set(pair.sym, usd);
        }
      }
    }
  } catch {
    // Return whatever we have
  }

  return prices;
}

export function isPriceAlertTriggered(alert: PriceAlert, currentPrice: number): boolean {
  if (alert.direction === 'above') {
    return currentPrice >= alert.target_price;
  }
  return currentPrice <= alert.target_price;
}

export function formatTriggeredPriceAlert(alert: PriceAlert, currentPrice: number): string {
  const arrow = alert.direction === 'above' ? '📈' : '📉';
  const condText = alert.direction === 'above' ? 'menembus di atas' : 'turun di bawah';
  const coin = alert.symbol.replace(/USDT$/, '');
  return [
    `*${arrow} Price Alert Terpicu — ${coin}/USDT*`,
    '',
    `• Harga sekarang: *${formatUSD(currentPrice)}*`,
    `• Target Anda: ${condText} *${formatUSD(alert.target_price)}*`,
    `• Alert #${alert.id} telah ditandai selesai.`,
  ].join('\n');
}

export function formatPriceAlertsList(alerts: PriceAlert[]): string {
  if (alerts.length === 0) {
    return '*🔔 Price Alert Crypto*\n\n_Belum ada price alert aktif._\nContoh: `/alert BTC diatas 100000` atau chat _"kabari kalau BTC turun di bawah 85000"_.';
  }
  const lines = ['*🔔 Daftar Price Alert Aktif*', ''];
  for (const a of alerts) {
    const coin = a.symbol.replace(/USDT$/, '');
    const cond = a.direction === 'above' ? '≥ (di atas)' : '≤ (di bawah)';
    lines.push(`• #${a.id} *${coin}/USDT* ${cond} *${formatUSD(a.target_price)}*`);
  }
  lines.push('', 'Hapus dengan `/alert hapus <id>` atau via chat.');
  return lines.join('\n');
}

export function formatRemindersList(reminders: Reminder[], timeZone: string): string {
  if (reminders.length === 0) {
    return '*⏰ Daftar Pengingat*\n\n_Belum ada pengingat aktif._\nContoh chat: _"ingetin 30 menit lagi matiin kompor"_ atau _"ingetin tiap hari jam 07:00 minum vitamin"_.';
  }
  const recLabel: Record<Reminder['recurrence'], string> = {
    none: 'sekali',
    daily: 'harian',
    weekly: 'mingguan',
    monthly: 'bulanan',
  };
  const lines = ['*⏰ Daftar Pengingat Aktif*', ''];
  for (const r of reminders) {
    const localTime = formatUtcIsoToLocal(r.remind_at, timeZone);
    lines.push(`• #${r.id} *${r.message}*\n  Jadwal: ${localTime} (${recLabel[r.recurrence]})`);
  }
  lines.push('', 'Hapus dengan `/ingatkan hapus <id>` atau via chat.');
  return lines.join('\n');
}

export function formatFiredReminder(
  reminder: Reminder,
  nextRemindAt: string | null,
  timeZone: string
): string {
  const lines = ['*⏰ Pengingat*', '', `• *${reminder.message}*`];
  if (nextRemindAt) {
    lines.push('', `_Pengingat berikutnya: ${formatUtcIsoToLocal(nextRemindAt, timeZone)}_`);
  }
  lines.push('', '_React ⏰ untuk snooze 15 menit._');
  return lines.join('\n');
}

export function formatMemoriesList(memories: ChatMemory[]): string {
  if (memories.length === 0) {
    return '*🧠 Memori Tersimpan*\n\n_Belum ada preferensi/fakta yang disimpan untuk chat ini._\nContoh chat: _"ingat budget makan bulanan saya 2jt"_ atau _"ingat saya swing trader BTC di 4H"_.';
  }
  const lines = ['*🧠 Memori & Preferensi Chat Ini*', ''];
  for (const m of memories) {
    lines.push(`• *${m.key}*: ${m.value}`);
  }
  lines.push('', 'Ubah/hapus lewat chat, misal: _"lupakan memori budget_makan"_.');
  return lines.join('\n');
}
