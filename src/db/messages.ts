import type { AppDatabase } from './index.js';

export type MessageRole = 'user' | 'assistant';

export interface StoredMessage {
  id: number;
  chat_id: string;
  wa_message_id: string | null;
  role: MessageRole;
  sender_name: string | null;
  content: string;
  created_at: string;
}

export function isWebhookProcessed(db: AppDatabase, waMessageId: string): boolean {
  if (!waMessageId) return false;
  const row = db
    .prepare(`SELECT 1 FROM processed_webhooks WHERE wa_message_id = ?`)
    .get(waMessageId);
  return Boolean(row);
}

export function markWebhookProcessed(db: AppDatabase, waMessageId: string): void {
  if (!waMessageId) return;
  db.prepare(
    `INSERT OR IGNORE INTO processed_webhooks (wa_message_id, processed_at) VALUES (?, ?)`
  ).run(waMessageId, new Date().toISOString());
}

export function saveMessage(
  db: AppDatabase,
  input: {
    chat_id: string;
    wa_message_id?: string | null;
    role: MessageRole;
    sender_name?: string | null;
    content: string;
  }
): void {
  db.prepare(
    `INSERT INTO messages (chat_id, wa_message_id, role, sender_name, content, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    input.chat_id,
    input.wa_message_id ?? null,
    input.role,
    input.sender_name ?? null,
    input.content,
    new Date().toISOString()
  );
}

export function getRecentMessages(
  db: AppDatabase,
  chatId: string,
  limit = 12
): StoredMessage[] {
  const rows = db
    .prepare(
      `SELECT * FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?`
    )
    .all(chatId, limit) as StoredMessage[];
  return rows.reverse();
}

export function isBotMessageId(db: AppDatabase, waMessageId: string | undefined): boolean {
  if (!waMessageId) return false;
  const row = db
    .prepare(
      `SELECT 1 FROM messages WHERE wa_message_id = ? AND role = 'assistant' LIMIT 1`
    )
    .get(waMessageId);
  return Boolean(row);
}
