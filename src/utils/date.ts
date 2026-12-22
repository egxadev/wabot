export type Recurrence = 'none' | 'weekly' | 'monthly' | 'yearly';
export type ReminderRecurrence = 'none' | 'daily' | 'weekly' | 'monthly';

export function getTodayDate(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number.parseInt(parts.find((p) => p.type === type)?.value ?? '0', 10);

  const hour = get('hour') === 24 ? 0 : get('hour');
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    hour,
    get('minute'),
    get('second')
  );
  // Ignore sub-second drift in date.getTime()
  const baseMs = Math.floor(date.getTime() / 1000) * 1000;
  return asUtc - baseMs;
}

export function localDateTimeToUtcIso(localStr: string, timeZone: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
    localStr.trim()
  );
  if (!match) {
    throw new Error(`Format tanggal & waktu harus YYYY-MM-DD HH:mm (diterima: ${localStr})`);
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = match[6] ? Number.parseInt(match[6], 10) : 0;

  const guessMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset1 = getTimeZoneOffsetMs(new Date(guessMs), timeZone);
  const offset2 = getTimeZoneOffsetMs(new Date(guessMs - offset1), timeZone);
  return new Date(guessMs - offset2).toISOString();
}

export function formatUtcIsoToLocal(utcIso: string, timeZone: string): string {
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return utcIso;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}`;
}

export function advanceReminderUtcIso(
  utcIso: string,
  recurrence: ReminderRecurrence,
  timeZone: string
): string | null {
  if (recurrence === 'none') return null;
  const localStr = formatUtcIsoToLocal(utcIso, timeZone);
  const [datePart, timePart] = localStr.split(' ');
  let nextDate: string;
  if (recurrence === 'daily') {
    nextDate = addDays(datePart, 1);
  } else if (recurrence === 'weekly') {
    nextDate = addDays(datePart, 7);
  } else {
    nextDate = advanceRecurrenceDate(datePart, 'monthly');
  }
  return localDateTimeToUtcIso(`${nextDate} ${timePart}`, timeZone);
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

export type PeriodPreset = 'today' | 'week' | 'month' | 'all';

export interface ResolvedPeriodRange {
  preset: PeriodPreset;
  startDate?: string;
  endDate?: string;
  label: string;
  fileSlug: string;
}

export function resolvePeriodRange(
  rawPeriod: string | undefined,
  today: string,
  defaultPreset: PeriodPreset = 'today'
): ResolvedPeriodRange {
  const norm = (rawPeriod ?? '').trim().toLowerCase();
  let preset: PeriodPreset = defaultPreset;

  if (norm === 'hari' || norm === 'today' || norm === 'harian') {
    preset = 'today';
  } else if (norm === 'minggu' || norm === 'week' || norm === 'mingguan') {
    preset = 'week';
  } else if (norm === 'bulan' || norm === 'month' || norm === 'bulanan') {
    preset = 'month';
  } else if (norm === 'semua' || norm === 'all') {
    preset = 'all';
  }

  switch (preset) {
    case 'today':
      return {
        preset: 'today',
        startDate: today,
        endDate: today,
        label: 'Hari Ini',
        fileSlug: today,
      };
    case 'week':
      return {
        preset: 'week',
        startDate: addDays(today, -6),
        endDate: today,
        label: '7 Hari Terakhir',
        fileSlug: `7hari-${today}`,
      };
    case 'month':
      return {
        preset: 'month',
        startDate: getMonthStart(today),
        endDate: today,
        label: 'Bulan Ini',
        fileSlug: today.slice(0, 7),
      };
    case 'all':
      return {
        preset: 'all',
        startDate: undefined,
        endDate: undefined,
        label: 'Semua Periode',
        fileSlug: `semua-${today}`,
      };
  }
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
