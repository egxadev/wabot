export type Recurrence = 'none' | 'weekly' | 'monthly' | 'yearly';

export function getTodayDate(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function getCurrentHour(timeZone: string, now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '0';
  const hour = Number.parseInt(hourStr, 10);
  return hour === 24 ? 0 : hour;
}

export function getCurrentDateTimeString(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone,
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(now);
}

function parseIsoDate(dateStr: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid ISO date: ${dateStr}`);
  }
  return {
    year: Number.parseInt(match[1], 10),
    month: Number.parseInt(match[2], 10),
    day: Number.parseInt(match[3], 10),
  };
}

function formatIsoDate(year: number, month: number, day: number): string {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDays(dateStr: string, days: number): string {
  const { year, month, day } = parseIsoDate(dateStr);
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return formatIsoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function daysBetween(fromDate: string, toDate: string): number {
  const from = parseIsoDate(fromDate);
  const to = parseIsoDate(toDate);
  const msFrom = Date.UTC(from.year, from.month - 1, from.day);
  const msTo = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((msTo - msFrom) / (24 * 60 * 60 * 1000));
}

export function advanceRecurrenceDate(dueDate: string, recurrence: Recurrence): string {
  if (recurrence === 'none') {
    return dueDate;
  }
  if (recurrence === 'weekly') {
    return addDays(dueDate, 7);
  }
  const { year, month, day } = parseIsoDate(dueDate);
  if (recurrence === 'monthly') {
    const nextMonthTotal = month; // 0-indexed next month is current 1-indexed month
    const targetYear = year + Math.floor(nextMonthTotal / 12);
    const targetMonth = (nextMonthTotal % 12) + 1;
    const clampedDay = Math.min(day, daysInMonth(targetYear, targetMonth));
    return formatIsoDate(targetYear, targetMonth, clampedDay);
  }
  // yearly
  const targetYear = year + 1;
  const clampedDay = Math.min(day, daysInMonth(targetYear, month));
  return formatIsoDate(targetYear, month, clampedDay);
}

export function getMonthStart(dateStr: string): string {
  const { year, month } = parseIsoDate(dateStr);
  return formatIsoDate(year, month, 1);
}

export function formatIDR(amount: number): string {
  return `Rp ${Math.round(amount).toLocaleString('id-ID')}`;
}

export function formatUSD(amount: number): string {
  return `$${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function parseIndonesianAmount(raw: string): number | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^rp\.?\s*/i, '')
    .replace(/\s+/g, '');

  const match = /^([\d.,]+)(rb|ribu|k|jt|juta)?$/.exec(cleaned);
  if (!match) return null;

  let numPart = match[1];
  const suffix = match[2];

  if (suffix) {
    // Shorthand like 1.5jt, 1,5jt, 50k
    numPart = numPart.replace(',', '.');
    const parsed = Number.parseFloat(numPart);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    const multiplier = suffix === 'jt' || suffix === 'juta' ? 1_000_000 : 1_000;
    return Math.round(parsed * multiplier);
  }

  // Plain number like 50.000, 50,000, or 50000
  if (numPart.includes('.') && numPart.includes(',')) {
    numPart = numPart.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(numPart)) {
    numPart = numPart.replace(/\./g, '');
  } else if (/^\d{1,3}(,\d{3})+$/.test(numPart)) {
    numPart = numPart.replace(/,/g, '');
  } else {
    numPart = numPart.replace(',', '.');
  }

  const value = Number.parseFloat(numPart);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}
