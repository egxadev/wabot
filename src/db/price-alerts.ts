import type { AppDatabase } from './index.js';

export type AlertDirection = 'above' | 'below';
export type PriceAlertStatus = 'active' | 'triggered';

export interface PriceAlert {
  id: number;
  chat_id: string;
  symbol: string;
  direction: AlertDirection;
  target_price: number;
  status: PriceAlertStatus;
  created_at: string;
  triggered_at: string | null;
}

const SYMBOL_ALIASES: Record<string, string> = {
  BTC: 'BTCUSDT',
  BITCOIN: 'BTCUSDT',
  ETH: 'ETHUSDT',
  ETHEREUM: 'ETHUSDT',
  SOL: 'SOLUSDT',
  SOLANA: 'SOLUSDT',
  BNB: 'BNBUSDT',
  XRP: 'XRPUSDT',
  DOGE: 'DOGEUSDT',
  ADA: 'ADAUSDT',
  TON: 'TONUSDT',
  SUI: 'SUIUSDT',
  AVAX: 'AVAXUSDT',
  LINK: 'LINKUSDT',
};

export function normalizeCryptoSymbol(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleaned) return null;
  if (SYMBOL_ALIASES[cleaned]) return SYMBOL_ALIASES[cleaned];
  const withUsdt = cleaned.endsWith('USDT') ? cleaned : `${cleaned}USDT`;
  if (!/^[A-Z0-9]{2,15}USDT$/.test(withUsdt)) return null;
  return withUsdt;
}

export function addPriceAlert(
  db: AppDatabase,
  input: {
    chat_id: string;
    symbol: string;
    direction: AlertDirection;
    target_price: number;
  }
): PriceAlert {
  const symbol = normalizeCryptoSymbol(input.symbol);
  if (!symbol) {
    throw new Error(`Simbol crypto tidak valid: ${input.symbol}`);
  }
  if (!Number.isFinite(input.target_price) || input.target_price <= 0) {
    throw new Error('Target harga harus lebih dari 0.');
  }
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO price_alerts (chat_id, symbol, direction, target_price, status, created_at, triggered_at)
       VALUES (?, ?, ?, ?, 'active', ?, NULL)`
    )
    .run(input.chat_id, symbol, input.direction, input.target_price, now);

  return db
    .prepare(`SELECT * FROM price_alerts WHERE id = ?`)
    .get(Number(result.lastInsertRowid)) as PriceAlert;
}

export function listPriceAlerts(
  db: AppDatabase,
  chatId: string,
  status: PriceAlertStatus | 'all' = 'active'
): PriceAlert[] {
  if (status === 'all') {
    return db
      .prepare(
        `SELECT * FROM price_alerts WHERE chat_id = ? ORDER BY status ASC, id DESC LIMIT 50`
      )
      .all(chatId) as PriceAlert[];
  }
  return db
    .prepare(
      `SELECT * FROM price_alerts WHERE chat_id = ? AND status = ? ORDER BY id ASC LIMIT 50`
    )
    .all(chatId, status) as PriceAlert[];
}

export function listAllActivePriceAlerts(db: AppDatabase): PriceAlert[] {
  return db
    .prepare(`SELECT * FROM price_alerts WHERE status = 'active' ORDER BY symbol ASC, id ASC`)
    .all() as PriceAlert[];
}

export function markPriceAlertTriggered(db: AppDatabase, id: number): void {
  db.prepare(
    `UPDATE price_alerts SET status = 'triggered', triggered_at = ? WHERE id = ?`
  ).run(new Date().toISOString(), id);
}

export function deletePriceAlert(db: AppDatabase, chatId: string, id: number): boolean {
  const result = db
    .prepare(`DELETE FROM price_alerts WHERE id = ? AND chat_id = ?`)
    .run(id, chatId);
  return result.changes > 0;
}
