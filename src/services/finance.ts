import type { GoogleGenAI } from '@google/genai';
import type { AppDatabase } from '../db/index.js';
import {
  getSummaryByDateRange,
  listTransactionsForExport,
  type Transaction,
} from '../db/transactions.js';
import { getSubscription, RESPONSE_STYLE_META } from '../db/chats.js';
import { listMemories } from '../db/memories.js';
import type { GowaClient } from '../whatsapp/client.js';
import { formatIDR, getMonthStart } from '../utils/date.js';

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
    const memories = listMemories(db, chatId, 15);
    const monthSummary = getSummaryByDateRange(
      db,
      chatId,
      getMonthStart(todayDate),
      todayDate
    );
    const memoryContext =
      memories.length > 0
        ? `Preferensi/Budget user: ${memories.map((m) => `${m.key}=${m.value}`).join('; ')}`
        : '';

    const styleRule =
      RESPONSE_STYLE_META[getSubscription(db, chatId).response_style].promptRule;
    const prompt = [
      'Berikan 1-2 kalimat insight atau komentar singkat dalam bahasa Indonesia untuk laporan keuangan harian ini.',
      styleRule,
      'Jika user menyimpan informasi budget di preferensi, cek apakah pengeluaran bulan ini mendekati atau melewati budget tersebut.',
      'Jangan ulangi daftar transaksi, cukup beri komentar/evaluasi singkat. Tanpa markdown heading.',
      `Data hari ini: Pemasukan=${summary.totalIncome}, Pengeluaran=${summary.totalExpense}, Selisih=${summary.balance}, Kategori=${JSON.stringify(summary.byCategory)}`,
      `Akumulasi bulan ini: Pemasukan=${monthSummary.totalIncome}, Pengeluaran=${monthSummary.totalExpense}, Kategori=${JSON.stringify(monthSummary.byCategory)}`,
      memoryContext,
    ]
      .filter(Boolean)
      .join('\n');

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

function escapeCsvField(value: string | number | null | undefined, sanitizeFormula = false): string {
  let str = value === null || value === undefined ? '' : String(value);
  if (sanitizeFormula && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateTransactionsCsv(transactions: Transaction[]): string {
  const header = 'ID,Tanggal,Tipe,Nominal,Kategori,Deskripsi,Pengirim';
  const rows = transactions.map((tx) =>
    [
      escapeCsvField(tx.id),
      escapeCsvField(tx.occurred_date),
      escapeCsvField(tx.type === 'income' ? 'Pemasukan' : 'Pengeluaran'),
      escapeCsvField(tx.amount),
      escapeCsvField(tx.category, true),
      escapeCsvField(tx.description, true),
      escapeCsvField(tx.sender_name ?? '', true),
    ].join(',')
  );
  return `\uFEFF${[header, ...rows].join('\r\n')}\r\n`;
}

export async function exportFinanceCsv(
  db: AppDatabase,
  gowa: GowaClient,
  params: {
    chatId: string;
    periodLabel: string;
    startDate?: string;
    endDate?: string;
    fileSlug: string;
  }
): Promise<{ count: number; filename: string; totalIncome: number; totalExpense: number }> {
  const transactions = listTransactionsForExport(db, params.chatId, {
    startDate: params.startDate,
    endDate: params.endDate,
  });

  if (transactions.length === 0) {
    return { count: 0, filename: '', totalIncome: 0, totalExpense: 0 };
  }

  let totalIncome = 0;
  let totalExpense = 0;
  for (const tx of transactions) {
    if (tx.type === 'income') totalIncome += tx.amount;
    else totalExpense += tx.amount;
  }

  const csv = generateTransactionsCsv(transactions);
  const filename = `laporan-keuangan-${params.fileSlug}.csv`;
  const balance = totalIncome - totalExpense;
  const caption = [
    `*📄 Export Laporan Keuangan — ${params.periodLabel}*`,
    `• Transaksi: ${transactions.length}`,
    `• Pemasukan: ${formatIDR(totalIncome)}`,
    `• Pengeluaran: ${formatIDR(totalExpense)}`,
    `• Selisih: ${balance >= 0 ? '+' : '-'}${formatIDR(Math.abs(balance))}`,
  ].join('\n');

  await gowa.sendFile({
    phone: params.chatId,
    filename,
    content: Buffer.from(csv, 'utf8'),
    mimeType: 'text/csv; charset=utf-8',
    caption,
  });

  return { count: transactions.length, filename, totalIncome, totalExpense };
}
