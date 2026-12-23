import type { AppDatabase } from './index.js';

export type ScheduledMessageStatus = 'pending' | 'sent' | 'cancelled';

export interface ScheduledMessage {
  id: number;
  requester_chat_id: string;
  target_jid: string;
  target_label: string;
  message: string;
  send_at: string; // UTC ISO-8601
  status: ScheduledMessageStatus;
  created_at: string;
  sent_at: string | null;
}

export function addScheduledMessage(
  db: AppDatabase,
  input: {
    requester_chat_id: string;
    target_jid: string;
    target_label: string;
    message: string;
    send_at: string;
  }
): ScheduledMessage {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO scheduled_messages
        (requester_chat_id, target_jid, target_label, message, send_at, status, created_at, sent_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL)`
    )
    .run(
      input.requester_chat_id,
      input.target_jid.trim(),
      input.target_label.trim(),
      input.message.trim(),
      input.send_at,
      now
    );

  return db
    .prepare(`SELECT * FROM scheduled_messages WHERE id = ?`)
    .get(Number(result.lastInsertRowid)) as ScheduledMessage;
}

export function listScheduledMessages(
  db: AppDatabase,
  requesterChatId: string,
  status: ScheduledMessageStatus | 'all' = 'pending'
): ScheduledMessage[] {
  if (status === 'all') {
    return db
      .prepare(
        `SELECT * FROM scheduled_messages
         WHERE requester_chat_id = ?
         ORDER BY status ASC, send_at ASC, id DESC LIMIT 50`
      )
      .all(requesterChatId) as ScheduledMessage[];
  }
  return db
    .prepare(
      `SELECT * FROM scheduled_messages
       WHERE requester_chat_id = ? AND status = ?
       ORDER BY send_at ASC, id ASC LIMIT 50`
    )
    .all(requesterChatId, status) as ScheduledMessage[];
}

export function getDueScheduledMessages(
  db: AppDatabase,
  nowUtcIso: string
): ScheduledMessage[] {
  return db
    .prepare(
      `SELECT * FROM scheduled_messages
       WHERE status = 'pending' AND send_at <= ?
       ORDER BY send_at ASC, id ASC`
    )
    .all(nowUtcIso) as ScheduledMessage[];
}

export function markScheduledMessageSent(db: AppDatabase, id: number): void {
  db.prepare(
    `UPDATE scheduled_messages SET status = 'sent', sent_at = ? WHERE id = ?`
  ).run(new Date().toISOString(), id);
}

export function cancelScheduledMessage(
  db: AppDatabase,
  requesterChatId: string,
  id: number
): boolean {
  const result = db
    .prepare(
      `UPDATE scheduled_messages
       SET status = 'cancelled'
       WHERE id = ? AND requester_chat_id = ? AND status = 'pending'`
    )
    .run(id, requesterChatId);
  return result.changes > 0;
}

export function pruneOldScheduledMessages(
  db: AppDatabase,
  options: { maxAgeDays?: number; now?: Date } = {}
): number {
  const maxAgeDays = options.maxAgeDays ?? 14;
  const now = options.now ?? new Date();
  const cutoffIso = new Date(
    now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000
  ).toISOString();

  return db
    .prepare(
      `DELETE FROM scheduled_messages
       WHERE status IN ('sent', 'cancelled') AND created_at < ?`
    )
    .run(cutoffIso).changes;
}
