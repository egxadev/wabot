import type { AppDatabase } from './index.js';
import { advanceReminderUtcIso, type ReminderRecurrence } from '../utils/date.js';

export type ReminderStatus = 'pending' | 'done';

export interface Reminder {
  id: number;
  chat_id: string;
  message: string;
  remind_at: string; // UTC ISO-8601
  recurrence: ReminderRecurrence;
  status: ReminderStatus;
  created_at: string;
  updated_at: string;
}

export interface AddReminderInput {
  chat_id: string;
  message: string;
  remind_at: string;
  recurrence?: ReminderRecurrence;
}

export function addReminder(db: AppDatabase, input: AddReminderInput): Reminder {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO reminders (chat_id, message, remind_at, recurrence, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?)`
    )
    .run(
      input.chat_id,
      input.message.trim(),
      input.remind_at,
      input.recurrence ?? 'none',
      now,
      now
    );

  return db
    .prepare(`SELECT * FROM reminders WHERE id = ?`)
    .get(Number(result.lastInsertRowid)) as Reminder;
}

export function listReminders(
  db: AppDatabase,
  chatId: string,
  status: ReminderStatus | 'all' = 'pending'
): Reminder[] {
  if (status === 'all') {
    return db
      .prepare(
        `SELECT * FROM reminders WHERE chat_id = ? ORDER BY status ASC, remind_at ASC, id ASC LIMIT 50`
      )
      .all(chatId) as Reminder[];
  }
  return db
    .prepare(
      `SELECT * FROM reminders WHERE chat_id = ? AND status = ? ORDER BY remind_at ASC, id ASC LIMIT 50`
    )
    .all(chatId, status) as Reminder[];
}

export function getDueReminders(db: AppDatabase, nowUtcIso: string): Reminder[] {
  return db
    .prepare(
      `SELECT * FROM reminders
       WHERE status = 'pending' AND remind_at <= ?
       ORDER BY remind_at ASC, id ASC`
    )
    .all(nowUtcIso) as Reminder[];
}

export function computeNextReminderUtcIso(
  reminder: Reminder,
  timeZone: string,
  nowUtcIso: string
): string | null {
  if (reminder.recurrence === 'none') return null;
  let next = advanceReminderUtcIso(reminder.remind_at, reminder.recurrence, timeZone);
  // If server was offline for multiple cycles, advance until strictly in the future
  let safety = 0;
  while (next && next <= nowUtcIso && safety < 366) {
    next = advanceReminderUtcIso(next, reminder.recurrence, timeZone);
    safety += 1;
  }
  return next;
}

export function completeOrAdvanceReminder(
  db: AppDatabase,
  reminder: Reminder,
  timeZone: string,
  nowUtcIso: string
): { nextRemindAt: string | null } {
  const now = new Date().toISOString();
  const next = computeNextReminderUtcIso(reminder, timeZone, nowUtcIso);
  if (next) {
    db.prepare(
      `UPDATE reminders SET remind_at = ?, updated_at = ? WHERE id = ?`
    ).run(next, now, reminder.id);
    return { nextRemindAt: next };
  }

  db.prepare(
    `UPDATE reminders SET status = 'done', updated_at = ? WHERE id = ?`
  ).run(now, reminder.id);
  return { nextRemindAt: null };
}

export function deleteReminder(db: AppDatabase, chatId: string, id: number): boolean {
  const result = db
    .prepare(`DELETE FROM reminders WHERE id = ? AND chat_id = ?`)
    .run(id, chatId);
  return result.changes > 0;
}
