import type { GoogleGenAI } from '@google/genai';
import { getCurrentDateTimeString } from '../utils/date.js';

interface SearchSource {
  title: string;
  uri: string;
}

interface WebSearchResult {
  answer: string;
  sources: SearchSource[];
}

export function extractGroundingSources(response: unknown): SearchSource[] {
  const res = response as {
    candidates?: Array<{
      groundingMetadata?: {
        groundingChunks?: Array<{
          web?: { uri?: string; title?: string };
        }>;
      };
    }>;
  };

  const chunks = res.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seen = new Set<string>();
  const sources: SearchSource[] = [];

  for (const chunk of chunks) {
    const uri = chunk.web?.uri?.trim();
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({
      title: chunk.web?.title?.trim() || uri,
      uri,
    });
    if (sources.length >= 4) break;
  }

  return sources;
}

export async function searchWebWithGemini(
  ai: GoogleGenAI,
  model: string,
  query: string,
  timeZone: string
): Promise<WebSearchResult> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    throw new Error('Pertanyaan pencarian tidak boleh kosong.');
  }

  const prompt = [
    `Waktu saat ini: ${getCurrentDateTimeString(timeZone)} (${timeZone}).`,
    'Jawab pertanyaan berikut menggunakan informasi terbaru dari Google Search dalam bahasa Indonesia yang ringkas, faktual, minim emoticon (seperlunya saja), dan format WhatsApp (*bold*, _italic_, bullet •, tanpa heading # atau tabel markdown).',
    `Pertanyaan: ${cleanQuery}`,
  ].join('\n');

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
    },
  });

  const answer =
    response.text?.trim() ||
    'Maaf, tidak ditemukan informasi yang relevan saat ini.';
  const sources = extractGroundingSources(response);

  return { answer, sources };
}

export function formatWebSearchReply(result: WebSearchResult): string {
  const lines = [result.answer];
  if (result.sources.length > 0) {
    lines.push('', '*Sumber:*');
    for (const src of result.sources) {
      lines.push(`• ${src.title}: ${src.uri}`);
    }
  }
  return lines.join('\n');
}
