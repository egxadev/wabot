import type { ScheduledMessage } from '../db/scheduled-messages.js';
import { formatUtcIsoToLocal } from '../utils/date.js';
import type { GowaClient } from '../whatsapp/client.js';
import { extractPhoneFromJid, normalizeJid } from '../whatsapp/signature.js';
import type { GowaContact } from '../whatsapp/types.js';

interface ResolvedContact {
  jid: string;
  phone: string;
  name: string;
}

const CONTACTS_CACHE_TTL_MS = 60_000;
const contactsCache = new WeakMap<
  GowaClient,
  { expiresAt: number; data: GowaContact[] }
>();

async function getCachedContacts(gowa: GowaClient): Promise<GowaContact[]> {
  const cached = contactsCache.get(gowa);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }
  const data = await gowa.getMyContacts();
  contactsCache.set(gowa, { expiresAt: Date.now() + CONTACTS_CACHE_TTL_MS, data });
  return data;
}

export function normalizeRecipientJid(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const norm = normalizeJid(trimmed);
  if (norm.endsWith('@s.whatsapp.net') || norm.endsWith('@g.us')) {
    return norm;
  }

  let digits = trimmed.replace(/\D/g, '');
  if (digits.startsWith('08')) {
    digits = `62${digits.slice(1)}`;
  }
  if (!/^\d{8,15}$/.test(digits)) {
    return null;
  }
  return `${digits}@s.whatsapp.net`;
}

export async function searchContacts(
  gowa: GowaClient,
  query: string,
  limit = 10
): Promise<ResolvedContact[]> {
  const rawContacts = await getCachedContacts(gowa);
  const q = query.trim().toLowerCase();
  const qDigits = query.replace(/\D/g, '');

  const results: ResolvedContact[] = [];
  const seen = new Set<string>();

  for (const c of rawContacts) {
    const normJid = normalizeJid(c.jid);
    if (!normJid || normJid === 'status@broadcast') continue;
    const phone = extractPhoneFromJid(normJid);
    const key = phone || normJid;
    if (seen.has(key)) continue;

    const name = (
      c.full_name ||
      c.name ||
      c.push_name ||
      c.first_name ||
      ''
    ).trim();
    const display = name || (phone ? `+${phone}` : normJid);

    const matchName = q.length > 0 && display.toLowerCase().includes(q);
    const matchPhone = qDigits.length >= 4 && phone.includes(qDigits);

    if (!q || matchName || matchPhone) {
      seen.add(key);
      results.push({
        jid: phone && !normJid.endsWith('@g.us') ? `${phone}@s.whatsapp.net` : normJid,
        phone,
        name: display,
      });
      if (results.length >= limit) break;
    }
  }

  return results;
}

export function formatContactsSearchResult(
  contacts: ResolvedContact[],
  query: string
): string {
  if (contacts.length === 0) {
    return `*📇 Pencarian Kontak: "${query}"*\n\n_Tidak ditemukan kontak yang cocok._`;
  }
  const lines = [`*📇 Kontak Ditemukan (${contacts.length})*`, ''];
  for (const c of contacts) {
    lines.push(`• *${c.name}* — \`${c.phone || c.jid}\``);
  }
  return lines.join('\n');
}

export function formatScheduledMessagesList(
  items: ScheduledMessage[],
  timeZone: string
): string {
  if (items.length === 0) {
    return '*📨 Pesan Terjadwal*\n\n_Belum ada pesan keluar yang dijadwalkan._\nContoh chat: _"Jadwalkan pesan ke Pak Budi besok jam 09:00: Pak, invoice sudah dikirim ya"_.';
  }
  const lines = ['*📨 Daftar Pesan Keluar Terjadwal*', ''];
  for (const item of items) {
    const localTime = formatUtcIsoToLocal(item.send_at, timeZone);
    const preview =
      item.message.length > 70 ? `${item.message.slice(0, 70)}...` : item.message;
    lines.push(
      `• #${item.id} → *${item.target_label}* (\`${item.target_jid}\`)\n  Jadwal: *${localTime}*\n  Isi: _"${preview}"_`
    );
  }
  lines.push('', 'Batalkan dengan `/jadwalpesan hapus <id>` atau lewat chat.');
  return lines.join('\n');
}
