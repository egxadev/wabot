import type { AppDatabase } from '../db/index.js';
import type { GowaClient } from '../whatsapp/client.js';
import { extractPhoneFromJid, normalizeJid } from '../whatsapp/signature.js';
import type { GowaGroupParticipant } from '../whatsapp/types.js';

interface GroupMember {
  jid: string;
  phone: string;
  mentionTag: string;
  name: string;
  isAdmin: boolean;
}

const ROSTER_CACHE_TTL_MS = 60_000;
const rosterCache = new WeakMap<
  GowaClient,
  Map<string, { expiresAt: number; data: GowaGroupParticipant[] }>
>();

async function getCachedParticipants(
  gowa: GowaClient,
  groupId: string
): Promise<GowaGroupParticipant[]> {
  let byGroup = rosterCache.get(gowa);
  if (!byGroup) {
    byGroup = new Map();
    rosterCache.set(gowa, byGroup);
  }
  const hit = byGroup.get(groupId);
  if (hit && Date.now() < hit.expiresAt) {
    return hit.data;
  }
  const data = await gowa.getGroupParticipants(groupId);
  byGroup.set(groupId, { expiresAt: Date.now() + ROSTER_CACHE_TTL_MS, data });
  return data;
}

export async function fetchGroupRoster(
  db: AppDatabase,
  gowa: GowaClient,
  groupId: string
): Promise<GroupMember[]> {
  const rawParticipants = await getCachedParticipants(gowa, groupId);

  // Build local fallback lookup from known transaction senders in this group
  const knownRows = db
    .prepare(
      `SELECT sender_jid, sender_name FROM transactions
       WHERE chat_id = ? AND sender_jid IS NOT NULL AND sender_name IS NOT NULL
       ORDER BY id DESC LIMIT 100`
    )
    .all(groupId) as Array<{ sender_jid: string; sender_name: string }>;

  const localNames = new Map<string, string>();
  for (const row of knownRows) {
    const phone = extractPhoneFromJid(row.sender_jid);
    if (phone && !localNames.has(phone)) {
      localNames.set(phone, row.sender_name);
    }
  }

  const members: GroupMember[] = [];
  const seen = new Set<string>();

  for (const p of rawParticipants) {
    const normJid = normalizeJid(p.jid);
    const phone = extractPhoneFromJid(p.phone_number || normJid);
    const key = phone || normJid;
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const resolvedName =
      p.display_name?.trim() ||
      p.push_name?.trim() ||
      (phone ? localNames.get(phone) : undefined) ||
      (phone ? `+${phone}` : normJid);

    members.push({
      jid: phone ? `${phone}@s.whatsapp.net` : normJid,
      phone,
      mentionTag: phone ? `@${phone}` : resolvedName,
      name: resolvedName,
      isAdmin: Boolean(p.is_admin || p.is_super_admin),
    });
  }

  return members.sort((a, b) => a.name.localeCompare(b.name, 'id'));
}

export function formatGroupRoster(members: GroupMember[]): string {
  if (members.length === 0) {
    return '*👥 Daftar Anggota Grup*\n\n_Tidak ada data anggota yang diterima dari GOWA._';
  }
  const lines = [`*👥 Daftar Anggota Grup (${members.length})*`, ''];
  for (const m of members) {
    const adminBadge = m.isAdmin ? ' _(Admin)_' : '';
    const phoneInfo = m.phone ? ` — \`${m.phone}\`` : '';
    lines.push(`• *${m.name}*${phoneInfo}${adminBadge}`);
  }
  lines.push(
    '',
    '_Tips: Kamu bisa minta AI untuk split bill atau men-tag anggota berdasarkan namanya._'
  );
  return lines.join('\n');
}
