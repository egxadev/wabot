import type { AppDatabase } from './index.js';

export interface GroupLogEntry {
  id: number;
  chat_id: string;
  sender_name: string;
  content: string;
  created_at: string;
}

export function logGroupMessage(
  db: AppDatabase,
  chatId: string,
  senderName: string,
  content: string,
  createdAt: string = new Date().toISOString()
): void {
  const clean = content.trim().slice(0, 500);
  if (!chatId || !clean) return;
  db.prepare(
    `INSERT INTO group_logs (chat_id, sender_name, content, created_at)
     VALUES (?, ?, ?, ?)`
  ).run(chatId, senderName.trim() || 'Anggota', clean, createdAt);
}

export function getRecentGroupLogs(
  db: AppDatabase,
  chatId: string,
  options: { sinceIso?: string; limit?: number } = {}
): GroupLogEntry[] {
  const limit = Math.min(Math.max(options.limit ?? 150, 1), 300);

  if (options.sinceIso) {
    const rows = db
      .prepare(
        `SELECT * FROM group_logs
         WHERE chat_id = ? AND created_at >= ?
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(chatId, options.sinceIso, limit) as GroupLogEntry[];
    return rows.reverse();
  }

  const rows = db
    .prepare(
      `SELECT * FROM group_logs
       WHERE chat_id = ?
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(chatId, limit) as GroupLogEntry[];
  return rows.reverse();
}

export function pruneOldGroupLogs(
  db: AppDatabase,
  options: { maxAgeDays?: number; maxPerChat?: number; now?: Date } = {}
): number {
  const maxAgeDays = options.maxAgeDays ?? 7;
  const maxPerChat = options.maxPerChat ?? 500;
  const now = options.now ?? new Date();
  const cutoffIso = new Date(
    now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000
  ).toISOString();

  let deleted = db
    .prepare(`DELETE FROM group_logs WHERE created_at < ?`)
    .run(cutoffIso).changes;

  const chats = db
    .prepare(`SELECT DISTINCT chat_id FROM group_logs`)
    .all() as Array<{ chat_id: string }>;

  const trimStmt = db.prepare(
    `DELETE FROM group_logs
     WHERE chat_id = ? AND id NOT IN (
       SELECT id FROM group_logs WHERE chat_id = ? ORDER BY id DESC LIMIT ?
     )`
  );

  const tx = db.transaction((rows: Array<{ chat_id: string }>) => {
    for (const { chat_id } of rows) {
      deleted += trimStmt.run(chat_id, chat_id, maxPerChat).changes;
    }
  });
  tx(chats);

  return deleted;
}
