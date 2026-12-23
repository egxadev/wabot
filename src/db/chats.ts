import type { AppDatabase } from './index.js';

export type SubscriptionFeature = 'btc' | 'finance_report' | 'bill_reminder';
export type ResponseStyle = 'profesional' | 'kasual' | 'to_the_point' | 'humoris';

const DEFAULT_RESPONSE_STYLE: ResponseStyle = 'kasual';

export const RESPONSE_STYLE_META: Record<
  ResponseStyle,
  {
    label: string;
    pollOption: string;
    shortDesc: string;
    promptRule: string;
  }
> = {
  profesional: {
    label: 'Profesional',
    pollOption: '👔 Profesional',
    shortDesc: 'Formal, sopan, terstruktur, tanpa slang.',
    promptRule:
      'Gaya bahasa: PROFESIONAL. Gunakan bahasa Indonesia formal, sopan, terstruktur, dan jelas. Hindari slang dan batasi emoji secukupnya.',
  },
  kasual: {
    label: 'Kasual',
    pollOption: '😊 Kasual (Santai)',
    shortDesc: 'Ramah, santai, hangat, seperti asisten pribadi.',
    promptRule:
      'Gaya bahasa: KASUAL. Gunakan bahasa Indonesia yang santai, ramah, hangat, dan mudah dipahami seperti asisten pribadi sehari-hari.',
  },
  to_the_point: {
    label: 'To the Point',
    pollOption: '⚡ To the Point',
    shortDesc: 'Singkat, padat, langsung inti/angka tanpa basa-basi.',
    promptRule:
      'Gaya bahasa: TO THE POINT. Jawab sesingkat dan sepadat mungkin, langsung ke inti atau angka penting tanpa basa-basi pembuka maupun penutup.',
  },
  humoris: {
    label: 'Humoris',
    pollOption: '😄 Humoris',
    shortDesc: 'Santai, jenaka, selipkan humor ringan tapi tetap akurat.',
    promptRule:
      'Gaya bahasa: HUMORIS. Gunakan bahasa santai dan jenaka dengan celetukan/humor ringan yang relevan, namun tetap akurat dan tidak berlebihan.',
  },
};

export function parseResponseStyle(raw: string | undefined): ResponseStyle | null {
  switch ((raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')) {
    case 'profesional':
    case 'professional':
    case 'formal':
    case 'resmi':
      return 'profesional';
    case 'kasual':
    case 'casual':
    case 'santai':
    case 'ramah':
    case 'normal':
      return 'kasual';
    case 'to_the_point':
    case 'tothepoint':
    case 'ttp':
    case 'singkat':
    case 'padat':
    case 'ringkas':
    case 'concise':
      return 'to_the_point';
    case 'humoris':
    case 'humor':
    case 'lucu':
    case 'jenaka':
    case 'receh':
    case 'funny':
      return 'humoris';
    default:
      return null;
  }
}

function normalizeStoredStyle(raw: string | undefined): ResponseStyle {
  return parseResponseStyle(raw) ?? DEFAULT_RESPONSE_STYLE;
}

export interface ChatSubscription {
  chat_id: string;
  btc_enabled: boolean;
  finance_report_enabled: boolean;
  bill_reminder_enabled: boolean;
  response_style: ResponseStyle;
  updated_at: string;
}

interface RawChatSubscription {
  chat_id: string;
  btc_enabled: number;
  finance_report_enabled: number;
  bill_reminder_enabled: number;
  response_style?: string;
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
    response_style: normalizeStoredStyle(row.response_style),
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
    response_style: DEFAULT_RESPONSE_STYLE,
    updated_at: new Date().toISOString(),
  };
}

export function setResponseStyle(
  db: AppDatabase,
  chatId: string,
  style: ResponseStyle
): ChatSubscription {
  const now = new Date().toISOString();
  ensureChatSubscriptionRow(db, chatId);
  db.prepare(
    `UPDATE chat_subscriptions SET response_style = ?, updated_at = ? WHERE chat_id = ?`
  ).run(style, now, chatId);
  return getSubscription(db, chatId);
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
