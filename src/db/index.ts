import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';

export type AppDatabase = Database.Database;

export function initDatabase(dbPath: string): AppDatabase {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_subscriptions (
      chat_id TEXT PRIMARY KEY,
      btc_enabled INTEGER NOT NULL DEFAULT 0,
      finance_report_enabled INTEGER NOT NULL DEFAULT 0,
      bill_reminder_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      sender_jid TEXT,
      sender_name TEXT,
      type TEXT NOT NULL CHECK(type IN ('income', 'expense')),
      amount REAL NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      occurred_date TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_transactions_chat_date
      ON transactions (chat_id, occurred_date);

    CREATE TABLE IF NOT EXISTS bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      name TEXT NOT NULL,
      amount REAL,
      due_date TEXT NOT NULL,
      recurrence TEXT NOT NULL DEFAULT 'none' CHECK(recurrence IN ('none', 'weekly', 'monthly', 'yearly')),
      remind_days_before INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'paid')),
      last_reminded_date TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bills_chat_status_due
      ON bills (chat_id, status, due_date);

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      wa_message_id TEXT,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
      sender_name TEXT,
      content TEXT NOT NULL,
      is_broadcast INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_chat_id
      ON messages (chat_id, id);
    CREATE INDEX IF NOT EXISTS idx_messages_wa_id
      ON messages (wa_message_id);

    CREATE TABLE IF NOT EXISTS processed_webhooks (
      wa_message_id TEXT PRIMARY KEY,
      processed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(chat_id, key)
    );
    CREATE INDEX IF NOT EXISTS idx_memories_chat_id
      ON memories (chat_id);

    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      message TEXT NOT NULL,
      remind_at TEXT NOT NULL,
      recurrence TEXT NOT NULL DEFAULT 'none' CHECK(recurrence IN ('none', 'daily', 'weekly', 'monthly')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'done')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reminders_status_time
      ON reminders (status, remind_at);
    CREATE INDEX IF NOT EXISTS idx_reminders_chat_status
      ON reminders (chat_id, status, remind_at);

    CREATE TABLE IF NOT EXISTS price_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('above', 'below')),
      target_price REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'triggered')),
      created_at TEXT NOT NULL,
      triggered_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_price_alerts_status_symbol
      ON price_alerts (status, symbol);
    CREATE INDEX IF NOT EXISTS idx_price_alerts_chat_status
      ON price_alerts (chat_id, status);

    CREATE TABLE IF NOT EXISTS group_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_group_logs_chat_created
      ON group_logs (chat_id, created_at);
  `);

  // Idempotent migration for existing databases created before is_broadcast existed
  const msgColumns = db
    .prepare(`PRAGMA table_info(messages)`)
    .all() as Array<{ name: string }>;
  if (!msgColumns.some((col) => col.name === 'is_broadcast')) {
    db.exec(`ALTER TABLE messages ADD COLUMN is_broadcast INTEGER NOT NULL DEFAULT 0`);
  }

  return db;
}
