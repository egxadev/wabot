import type { AppDatabase } from './index.js';

export type TransactionType = 'income' | 'expense';

export interface Transaction {
  id: number;
  chat_id: string;
  sender_jid: string | null;
  sender_name: string | null;
  type: TransactionType;
  amount: number;
  category: string;
  description: string;
  occurred_date: string;
  created_at: string;
}

export interface AddTransactionInput {
  chat_id: string;
  sender_jid?: string | null;
  sender_name?: string | null;
  type: TransactionType;
  amount: number;
  category: string;
  description: string;
  occurred_date: string;
}

export interface CategoryBreakdown {
  category: string;
  type: TransactionType;
  total: number;
  count: number;
}

export interface FinanceSummary {
  totalIncome: number;
  totalExpense: number;
  balance: number;
  transactionCount: number;
  byCategory: CategoryBreakdown[];
  transactions: Transaction[];
}

export function addTransaction(db: AppDatabase, input: AddTransactionInput): Transaction {
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO transactions
      (chat_id, sender_jid, sender_name, type, amount, category, description, occurred_date, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const result = stmt.run(
    input.chat_id,
    input.sender_jid ?? null,
    input.sender_name ?? null,
    input.type,
    input.amount,
    input.category.trim() || 'Lainnya',
    input.description.trim(),
    input.occurred_date,
    now
  );

  return db
    .prepare(`SELECT * FROM transactions WHERE id = ?`)
    .get(Number(result.lastInsertRowid)) as Transaction;
}

export function listTransactions(
  db: AppDatabase,
  chatId: string,
  options: { startDate?: string; endDate?: string; limit?: number } = {}
): Transaction[] {
  const clauses: string[] = ['chat_id = ?'];
  const params: Array<string | number> = [chatId];

  if (options.startDate) {
    clauses.push('occurred_date >= ?');
    params.push(options.startDate);
  }
  if (options.endDate) {
    clauses.push('occurred_date <= ?');
    params.push(options.endDate);
  }

  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  params.push(limit);

  return db
    .prepare(
      `SELECT * FROM transactions
       WHERE ${clauses.join(' AND ')}
       ORDER BY occurred_date DESC, id DESC
       LIMIT ?`
    )
    .all(...params) as Transaction[];
}

export function getSummaryByDateRange(
  db: AppDatabase,
  chatId: string,
  startDate: string,
  endDate: string
): FinanceSummary {
  const transactions = db
    .prepare(
      `SELECT * FROM transactions
       WHERE chat_id = ? AND occurred_date >= ? AND occurred_date <= ?
       ORDER BY occurred_date ASC, id ASC`
    )
    .all(chatId, startDate, endDate) as Transaction[];

  let totalIncome = 0;
  let totalExpense = 0;
  const catMap = new Map<string, CategoryBreakdown>();

  for (const tx of transactions) {
    if (tx.type === 'income') {
      totalIncome += tx.amount;
    } else {
      totalExpense += tx.amount;
    }
    const key = `${tx.type}:${tx.category}`;
    const existing = catMap.get(key);
    if (existing) {
      existing.total += tx.amount;
      existing.count += 1;
    } else {
      catMap.set(key, {
        category: tx.category,
        type: tx.type,
        total: tx.amount,
        count: 1,
      });
    }
  }

  const byCategory = Array.from(catMap.values()).sort((a, b) => b.total - a.total);

  return {
    totalIncome,
    totalExpense,
    balance: totalIncome - totalExpense,
    transactionCount: transactions.length,
    byCategory,
    transactions,
  };
}

export function listTransactionsForExport(
  db: AppDatabase,
  chatId: string,
  options: { startDate?: string; endDate?: string; limit?: number } = {}
): Transaction[] {
  const clauses: string[] = ['chat_id = ?'];
  const params: Array<string | number> = [chatId];

  if (options.startDate) {
    clauses.push('occurred_date >= ?');
    params.push(options.startDate);
  }
  if (options.endDate) {
    clauses.push('occurred_date <= ?');
    params.push(options.endDate);
  }

  const limit = Math.min(Math.max(options.limit ?? 5000, 1), 10000);
  params.push(limit);

  return db
    .prepare(
      `SELECT * FROM transactions
       WHERE ${clauses.join(' AND ')}
       ORDER BY occurred_date ASC, id ASC
       LIMIT ?`
    )
    .all(...params) as Transaction[];
}

export function deleteTransaction(db: AppDatabase, chatId: string, id: number): boolean {
  const result = db
    .prepare(`DELETE FROM transactions WHERE id = ? AND chat_id = ?`)
    .run(id, chatId);
  return result.changes > 0;
}

export function deleteTransactionsByRange(
  db: AppDatabase,
  chatId: string,
  options: { startDate?: string; endDate?: string } = {}
): number {
  const clauses: string[] = ['chat_id = ?'];
  const params: string[] = [chatId];

  if (options.startDate) {
    clauses.push('occurred_date >= ?');
    params.push(options.startDate);
  }
  if (options.endDate) {
    clauses.push('occurred_date <= ?');
    params.push(options.endDate);
  }

  return db
    .prepare(`DELETE FROM transactions WHERE ${clauses.join(' AND ')}`)
    .run(...params).changes;
}
