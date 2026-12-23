import type { AppDatabase } from './index.js';

export type MessageRole = 'user' | 'assistant';

export interface StoredMessage {
  id: number;
  chat_id: string;
  wa_message_id: string | null;
  role: MessageRole;
  sender_name: string | null;
  content: string;
  is_broadcast: number;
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
    is_broadcast?: boolean;
  }
): void {
  db.prepare(
    `INSERT INTO messages (chat_id, wa_message_id, role, sender_name, content, is_broadcast, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.chat_id,
    input.wa_message_id ?? null,
    input.role,
    input.sender_name ?? null,
    input.content,
    input.is_broadcast ? 1 : 0,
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
      `SELECT * FROM messages
       WHERE chat_id = ? AND is_broadcast = 0
       ORDER BY id DESC
       LIMIT ?`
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

export function updateStoredMessageByWaId(
  db: AppDatabase,
  chatId: string,
  waMessageId: string,
  newContent: string
): void {
  if (!waMessageId) return;
  db.prepare(
    `UPDATE messages SET content = ? WHERE chat_id = ? AND wa_message_id = ?`
  ).run(newContent, chatId, waMessageId);
}

export function deleteMessagesByWaIds(
  db: AppDatabase,
  chatId: string,
  waIds: Array<string | undefined | null>
): number {
  const valid = waIds.filter((id): id is string => Boolean(id));
  if (valid.length === 0) return 0;
  const stmt = db.prepare(
    `DELETE FROM messages WHERE chat_id = ? AND wa_message_id = ?`
  );
  let deleted = 0;
  for (const id of valid) {
    deleted += stmt.run(chatId, id).changes;
  }
  return deleted;
}

export function pruneOldData(
  db: AppDatabase,
  options: {
    webhookMaxAgeDays?: number;
    maxMessagesPerChat?: number;
    now?: Date;
  } = {}
): { deletedWebhooks: number; deletedMessages: number } {
  const webhookMaxAgeDays = options.webhookMaxAgeDays ?? 7;
  const maxMessagesPerChat = options.maxMessagesPerChat ?? 100;
  const now = options.now ?? new Date();
  const cutoffIso = new Date(
    now.getTime() - webhookMaxAgeDays * 24 * 60 * 60 * 1000
  ).toISOString();

  const webhookResult = db
    .prepare(`DELETE FROM processed_webhooks WHERE processed_at < ?`)
    .run(cutoffIso);

  const chatRows = db
    .prepare(`SELECT DISTINCT chat_id FROM messages`)
    .all() as Array<{ chat_id: string }>;

  const deleteOverflow = db.prepare(
    `DELETE FROM messages
     WHERE chat_id = ? AND id NOT IN (
       SELECT id FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?
     )`
  );

  let deletedMessages = 0;
  const pruneTx = db.transaction((chats: Array<{ chat_id: string }>) => {
    for (const { chat_id } of chats) {
      const res = deleteOverflow.run(chat_id, chat_id, maxMessagesPerChat);
      deletedMessages += res.changes;
    }
  });
  pruneTx(chatRows);

  return {
    deletedWebhooks: webhookResult.changes,
    deletedMessages,
  };
}
