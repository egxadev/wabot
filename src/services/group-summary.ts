import type { GoogleGenAI } from '@google/genai';
import type { AppDatabase } from '../db/index.js';
import { getRecentGroupLogs } from '../db/group-logs.js';
import { formatUtcIsoToLocal } from '../utils/date.js';

export async function summarizeGroupChat(
  db: AppDatabase,
  ai: GoogleGenAI,
  model: string,
  chatId: string,
  hours: number,
  timeZone: string
): Promise<string> {
  const clampedHours = Math.min(Math.max(Math.round(hours || 24), 1), 168);
  const sinceIso = new Date(Date.now() - clampedHours * 60 * 60 * 1000).toISOString();
  const logs = getRecentGroupLogs(db, chatId, { sinceIso, limit: 200 });

  if (logs.length === 0) {
    return `*📝 Rangkuman Grup (${clampedHours} jam terakhir)*\n\n_Belum ada obrolan grup yang tercatat pada periode ini._`;
  }

  const transcript = logs
    .map((entry) => {
      const time = formatUtcIsoToLocal(entry.created_at, timeZone).slice(11, 16);
      return `[${time}] ${entry.sender_name}: ${entry.content}`;
    })
    .join('\n');

  const prompt = [
    `Buat rangkuman singkat obrolan grup WhatsApp dalam ${clampedHours} jam terakhir (${logs.length} pesan) dalam bahasa Indonesia.`,
    'Gunakan format WhatsApp (*bold*, _italic_, bullet •). Jangan gunakan heading # atau tabel markdown. Gunakan emoticon seperlunya saja.',
    'Struktur:',
    '1. *📝 Rangkuman Grup* (sebutkan rentang jam & jumlah pesan)',
    '2. *Topik Utama* (maksimal 5 poin padat)',
    '3. *Keputusan / Kesepakatan* (jika ada)',
    '4. *Action Items / Tindak Lanjut* (sebutkan nama jika jelas, lewati jika tidak ada)',
    '',
    'Transkrip obrolan:',
    transcript,
  ].join('\n');

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
  });

  const text = response.text?.trim();
  return (
    text ||
    `*📝 Rangkuman Grup (${clampedHours} jam terakhir)*\n\nTercatat ${logs.length} pesan, namun gagal meringkas secara otomatis.`
  );
}
