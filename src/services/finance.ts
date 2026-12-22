import type { GoogleGenAI } from '@google/genai';
import type { AppDatabase } from '../db/index.js';
import { getSummaryByDateRange } from '../db/transactions.js';
import { formatIDR } from '../utils/date.js';

export function formatFinanceReport(
  db: AppDatabase,
  chatId: string,
  periodLabel: string,
  startDate: string,
  endDate: string,
  includeTransactions = true
): string {
  const summary = getSummaryByDateRange(db, chatId, startDate, endDate);
  const lines: string[] = [
    `*💰 Laporan Keuangan — ${periodLabel}*`,
    `Periode: ${startDate === endDate ? startDate : `${startDate} s/d ${endDate}`}`,
    '',
    `• Pemasukan: *${formatIDR(summary.totalIncome)}*`,
    `• Pengeluaran: *${formatIDR(summary.totalExpense)}*`,
    `• Selisih: *${summary.balance >= 0 ? '+' : '-'}${formatIDR(Math.abs(summary.balance))}*`,
  ];

  if (summary.transactionCount === 0) {
    lines.push('', '_Belum ada transaksi pada periode ini._');
    return lines.join('\n');
  }

  if (summary.byCategory.length > 0) {
    lines.push('', '*Ringkasan per Kategori*');
    for (const cat of summary.byCategory.slice(0, 10)) {
      const prefix = cat.type === 'income' ? '↗️' : '↘️';
      lines.push(`${prefix} ${cat.category}: ${formatIDR(cat.total)} (${cat.count}x)`);
    }
  }

  if (includeTransactions) {
    lines.push('', '*Daftar Transaksi*');
    const shown = summary.transactions.slice(-20);
    for (const tx of shown) {
      const sign = tx.type === 'income' ? '+' : '-';
      const who = tx.sender_name ? ` _(${tx.sender_name})_` : '';
      lines.push(
        `#${tx.id} [${tx.occurred_date}] ${sign}${formatIDR(tx.amount)} — ${tx.description} (${tx.category})${who}`
      );
    }
    if (summary.transactions.length > shown.length) {
      lines.push(`_...dan ${summary.transactions.length - shown.length} transaksi lainnya._`);
    }
  }

  return lines.join('\n');
}

export async function buildDailyReport(
  db: AppDatabase,
  chatId: string,
  todayDate: string,
  ai?: GoogleGenAI,
  model?: string
): Promise<string> {
  const report = formatFinanceReport(db, chatId, 'Harian', todayDate, todayDate, true);
  const summary = getSummaryByDateRange(db, chatId, todayDate, todayDate);

  if (!ai || !model || summary.transactionCount === 0) {
    return report;
  }

  try {
    const prompt = [
      'Berikan 1-2 kalimat insight atau saran singkat yang ramah dalam bahasa Indonesia untuk laporan keuangan harian ini.',
      'Jangan ulangi daftar transaksi, cukup beri komentar/evaluasi singkat. Tanpa markdown heading.',
      `Data: Pemasukan=${summary.totalIncome}, Pengeluaran=${summary.totalExpense}, Selisih=${summary.balance}, Kategori=${JSON.stringify(summary.byCategory)}`,
    ].join('\n');

    const response = await ai.models.generateContent({
      model,
      contents: prompt,
    });
    const note = response.text?.trim();
    if (note) {
      return `${report}\n\n*Catatan AI:* ${note}`;
    }
  } catch (err) {
    console.warn('[finance] Gemini insight skipped:', err);
  }

  return report;
}
