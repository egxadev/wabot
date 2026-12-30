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
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('temp_store = MEMORY');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_subscriptions (
      chat_id TEXT PRIMARY KEY,
      btc_enabled INTEGER NOT NULL DEFAULT 0,
      finance_report_enabled INTEGER NOT NULL DEFAULT 0,
      bill_reminder_enabled INTEGER NOT NULL DEFAULT 1,
      threads_curator_enabled INTEGER NOT NULL DEFAULT 0,
      threads_mode TEXT NOT NULL DEFAULT 'off',
      response_style TEXT NOT NULL DEFAULT 'kasual',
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
    CREATE INDEX IF NOT EXISTS idx_processed_webhooks_at
      ON processed_webhooks (processed_at);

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

    CREATE TABLE IF NOT EXISTS message_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      user_wa_id TEXT,
      bot_wa_id TEXT,
      entity_type TEXT NOT NULL CHECK(entity_type IN ('transaction', 'bill', 'reminder', 'bill_reminder', 'fired_reminder', 'scheduled_message')),
      entity_id INTEGER NOT NULL,
      meta TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_message_actions_bot_wa
      ON message_actions (chat_id, bot_wa_id);
    CREATE INDEX IF NOT EXISTS idx_message_actions_user_wa
      ON message_actions (chat_id, user_wa_id);

    CREATE TABLE IF NOT EXISTS bot_replies (
      chat_id TEXT NOT NULL,
      user_wa_id TEXT NOT NULL,
      bot_wa_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (chat_id, user_wa_id)
    );

    CREATE TABLE IF NOT EXISTS polls (
      poll_wa_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('menu', 'approval', 'group_poll')),
      question TEXT NOT NULL,
      options_json TEXT NOT NULL,
      meta_json TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (chat_id, poll_wa_id)
    );
    CREATE INDEX IF NOT EXISTS idx_polls_chat_kind_created
      ON polls (chat_id, kind, created_at);

    CREATE TABLE IF NOT EXISTS poll_votes (
      chat_id TEXT NOT NULL,
      poll_wa_id TEXT NOT NULL,
      voter_jid TEXT NOT NULL,
      voter_name TEXT,
      selected_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (chat_id, poll_wa_id, voter_jid)
    );

    CREATE TABLE IF NOT EXISTS scheduled_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requester_chat_id TEXT NOT NULL,
      target_jid TEXT NOT NULL,
      target_label TEXT NOT NULL,
      message TEXT NOT NULL,
      send_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'cancelled')),
      created_at TEXT NOT NULL,
      sent_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_scheduled_messages_status_time
      ON scheduled_messages (status, send_at);
    CREATE INDEX IF NOT EXISTS idx_scheduled_messages_requester
      ON scheduled_messages (requester_chat_id, status, send_at);

    CREATE TABLE IF NOT EXISTS affiliate_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      name TEXT NOT NULL,
      niche TEXT NOT NULL DEFAULT 'Shopee',
      affiliate_url TEXT NOT NULL,
      selling_points TEXT NOT NULL,
      post_count INTEGER NOT NULL DEFAULT 0,
      last_curated_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_affiliate_products_chat
      ON affiliate_products (chat_id, id);

    CREATE TABLE IF NOT EXISTS thread_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      topic TEXT NOT NULL,
      posts_json TEXT NOT NULL,
      affiliate_product_id INTEGER,
      affiliate_reply_text TEXT,
      auto_link_min_views INTEGER NOT NULL DEFAULT 100,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'published', 'rejected')),
      awaiting_revision INTEGER NOT NULL DEFAULT 0,
      review_wa_id TEXT,
      root_thread_id TEXT,
      last_thread_id TEXT,
      permalink TEXT,
      affiliate_reply_thread_id TEXT,
      views INTEGER NOT NULL DEFAULT 0,
      likes INTEGER NOT NULL DEFAULT 0,
      replies_count INTEGER NOT NULL DEFAULT 0,
      reposts INTEGER NOT NULL DEFAULT 0,
      published_at TEXT,
      last_metrics_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_thread_posts_chat_status
      ON thread_posts (chat_id, status, id);
    CREATE INDEX IF NOT EXISTS idx_thread_posts_autolink
      ON thread_posts (status, affiliate_reply_thread_id);
  `);

  // Idempotent migration for existing databases created before response_style existed
  const subColumns = db
    .prepare(`PRAGMA table_info(chat_subscriptions)`)
    .all() as Array<{ name: string }>;
  if (!subColumns.some((col) => col.name === 'response_style')) {
    db.exec(
      `ALTER TABLE chat_subscriptions ADD COLUMN response_style TEXT NOT NULL DEFAULT 'kasual'`
    );
  }
  if (!subColumns.some((col) => col.name === 'threads_curator_enabled')) {
    db.exec(
      `ALTER TABLE chat_subscriptions ADD COLUMN threads_curator_enabled INTEGER NOT NULL DEFAULT 0`
    );
  }
  if (!subColumns.some((col) => col.name === 'threads_mode')) {
    db.exec(
      `ALTER TABLE chat_subscriptions ADD COLUMN threads_mode TEXT NOT NULL DEFAULT 'off'`
    );
  }

  const prodColumns = db
    .prepare(`PRAGMA table_info(affiliate_products)`)
    .all() as Array<{ name: string }>;
  if (!prodColumns.some((col) => col.name === 'post_count')) {
    db.exec(
      `ALTER TABLE affiliate_products ADD COLUMN post_count INTEGER NOT NULL DEFAULT 0`
    );
  }

  // Idempotent migration for existing databases created before is_broadcast existed
  const msgColumns = db
    .prepare(`PRAGMA table_info(messages)`)
    .all() as Array<{ name: string }>;
  if (!msgColumns.some((col) => col.name === 'is_broadcast')) {
    db.exec(`ALTER TABLE messages ADD COLUMN is_broadcast INTEGER NOT NULL DEFAULT 0`);
  }

  return db;
}
