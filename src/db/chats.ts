import type { AppDatabase } from './index.js';

export type SubscriptionFeature = 'btc' | 'finance_report' | 'bill_reminder';

export interface ChatSubscription {
  chat_id: string;
  btc_enabled: boolean;
  finance_report_enabled: boolean;
  bill_reminder_enabled: boolean;
  updated_at: string;
}

interface RawChatSubscription {
  chat_id: string;
  btc_enabled: number;
  finance_report_enabled: number;
  bill_reminder_enabled: number;
  updated_at: string;
}

const FEATURE_COLUMN: Record<SubscriptionFeature, string> = {
  btc: 'btc_enabled',
  finance_report: 'finance_report_enabled',
  bill_reminder: 'bill_reminder_enabled',
};

function mapRow(row: RawChatSubscription): ChatSubscription {
  return {
    chat_id: row.chat_id,
    btc_enabled: row.btc_enabled === 1,
    finance_report_enabled: row.finance_report_enabled === 1,
    bill_reminder_enabled: row.bill_reminder_enabled === 1,
    updated_at: row.updated_at,
  };
}

export function ensureDefaultChat(db: AppDatabase, chatId: string): void {
  if (!chatId) return;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO chat_subscriptions
      (chat_id, btc_enabled, finance_report_enabled, bill_reminder_enabled, updated_at)
     VALUES (?, 1, 1, 1, ?)`
  ).run(chatId, now);
}

export function getSubscription(db: AppDatabase, chatId: string): ChatSubscription {
  const row = db
    .prepare(`SELECT * FROM chat_subscriptions WHERE chat_id = ?`)
    .get(chatId) as RawChatSubscription | undefined;

  if (row) return mapRow(row);

  return {
    chat_id: chatId,
    btc_enabled: false,
    finance_report_enabled: false,
    bill_reminder_enabled: true,
    updated_at: new Date().toISOString(),
  };
}

export function ensureChatSubscriptionRow(db: AppDatabase, chatId: string): void {
  if (!chatId) return;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO chat_subscriptions
      (chat_id, btc_enabled, finance_report_enabled, bill_reminder_enabled, updated_at)
     VALUES (?, 0, 0, 1, ?)`
  ).run(chatId, now);
}

export function setSubscription(
  db: AppDatabase,
  chatId: string,
  feature: SubscriptionFeature | 'all',
  enabled: boolean
): ChatSubscription {
  const now = new Date().toISOString();
  const val = enabled ? 1 : 0;

  ensureChatSubscriptionRow(db, chatId);

  if (feature === 'all') {
    db.prepare(
      `UPDATE chat_subscriptions
       SET btc_enabled = ?, finance_report_enabled = ?, bill_reminder_enabled = ?, updated_at = ?
       WHERE chat_id = ?`
    ).run(val, val, val, now, chatId);
  } else {
    const col = FEATURE_COLUMN[feature];
    db.prepare(
      `UPDATE chat_subscriptions SET ${col} = ?, updated_at = ? WHERE chat_id = ?`
    ).run(val, now, chatId);
  }

  return getSubscription(db, chatId);
}

export function listSubscribedChats(
  db: AppDatabase,
  feature: SubscriptionFeature
): string[] {
  const col = FEATURE_COLUMN[feature];
  const rows = db
    .prepare(`SELECT chat_id FROM chat_subscriptions WHERE ${col} = 1`)
    .all() as Array<{ chat_id: string }>;
  return rows.map((r) => r.chat_id);
}
