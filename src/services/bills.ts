import type { AppDatabase } from '../db/index.js';
import { getPendingBillsDue, type Bill } from '../db/bills.js';
import { daysBetween, formatIDR } from '../utils/date.js';

function formatDueBadge(dueDate: string, todayDate: string): string {
  const diff = daysBetween(todayDate, dueDate);
  if (diff < 0) return `⚠️ TERLAMBAT ${Math.abs(diff)} hari`;
  if (diff === 0) return '🔴 JATUH TEMPO HARI INI';
  if (diff === 1) return '🟠 Besok (H-1)';
  return `🟡 H-${diff}`;
}

function recurrenceLabel(rec: Bill['recurrence']): string {
  switch (rec) {
    case 'weekly':
      return 'mingguan';
    case 'monthly':
      return 'bulanan';
    case 'yearly':
      return 'tahunan';
    default:
      return 'sekali';
  }
}

export function formatBillsList(bills: Bill[], todayDate: string): string {
  if (bills.length === 0) {
    return '*🧾 Daftar Tagihan*\n\n_Tidak ada tagihan yang tercatat._';
  }

  const lines = ['*🧾 Daftar Tagihan*', ''];
  for (const bill of bills) {
    const amountText = bill.amount !== null ? formatIDR(bill.amount) : 'nominal belum diset';
    const statusText =
      bill.status === 'paid' ? '✅ Lunas' : formatDueBadge(bill.due_date, todayDate);
    lines.push(
      `#${bill.id} *${bill.name}* — ${amountText}\n   Jatuh tempo: ${bill.due_date} (${recurrenceLabel(bill.recurrence)}) • ${statusText}`
    );
    if (bill.notes) {
      lines.push(`   Catatan: _${bill.notes}_`);
    }
  }
  lines.push('', 'Ketik `/bayar <id>` untuk menandai tagihan sudah dibayar.');
  return lines.join('\n');
}

export function getDueRemindersForChat(
  db: AppDatabase,
  chatId: string,
  todayDate: string
): Bill[] {
  return getPendingBillsDue(db, chatId, todayDate);
}

export function formatBillReminderMessage(bills: Bill[], todayDate: string): string {
  const lines = ['*⏰ Pengingat Tagihan Pembayaran*', ''];
  for (const bill of bills) {
    const amountText = bill.amount !== null ? formatIDR(bill.amount) : 'nominal belum diset';
    const badge = formatDueBadge(bill.due_date, todayDate);
    lines.push(
      `• #${bill.id} *${bill.name}* (${amountText})\n  Jatuh tempo: ${bill.due_date} — ${badge}`
    );
  }
  lines.push(
    '',
    'Balas `/bayar <id>` atau bilang _"sudah bayar <nama tagihan>"_ setelah pembayaran selesai.'
  );
  return lines.join('\n');
}
