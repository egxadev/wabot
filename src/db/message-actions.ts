import type { AppDatabase } from './index.js';

export type ActionEntityType =
  | 'transaction'
  | 'bill'
  | 'reminder'
  | 'bill_reminder'
  | 'fired_reminder'
  | 'scheduled_message';

export interface CreatedEntity {
  entityType: 'transaction' | 'bill' | 'reminder' | 'scheduled_message';
  entityId: number;
  meta?: string;
}

export interface MessageActionRow {
  id: number;
  chat_id: string;
  user_wa_id: string | null;
  bot_wa_id: string | null;
  entity_type: ActionEntityType;
  entity_id: number;
  meta: string | null;
  created_at: string;
}

export function recordMessageAction(
  db: AppDatabase,
  input: {
    chat_id: string;
    user_wa_id?: string | null;
    bot_wa_id?: string | null;
    entity_type: ActionEntityType;
    entity_id: number;
    meta?: string | null;
  }
): void {
  db.prepare(
    `INSERT INTO message_actions
      (chat_id, user_wa_id, bot_wa_id, entity_type, entity_id, meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.chat_id,
    input.user_wa_id ?? null,
    input.bot_wa_id ?? null,
    input.entity_type,
    input.entity_id,
    input.meta ?? null,
    new Date().toISOString()
  );
}

export function getActionsByBotMessageId(
  db: AppDatabase,
  chatId: string,
  botWaId: string
): MessageActionRow[] {
  if (!botWaId) return [];
  return db
    .prepare(
      `SELECT * FROM message_actions
       WHERE chat_id = ? AND bot_wa_id = ?
       ORDER BY id ASC`
    )
    .all(chatId, botWaId) as MessageActionRow[];
}

export function getActionsByUserMessageId(
  db: AppDatabase,
  chatId: string,
  userWaId: string
): MessageActionRow[] {
  if (!userWaId) return [];
  return db
    .prepare(
      `SELECT * FROM message_actions
       WHERE chat_id = ? AND user_wa_id = ?
       ORDER BY id ASC`
    )
    .all(chatId, userWaId) as MessageActionRow[];
}

export function deleteActionsByBotMessageId(
  db: AppDatabase,
  chatId: string,
  botWaId: string
): number {
  if (!botWaId) return 0;
  return db
    .prepare(`DELETE FROM message_actions WHERE chat_id = ? AND bot_wa_id = ?`)
    .run(chatId, botWaId).changes;
}

export function deleteActionsByUserMessageId(
  db: AppDatabase,
  chatId: string,
  userWaId: string
): number {
  if (!userWaId) return 0;
  return db
    .prepare(`DELETE FROM message_actions WHERE chat_id = ? AND user_wa_id = ?`)
    .run(chatId, userWaId).changes;
}

export function recordBotReplyPair(
  db: AppDatabase,
  chatId: string,
  userWaId: string,
  botWaId: string
): void {
  if (!chatId || !userWaId || !botWaId) return;
  db.prepare(
    `INSERT INTO bot_replies (chat_id, user_wa_id, bot_wa_id, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id, user_wa_id)
     DO UPDATE SET bot_wa_id = excluded.bot_wa_id, created_at = excluded.created_at`
  ).run(chatId, userWaId, botWaId, new Date().toISOString());
}

export function getBotReplyForUserMessage(
  db: AppDatabase,
  chatId: string,
  userWaId: string
): string | undefined {
  if (!chatId || !userWaId) return undefined;
  const row = db
    .prepare(
      `SELECT bot_wa_id FROM bot_replies WHERE chat_id = ? AND user_wa_id = ?`
    )
    .get(chatId, userWaId) as { bot_wa_id: string } | undefined;
  return row?.bot_wa_id;
}

export function deleteBotReplyPair(
  db: AppDatabase,
  chatId: string,
  userWaId: string
): void {
  if (!chatId || !userWaId) return;
  db.prepare(`DELETE FROM bot_replies WHERE chat_id = ? AND user_wa_id = ?`).run(
    chatId,
    userWaId
  );
}

export function pruneOldMessageActions(
  db: AppDatabase,
  options: { maxAgeDays?: number; now?: Date } = {}
): number {
  const maxAgeDays = options.maxAgeDays ?? 14;
  const now = options.now ?? new Date();
  const cutoffIso = new Date(
    now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000
  ).toISOString();

  const deletedActions = db
    .prepare(`DELETE FROM message_actions WHERE created_at < ?`)
    .run(cutoffIso).changes;
  const deletedPairs = db
    .prepare(`DELETE FROM bot_replies WHERE created_at < ?`)
    .run(cutoffIso).changes;
  return deletedActions + deletedPairs;
}
