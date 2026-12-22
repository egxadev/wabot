import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initDatabase, type AppDatabase } from '../src/db/index.js';
import {
  addTransaction,
  deleteTransaction,
  getSummaryByDateRange,
} from '../src/db/transactions.js';
import {
  addBill,
  getPendingBillsDue,
  listBills,
  markBillPaid,
  markBillReminded,
} from '../src/db/bills.js';
import {
  ensureDefaultChat,
  listSubscribedChats,
  setSubscription,
} from '../src/db/chats.js';
import {
  getRecentMessages,
  isBotMessageId,
  isWebhookProcessed,
  markWebhookProcessed,
  pruneOldData,
  saveMessage,
} from '../src/db/messages.js';
import { parseIndonesianAmount } from '../src/utils/date.js';

describe('database layer', () => {
  let db: AppDatabase;
  const chatA = '628111@s.whatsapp.net';
  const chatB = '120363000@g.us';

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('isolates transactions per chat and computes summaries accurately', () => {
    const tx1 = addTransaction(db, {
      chat_id: chatA,
      type: 'income',
      amount: 5_000_000,
      category: 'Gaji',
      description: 'Gaji pokok',
      occurred_date: '2026-12-22',
    });
    addTransaction(db, {
      chat_id: chatA,
      type: 'expense',
      amount: 150_000,
      category: 'Makanan',
      description: 'Makan malam',
      occurred_date: '2026-12-22',
    });
    addTransaction(db, {
      chat_id: chatB,
      type: 'expense',
      amount: 999_000,
      category: 'Kas Grup',
      description: 'Beli galon',
      occurred_date: '2026-12-22',
    });

    const summaryA = getSummaryByDateRange(db, chatA, '2026-12-01', '2026-12-31');
    expect(summaryA.totalIncome).toBe(5_000_000);
    expect(summaryA.totalExpense).toBe(150_000);
    expect(summaryA.balance).toBe(4_850_000);
    expect(summaryA.transactionCount).toBe(2);

    const summaryB = getSummaryByDateRange(db, chatB, '2026-12-01', '2026-12-31');
    expect(summaryB.totalExpense).toBe(999_000);
    expect(summaryB.transactionCount).toBe(1);

    // Deleting chatA's tx from chatB must fail
    expect(deleteTransaction(db, chatB, tx1.id)).toBe(false);
    expect(deleteTransaction(db, chatA, tx1.id)).toBe(true);
  });

  it('detects due bill reminders without duplicating on the same day', () => {
    const overdue = addBill(db, {
      chat_id: chatA,
      name: 'Listrik',
      amount: 300_000,
      due_date: '2026-12-20',
      remind_days_before: 3,
    });
    const dueToday = addBill(db, {
      chat_id: chatA,
      name: 'Internet',
      amount: 350_000,
      due_date: '2026-12-22',
      remind_days_before: 3,
    });
    const dueTomorrow = addBill(db, {
      chat_id: chatA,
      name: 'Air PDAM',
      amount: 100_000,
      due_date: '2026-12-23',
      remind_days_before: 3,
    });
    const dueIn3 = addBill(db, {
      chat_id: chatA,
      name: 'BPJS',
      amount: 150_000,
      due_date: '2026-12-25',
      remind_days_before: 3,
    });
    // Not due yet (H-10)
    addBill(db, {
      chat_id: chatA,
      name: 'Cicilan',
      amount: 1_000_000,
      due_date: '2027-01-01',
      remind_days_before: 3,
    });
    // Different chat should stay isolated
    addBill(db, {
      chat_id: chatB,
      name: 'WiFi Grup',
      due_date: '2026-12-22',
    });

    const due = getPendingBillsDue(db, chatA, '2026-12-22');
    expect(due.map((b) => b.id)).toEqual([
      overdue.id,
      dueToday.id,
      dueTomorrow.id,
      dueIn3.id,
    ]);

    markBillReminded(
      db,
      chatA,
      due.map((b) => b.id),
      '2026-12-22'
    );
    expect(getPendingBillsDue(db, chatA, '2026-12-22')).toEqual([]);
  });

  it('advances recurring monthly bills cleanly including end-of-month clamping', () => {
    const monthly = addBill(db, {
      chat_id: chatA,
      name: 'Sewa VPS',
      amount: 200_000,
      due_date: '2026-01-31',
      recurrence: 'monthly',
    });
    const paid = markBillPaid(db, chatA, monthly.id);
    expect(paid?.nextDueDate).toBe('2026-02-28');
    expect(paid?.bill.status).toBe('pending');
    expect(paid?.bill.due_date).toBe('2026-02-28');

    const oneTime = addBill(db, {
      chat_id: chatA,
      name: 'Servis motor',
      amount: 120_000,
      due_date: '2026-12-25',
      recurrence: 'none',
    });
    const paidOnce = markBillPaid(db, chatA, oneTime.id);
    expect(paidOnce?.nextDueDate).toBeNull();
    expect(paidOnce?.bill.status).toBe('paid');
    expect(listBills(db, chatA, 'pending').map((b) => b.id)).toEqual([monthly.id]);
  });

  it('manages chat subscriptions, message lookup, and webhook deduplication', () => {
    ensureDefaultChat(db, chatA);
    expect(listSubscribedChats(db, 'btc')).toEqual([chatA]);
    expect(listSubscribedChats(db, 'finance_report')).toEqual([chatA]);

    setSubscription(db, chatB, 'btc', true);
    expect(listSubscribedChats(db, 'btc').sort()).toEqual([chatA, chatB].sort());
    setSubscription(db, chatA, 'btc', false);
    expect(listSubscribedChats(db, 'btc')).toEqual([chatB]);

    expect(isWebhookProcessed(db, 'WH1')).toBe(false);
    markWebhookProcessed(db, 'WH1');
    expect(isWebhookProcessed(db, 'WH1')).toBe(true);

    saveMessage(db, {
      chat_id: chatA,
      wa_message_id: 'BOT123',
      role: 'assistant',
      content: 'Halo!',
    });
    expect(isBotMessageId(db, 'BOT123')).toBe(true);
    expect(isBotMessageId(db, 'UNKNOWN')).toBe(false);
  });

  it('parses Indonesian amount shorthand', () => {
    expect(parseIndonesianAmount('50k')).toBe(50_000);
    expect(parseIndonesianAmount('25rb')).toBe(25_000);
    expect(parseIndonesianAmount('1.5jt')).toBe(1_500_000);
    expect(parseIndonesianAmount('1,5juta')).toBe(1_500_000);
    expect(parseIndonesianAmount('Rp 75.000')).toBe(75_000);
    expect(parseIndonesianAmount('abc')).toBeNull();
  });

  it('auto-subscribes new chats to bill reminders when adding a bill without overriding opt-out', () => {
    const newChat = '120363999@g.us';
    addBill(db, {
      chat_id: newChat,
      name: 'Listrik Kantor',
      due_date: '2026-12-25',
    });
    expect(listSubscribedChats(db, 'bill_reminder')).toContain(newChat);

    // Explicitly opt out and add another bill -> should remain opted out
    setSubscription(db, newChat, 'bill_reminder', false);
    addBill(db, {
      chat_id: newChat,
      name: 'Air Kantor',
      due_date: '2026-12-26',
    });
    expect(listSubscribedChats(db, 'bill_reminder')).not.toContain(newChat);
  });

  it('excludes broadcast messages from chat history while keeping bot message ID lookup', () => {
    saveMessage(db, {
      chat_id: chatA,
      wa_message_id: 'U1',
      role: 'user',
      content: 'Halo bot',
    });
    saveMessage(db, {
      chat_id: chatA,
      wa_message_id: 'BTC1',
      role: 'assistant',
      content: 'Analisa BTC 3 jam...',
      is_broadcast: true,
    });
    saveMessage(db, {
      chat_id: chatA,
      wa_message_id: 'A1',
      role: 'assistant',
      content: 'Halo juga!',
    });

    const recent = getRecentMessages(db, chatA, 10);
    expect(recent.map((m) => m.wa_message_id)).toEqual(['U1', 'A1']);
    expect(isBotMessageId(db, 'BTC1')).toBe(true);
  });

  it('prunes expired webhooks and caps stored messages per chat', () => {
    const oldIso = '2026-12-01T00:00:00.000Z';
    const freshIso = '2026-12-21T00:00:00.000Z';
    db.prepare(`INSERT INTO processed_webhooks (wa_message_id, processed_at) VALUES (?, ?)`).run(
      'OLD1',
      oldIso
    );
    db.prepare(`INSERT INTO processed_webhooks (wa_message_id, processed_at) VALUES (?, ?)`).run(
      'FRESH1',
      freshIso
    );

    for (let i = 1; i <= 5; i++) {
      saveMessage(db, { chat_id: chatA, wa_message_id: `A${i}`, role: 'user', content: `m${i}` });
      saveMessage(db, { chat_id: chatB, wa_message_id: `B${i}`, role: 'user', content: `m${i}` });
    }

    const res = pruneOldData(db, {
      webhookMaxAgeDays: 7,
      maxMessagesPerChat: 2,
      now: new Date('2026-12-22T03:00:00.000Z'),
    });

    expect(res.deletedWebhooks).toBe(1);
    expect(res.deletedMessages).toBe(6);
    expect(isWebhookProcessed(db, 'OLD1')).toBe(false);
    expect(isWebhookProcessed(db, 'FRESH1')).toBe(true);
    expect(getRecentMessages(db, chatA, 10).map((m) => m.wa_message_id)).toEqual(['A4', 'A5']);
    expect(getRecentMessages(db, chatB, 10).map((m) => m.wa_message_id)).toEqual(['B4', 'B5']);
  });

  it('migrates legacy messages table missing is_broadcast idempotently', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'wa-bot-mig-'));
    const legacyPath = join(tmpDir, 'legacy.db');
    try {
      const raw = new Database(legacyPath);
      raw.exec(`
        CREATE TABLE messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chat_id TEXT NOT NULL,
          wa_message_id TEXT,
          role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
          sender_name TEXT,
          content TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO messages (chat_id, wa_message_id, role, sender_name, content, created_at)
        VALUES ('${chatA}', 'LEG1', 'user', 'User', 'pesan lama', '2026-12-20T00:00:00.000Z');
      `);
      raw.close();

      const migrated1 = initDatabase(legacyPath);
      const msgs = getRecentMessages(migrated1, chatA, 10);
      expect(msgs.map((m) => m.wa_message_id)).toEqual(['LEG1']);
      expect(msgs[0].is_broadcast).toBe(0);
      migrated1.close();

      // Second init should be a safe no-op
      const migrated2 = initDatabase(legacyPath);
      expect(getRecentMessages(migrated2, chatA, 10)).toHaveLength(1);
      migrated2.close();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
