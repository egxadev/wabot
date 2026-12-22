import type { AppDatabase } from './index.js';
import { ensureChatSubscriptionRow } from './chats.js';
import { advanceRecurrenceDate, daysBetween, type Recurrence } from '../utils/date.js';

export type BillStatus = 'pending' | 'paid';

export interface Bill {
  id: number;
  chat_id: string;
  name: string;
  amount: number | null;
  due_date: string;
  recurrence: Recurrence;
  remind_days_before: number;
  status: BillStatus;
  last_reminded_date: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface AddBillInput {
  chat_id: string;
  name: string;
  amount?: number | null;
  due_date: string;
  recurrence?: Recurrence;
  remind_days_before?: number;
  notes?: string | null;
}

export function addBill(db: AppDatabase, input: AddBillInput): Bill {
  const now = new Date().toISOString();
  ensureChatSubscriptionRow(db, input.chat_id);
  const result = db
    .prepare(
      `INSERT INTO bills
        (chat_id, name, amount, due_date, recurrence, remind_days_before, status, last_reminded_date, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?)`
    )
    .run(
      input.chat_id,
      input.name.trim(),
      input.amount ?? null,
      input.due_date,
      input.recurrence ?? 'none',
      input.remind_days_before ?? 3,
      input.notes ?? null,
      now,
      now
    );

  return db
    .prepare(`SELECT * FROM bills WHERE id = ?`)
    .get(Number(result.lastInsertRowid)) as Bill;
}

export function listBills(
  db: AppDatabase,
  chatId: string,
  status?: BillStatus | 'all'
): Bill[] {
  if (!status || status === 'all') {
    return db
      .prepare(
        `SELECT * FROM bills WHERE chat_id = ? ORDER BY status ASC, due_date ASC, id ASC`
      )
      .all(chatId) as Bill[];
  }
  return db
    .prepare(
      `SELECT * FROM bills WHERE chat_id = ? AND status = ? ORDER BY due_date ASC, id ASC`
    )
    .all(chatId, status) as Bill[];
}

export function getBillById(db: AppDatabase, chatId: string, id: number): Bill | undefined {
  return db
    .prepare(`SELECT * FROM bills WHERE id = ? AND chat_id = ?`)
    .get(id, chatId) as Bill | undefined;
}

export function getPendingBillsDue(
  db: AppDatabase,
  chatId: string,
  todayDate: string
): Bill[] {
  const pending = db
    .prepare(
      `SELECT * FROM bills
       WHERE chat_id = ? AND status = 'pending' AND (last_reminded_date IS NULL OR last_reminded_date != ?)
       ORDER BY due_date ASC, id ASC`
    )
    .all(chatId, todayDate) as Bill[];

  return pending.filter((bill) => {
    const diff = daysBetween(todayDate, bill.due_date);
    return diff < 0 || diff === 0 || diff === 1 || diff === bill.remind_days_before;
  });
}

export function markBillReminded(
  db: AppDatabase,
  chatId: string,
  billIds: number[],
  todayDate: string
): void {
  if (billIds.length === 0) return;
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `UPDATE bills SET last_reminded_date = ?, updated_at = ? WHERE id = ? AND chat_id = ?`
  );
  const tx = db.transaction((ids: number[]) => {
    for (const id of ids) {
      stmt.run(todayDate, now, id, chatId);
    }
  });
  tx(billIds);
}

export function markBillPaid(
  db: AppDatabase,
  chatId: string,
  id: number
): { bill: Bill; nextDueDate: string | null } | null {
  const existing = getBillById(db, chatId, id);
  if (!existing) return null;

  const now = new Date().toISOString();

  if (existing.recurrence !== 'none') {
    const nextDueDate = advanceRecurrenceDate(existing.due_date, existing.recurrence);
    db.prepare(
      `UPDATE bills
       SET due_date = ?, status = 'pending', last_reminded_date = NULL, updated_at = ?
       WHERE id = ? AND chat_id = ?`
    ).run(nextDueDate, now, id, chatId);
    const updated = getBillById(db, chatId, id)!;
    return { bill: updated, nextDueDate };
  }

  db.prepare(
    `UPDATE bills SET status = 'paid', updated_at = ? WHERE id = ? AND chat_id = ?`
  ).run(now, id, chatId);
  const updated = getBillById(db, chatId, id)!;
  return { bill: updated, nextDueDate: null };
}

export function deleteBill(db: AppDatabase, chatId: string, id: number): boolean {
  const result = db
    .prepare(`DELETE FROM bills WHERE id = ? AND chat_id = ?`)
    .run(id, chatId);
  return result.changes > 0;
}
