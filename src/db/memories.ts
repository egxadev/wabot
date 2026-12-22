import type { AppDatabase } from './index.js';

export interface ChatMemory {
  id: number;
  chat_id: string;
  key: string;
  value: string;
  updated_at: string;
}

export function normalizeMemoryKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 64);
}

export function setMemory(
  db: AppDatabase,
  chatId: string,
  rawKey: string,
  value: string
): ChatMemory {
  const key = normalizeMemoryKey(rawKey);
  if (!key) {
    throw new Error('Key memori tidak boleh kosong.');
  }
  const cleanValue = value.trim().slice(0, 500);
  if (!cleanValue) {
    throw new Error('Isi memori tidak boleh kosong.');
  }
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO memories (chat_id, key, value, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(chatId, key, cleanValue, now);

  return db
    .prepare(`SELECT * FROM memories WHERE chat_id = ? AND key = ?`)
    .get(chatId, key) as ChatMemory;
}

export function listMemories(db: AppDatabase, chatId: string, limit = 30): ChatMemory[] {
  return db
    .prepare(
      `SELECT * FROM memories WHERE chat_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?`
    )
    .all(chatId, limit) as ChatMemory[];
}

export function deleteMemory(db: AppDatabase, chatId: string, rawKey: string): boolean {
  const key = normalizeMemoryKey(rawKey);
  if (!key) return false;
  const result = db
    .prepare(`DELETE FROM memories WHERE chat_id = ? AND key = ?`)
    .run(chatId, key);
  return result.changes > 0;
}
