import type { GoogleGenAI, Part } from '@google/genai';
import type { AppConfig } from '../config.js';
import { getSubscription, listThreadsScheduledChats } from '../db/chats.js';
import type { AppDatabase } from '../db/index.js';
import { listMemories } from '../db/memories.js';
import { saveMessage } from '../db/messages.js';
import {
  addAffiliateProduct,
  createThreadDraft,
  getAffiliateProductById,
  getThreadPostById,
  listAffiliateProducts,
  listPublishedPostsPendingAutoLink,
  listThreadPosts,
  listTopPerformingPosts,
  markAffiliateProductCurated,
  markThreadAffiliateReplyPosted,
  markThreadPostPublished,
  markThreadPostRejected,
  pickNextAffiliateProductForCuration,
  setThreadDraftAwaitingRevision,
  setThreadDraftReviewWaId,
  updateThreadDraftContent,
  updateThreadPostMetrics,
  type AffiliateProduct,
  type ThreadPost,
} from '../db/threads.js';
import { getCurrentDateTimeString } from '../utils/date.js';
import { startTypingSession, type GowaClient } from '../whatsapp/client.js';
import { resolveChatPresenceTarget } from '../whatsapp/signature.js';
import type {
  GowaMessagePayload,
  InteractiveButton,
  SendInteractiveRequest,
} from '../whatsapp/types.js';

export const MAX_THREADS_POST_LENGTH = 500;
export const THREADS_BUTTON_PREFIX = 'threads:';

const THREADS_API_TIMEOUT_MS = 20_000;

const SHOPEE_URL_REGEX =
  /https?:\/\/(?:s\.shopee\.co\.id|(?:id\.)?shp\.ee|(?:www\.)?shopee\.co\.id)\/[^\s<>")\]}]+/i;
const ANY_URL_REGEX = /https?:\/\/[^\s<>")\]}]+/i;

const SHOPEE_HOOK_ANGLES = [
  'MULAI DARI MASALAH RELATABLE: Buka dengan keluhan/masalah sehari-hari yang sering dialami orang, lalu ceritakan bagaimana barang ini membereskan masalah itu secara praktis.',
  'REVIEW JUJUR PEMAKAIAN: Ceritakan pengalaman pakai secara kasual (sebut kelebihan yang paling terasa + 1 ekspektasi realistis supaya pembaca percaya dan tidak terkesan iklan).',
  'BEFORE VS AFTER UPGRADE KECIL: Bandingkan bedanya aktivitas harian sebelum vs sesudah pakai barang ini.',
  'TIPS ANTI SALAH BELI: Bagikan 2-3 poin singkat cara memilih produk kategori ini agar tidak rugi/zonk, lalu jadikan produk ini contoh pilihan yang aman.',
  'RACUN BUDGET WORTH IT: Fokus pada nilai fungsi dibanding harganya ("awalnya kira gimmick, ternyata kepakai terus tiap hari").',
];

export interface ThreadsPostInsights {
  views: number;
  likes: number;
  replies: number;
  reposts: number;
}

interface ThreadsClientOptions {
  userId: string;
  accessToken: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
}

export function extractShopeeUrl(text: string): string | null {
  const match = SHOPEE_URL_REGEX.exec(text);
  return match ? match[0].replace(/[.,;!?]+$/, '') : null;
}

export function extractAnyUrl(text: string): string | null {
  const match = ANY_URL_REGEX.exec(text);
  return match ? match[0].replace(/[.,;!?]+$/, '') : null;
}

export function splitThreadsText(
  text: string,
  maxLen = MAX_THREADS_POST_LENGTH
): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;

  while (remaining.length > maxLen) {
    const window = remaining.slice(0, maxLen);
    let splitAt = window.lastIndexOf('\n\n');
    if (splitAt < Math.floor(maxLen * 0.4)) splitAt = window.lastIndexOf('\n');
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = window.lastIndexOf('. ');
      if (splitAt > 0) splitAt += 1;
    }
    if (splitAt < Math.floor(maxLen * 0.4)) splitAt = window.lastIndexOf(' ');
    if (splitAt <= 0) splitAt = maxLen;

    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

export function enforceThreadsCharLimit(
  posts: string[],
  maxLen = MAX_THREADS_POST_LENGTH
): string[] {
  const result: string[] = [];
  for (const post of posts) {
    result.push(...splitThreadsText(post, maxLen));
  }
  return result;
}

export class ThreadsClient {
  private readonly userId: string;
  private readonly accessToken: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly retryDelayMs: number;

  constructor(options: ThreadsClientOptions) {
    this.userId = options.userId.trim();
    this.accessToken = options.accessToken.trim().replace(/^Bearer\s+/i, '');
    this.baseUrl = (options.baseUrl ?? 'https://graph.threads.net/v1.0').replace(
      /\/+$/,
      ''
    );
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.retryDelayMs = options.retryDelayMs ?? 1200;
  }

  isConfigured(): boolean {
    return Boolean(this.userId && this.accessToken);
  }

  private ensureConfigured(): void {
    if (!this.isConfigured()) {
      throw new Error(
        'THREADS_USER_ID dan THREADS_ACCESS_TOKEN belum diisi di .env.'
      );
    }
  }

  private authHeaders(json = false): Record<string, string> {
    return {
      Authorization: `Bearer ${this.accessToken}`,
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    };
  }

  async createAndPublishText(params: {
    text: string;
    replyToId?: string;
  }): Promise<{ id: string }> {
    this.ensureConfigured();
    const trimmed = params.text.trim();
    if (!trimmed) throw new Error('Teks post Threads tidak boleh kosong.');
    if (trimmed.length > MAX_THREADS_POST_LENGTH) {
      throw new Error(
        `Teks post melebihi ${MAX_THREADS_POST_LENGTH} karakter (${trimmed.length}).`
      );
    }

    const createUrl = `${this.baseUrl}/${encodeURIComponent(this.userId)}/threads`;
    const createRes = await this.fetchImpl(createUrl, {
      method: 'POST',
      headers: this.authHeaders(true),
      signal: AbortSignal.timeout(THREADS_API_TIMEOUT_MS),
      body: JSON.stringify({
        media_type: 'TEXT',
        text: trimmed,
        ...(params.replyToId ? { reply_to_id: params.replyToId } : {}),
      }),
    });

    if (!createRes.ok) {
      const errText = await createRes.text().catch(() => '');
      throw new Error(
        `Threads create container gagal (${createRes.status}): ${errText}`
      );
    }

    const creationId = ((await createRes.json()) as { id?: string }).id?.trim();
    if (!creationId) {
      throw new Error('Threads API tidak mengembalikan creation_id.');
    }

    const publishUrl = `${this.baseUrl}/${encodeURIComponent(this.userId)}/threads_publish`;
    const attemptPublish = () =>
      this.fetchImpl(publishUrl, {
        method: 'POST',
        headers: this.authHeaders(true),
        signal: AbortSignal.timeout(THREADS_API_TIMEOUT_MS),
        body: JSON.stringify({ creation_id: creationId }),
      });

    let pubRes = await attemptPublish();
    if (!pubRes.ok) {
      if (this.retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
      }
      pubRes = await attemptPublish();
    }

    if (!pubRes.ok) {
      const errText = await pubRes.text().catch(() => '');
      throw new Error(`Threads publish gagal (${pubRes.status}): ${errText}`);
    }

    const publishedId = ((await pubRes.json()) as { id?: string }).id?.trim();
    if (!publishedId) {
      throw new Error('Threads API tidak mengembalikan ID post.');
    }

    return { id: publishedId };
  }

  async getPermalink(threadMediaId: string): Promise<string | null> {
    this.ensureConfigured();
    try {
      const url = `${this.baseUrl}/${encodeURIComponent(threadMediaId)}?fields=id,permalink`;
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: this.authHeaders(false),
        signal: AbortSignal.timeout(THREADS_API_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      return ((await res.json()) as { permalink?: string }).permalink?.trim() || null;
    } catch {
      return null;
    }
  }

  async publishChain(posts: string[]): Promise<{
    rootThreadId: string;
    lastThreadId: string;
    publishedIds: string[];
    permalink: string | null;
  }> {
    this.ensureConfigured();
    const normalized = enforceThreadsCharLimit(posts);
    if (normalized.length === 0) {
      throw new Error('Utas kosong, tidak ada teks untuk dipublish.');
    }

    const publishedIds: string[] = [];
    let prevId: string | undefined;

    for (const text of normalized) {
      const published = await this.createAndPublishText({
        text,
        replyToId: prevId,
      });
      publishedIds.push(published.id);
      prevId = published.id;
    }

    const rootThreadId = publishedIds[0];
    return {
      rootThreadId,
      lastThreadId: publishedIds[publishedIds.length - 1],
      publishedIds,
      permalink: await this.getPermalink(rootThreadId),
    };
  }

  async getInsights(threadMediaId: string): Promise<ThreadsPostInsights> {
    this.ensureConfigured();
    const url = `${this.baseUrl}/${encodeURIComponent(threadMediaId)}/insights?metric=views,likes,replies,reposts`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.authHeaders(false),
      signal: AbortSignal.timeout(THREADS_API_TIMEOUT_MS),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Threads getInsights gagal (${res.status}): ${errText}`);
    }

    const json = (await res.json()) as {
      data?: Array<{
        name?: string;
        values?: Array<{ value?: number }>;
        total_value?: { value?: number };
      }>;
    };

    const metrics: ThreadsPostInsights = {
      views: 0,
      likes: 0,
      replies: 0,
      reposts: 0,
    };

    for (const item of json.data ?? []) {
      const val = Number(item.total_value?.value ?? item.values?.[0]?.value ?? 0);
      const safe = Number.isFinite(val) ? val : 0;
      if (item.name === 'views') metrics.views = safe;
      else if (item.name === 'likes') metrics.likes = safe;
      else if (item.name === 'replies') metrics.replies = safe;
      else if (item.name === 'reposts') metrics.reposts = safe;
    }

    return metrics;
  }
}

export function createThreadsClientFromConfig(
  config: AppConfig,
  fetchImpl?: typeof fetch
): ThreadsClient {
  return new ThreadsClient({
    userId: config.threadsUserId ?? '',
    accessToken: config.threadsAccessToken ?? '',
    baseUrl: config.threadsApiBaseUrl ?? 'https://graph.threads.net/v1.0',
    fetchImpl,
  });
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;

  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stripUrlsFromMainPosts(posts: string[], bannedUrl?: string): string[] {
  return posts
    .map((p) => {
      let cleaned = bannedUrl ? p.replaceAll(bannedUrl, '') : p;
      cleaned = cleaned.replace(SHOPEE_URL_REGEX, '').replace(/\s+\n/g, '\n').trim();
      return cleaned;
    })
    .filter(Boolean);
}

function ensureAffiliateUrlInReply(
  replyText: string | null | undefined,
  product: AffiliateProduct | undefined
): string | null {
  if (!product) return replyText?.trim() || null;
  const base =
    replyText?.trim() ||
    `Buat yang nyari link belinya (${product.name}), langsung cek di sini ya:`;
  if (base.includes(product.affiliate_url)) {
    return splitThreadsText(base, MAX_THREADS_POST_LENGTH)[0] ?? base;
  }
  const maxPrefixLen = MAX_THREADS_POST_LENGTH - product.affiliate_url.length - 2;
  const trimmedBase =
    base.length > maxPrefixLen ? `${base.slice(0, maxPrefixLen - 3)}...` : base;
  return `${trimmedBase}\n${product.affiliate_url}`;
}

export async function saveProductFromFreeText(
  deps: { db: AppDatabase; ai: GoogleGenAI; model: string },
  params: {
    chatId: string;
    rawText: string;
    media?: { dataBase64: string; mimeType: string };
  }
): Promise<AffiliateProduct> {
  const { db, ai, model } = deps;
  const trimmed = params.rawText.trim();

  // Fast path: classic pipe format "Nama | Niche | URL | Info" (zero AI call!)
  if (trimmed.includes('|') && !params.media) {
    const parts = trimmed.split('|').map((s) => s.trim());
    if (parts.length >= 3) {
      const urlIdx = parts.findIndex((p) => /^https?:\/\//i.test(p));
      if (urlIdx >= 1) {
        const name = parts[0];
        const niche = urlIdx >= 2 ? parts[1] : 'Shopee';
        const affiliateUrl = parts[urlIdx];
        const sellingPoints = parts.slice(urlIdx + 1).join(' | ') || name;
        return addAffiliateProduct(db, {
          chat_id: params.chatId,
          name,
          niche,
          affiliate_url: affiliateUrl,
          selling_points: sellingPoints,
        });
      }
    }
  }

  const url = extractShopeeUrl(trimmed) ?? extractAnyUrl(trimmed);
  if (!url) {
    throw new Error(
      'Link produk tidak ditemukan. Sertakan URL Shopee (misal https://s.shopee.co.id/xxx).'
    );
  }

  const textWithoutUrl = trimmed.replace(url, '').trim();
  // If user gave short clean text without needing image analysis, only invoke Gemini when helpful
  const parts: Part[] = [];
  if (params.media) {
    parts.push({
      inlineData: {
        mimeType: params.media.mimeType,
        data: params.media.dataBase64,
      },
    });
  }
  parts.push({
    text: [
      'Ekstrak data produk Shopee Affiliate dari teks/gambar berikut.',
      `Teks input: "${textWithoutUrl || '(lihat gambar / tebak dari konteks)'}"`,
      'Balas HANYA JSON valid: {"name": "Nama produk ringkas", "niche": "Kategori singkat", "selling_points": "Keunggulan utama, fungsi, & harga jika terlihat"}',
    ].join('\n'),
  });

  let name = textWithoutUrl.slice(0, 60) || 'Produk Shopee Pilihan';
  let niche = 'Shopee';
  let sellingPoints = textWithoutUrl || 'Produk rekomendasi Shopee';

  try {
    const res = await ai.models.generateContent({
      model,
      contents: [{ role: 'user', parts }],
      config: { responseMimeType: 'application/json' },
    });
    const parsed = extractJsonObject(res.text?.trim() ?? '');
    if (typeof parsed?.name === 'string' && parsed.name.trim()) {
      name = parsed.name.trim();
    }
    if (typeof parsed?.niche === 'string' && parsed.niche.trim()) {
      niche = parsed.niche.trim();
    }
    if (
      typeof parsed?.selling_points === 'string' &&
      parsed.selling_points.trim()
    ) {
      sellingPoints = parsed.selling_points.trim();
    }
  } catch {
    // Fallback to raw text extraction if AI extraction fails
  }

  return addAffiliateProduct(db, {
    chat_id: params.chatId,
    name,
    niche,
    affiliate_url: url,
    selling_points: sellingPoints,
  });
}

export async function ingestShopeeLinkAndCreateDraft(
  deps: {
    db: AppDatabase;
    ai: GoogleGenAI;
    model: string;
    timeZone: string;
    autoLinkMinViews?: number;
  },
  params: {
    chatId: string;
    rawText: string;
    shopeeUrl: string;
    media?: { dataBase64: string; mimeType: string };
  }
): Promise<{ product: AffiliateProduct; draft: ThreadPost }> {
  const { db, ai, model } = deps;
  const textWithoutUrl = params.rawText.replace(params.shopeeUrl, '').trim();
  const memories = listMemories(db, params.chatId, 10);

  const parts: Part[] = [];
  if (params.media) {
    parts.push({
      inlineData: {
        mimeType: params.media.mimeType,
        data: params.media.dataBase64,
      },
    });
  }
  parts.push({
    text: [
      'Kamu adalah kreator konten "Racun Shopee" di Threads Indonesia yang santai, jujur, dan konversinya tinggi.',
      'Dari info produk/screenshot berikut, lakukan 2 hal sekaligus: ekstrak info produk & tulis konten Threads siap tayang.',
      `Catatan/teks share produk: "${textWithoutUrl || '(ekstrak dari screenshot produk)'}"`,
      ...(memories.length > 0
        ? [
            'Gaya/niche akun dari memori:',
            ...memories.map((m) => `- ${m.key}: ${m.value}`),
          ]
        : []),
      '',
      'Aturan penulisan konten Threads:',
      '1. Tulis 1 atau maksimal 2 utas pendek (masing-masing <= 420 karakter) gaya cerita/racun jujur manusia asli di Threads.',
      '2. DILARANG menaruh link/URL di dalam "posts", dan hindari kalimat iklan kaku ("Dapatkan segera!", "Solusi terbaik Anda!").',
      '3. Tulis "affiliate_reply" singkat & kasual (<= 220 karakter, TANPA mengarang URL) untuk mengantar link beli Shopee di kolom komentar.',
      '',
      'Balas HANYA JSON valid:',
      '{',
      '  "name": "Nama produk bersih & singkat",',
      '  "niche": "Kategori produk",',
      '  "selling_points": "Ringkasan fungsi, keunggulan, & harga jika ada",',
      '  "topic": "Judul singkat sudut pandang post",',
      '  "posts": ["Utas utama memancing penasaran/relatable tanpa link", "Opsional utas ke-2 detail singkat"],',
      '  "affiliate_reply": "Spill link belinya di sini ya biar nggak salah toko:"',
      '}',
    ].join('\n'),
  });

  const res = await ai.models.generateContent({
    model,
    contents: [{ role: 'user', parts }],
    config: { responseMimeType: 'application/json' },
  });

  const parsed = extractJsonObject(res.text?.trim() ?? '');
  const rawPosts = Array.isArray(parsed?.posts)
    ? parsed.posts.map((p) => String(p).trim()).filter(Boolean)
    : [];
  if (rawPosts.length === 0) {
    throw new Error('Gagal menyusun draf konten dari link Shopee tersebut.');
  }

  const product = addAffiliateProduct(db, {
    chat_id: params.chatId,
    name:
      (typeof parsed?.name === 'string' && parsed.name.trim()) ||
      textWithoutUrl.slice(0, 50) ||
      'Produk Shopee',
    niche:
      (typeof parsed?.niche === 'string' && parsed.niche.trim()) || 'Shopee',
    affiliate_url: params.shopeeUrl,
    selling_points:
      (typeof parsed?.selling_points === 'string' &&
        parsed.selling_points.trim()) ||
      textWithoutUrl ||
      'Rekomendasi produk Shopee',
  });

  markAffiliateProductCurated(db, product.id);

  const cleanPosts = enforceThreadsCharLimit(
    stripUrlsFromMainPosts(rawPosts, product.affiliate_url)
  );
  const affiliateReply = ensureAffiliateUrlInReply(
    typeof parsed?.affiliate_reply === 'string' ? parsed.affiliate_reply : null,
    product
  );
  const topic =
    (typeof parsed?.topic === 'string' && parsed.topic.trim()) || product.name;

  const draft = createThreadDraft(db, {
    chat_id: params.chatId,
    topic,
    posts: cleanPosts,
    affiliate_product_id: product.id,
    affiliate_reply_text: affiliateReply,
    auto_link_min_views: deps.autoLinkMinViews ?? 50,
  });

  return { product, draft };
}

export async function generateAndStoreCuratedDraft(
  deps: {
    db: AppDatabase;
    ai: GoogleGenAI;
    model: string;
    timeZone: string;
    autoLinkMinViews?: number;
  },
  params: {
    chatId: string;
    topic?: string;
    productId?: number;
  }
): Promise<ThreadPost> {
  const { db, ai, model, timeZone } = deps;
  const products = listAffiliateProducts(db, params.chatId);
  const explicitProduct =
    typeof params.productId === 'number'
      ? getAffiliateProductById(db, params.chatId, params.productId)
      : undefined;
  const rotatedProduct =
    !explicitProduct && !params.topic?.trim()
      ? pickNextAffiliateProductForCuration(db, params.chatId)
      : undefined;
  const targetProduct = explicitProduct ?? rotatedProduct;

  const angleRule =
    SHOPEE_HOOK_ANGLES[(targetProduct?.post_count ?? 0) % SHOPEE_HOOK_ANGLES.length];
  const topPosts = listTopPerformingPosts(db, params.chatId, 3).filter(
    (p) => p.views > 0 || p.likes > 0
  );
  const memories = listMemories(db, params.chatId, 12);

  const productCatalogLines =
    products.length > 0
      ? products.map(
          (p) =>
            `- ID=${p.id} | Nama="${p.name}" | Kategori="${p.niche}" | Info: ${p.selling_points}`
        )
      : ['(Belum ada stok produk Shopee tersimpan)'];

  const performanceHint =
    topPosts.length > 0
      ? [
          'Contoh hook terbaik akun ini sebelumnya:',
          ...topPosts.map(
            (p) =>
              `- (${p.views} views) "${(p.posts[0] ?? '').replace(/\s+/g, ' ').slice(0, 110)}"`
          ),
        ]
      : [];

  const topicInstruction = params.topic?.trim()
    ? `Topik/arahan khusus: "${params.topic.trim()}". Cocokkan dengan ID produk di katalog bila relevan.`
    : targetProduct
      ? `Produk giliran sekarang: ID=${targetProduct.id} ("${targetProduct.name}" — ${targetProduct.selling_points}).\nSudut pandang wajib kali ini: ${angleRule}`
      : 'Buat 1 post tips/rekomendasi produk harian yang relatable di Threads Indonesia.';

  const prompt = [
    `Waktu: ${getCurrentDateTimeString(timeZone)} (${timeZone}).`,
    'Kamu adalah kreator konten "Racun Shopee Affiliate" di Threads Indonesia.',
    'Aturan wajib:',
    '1. Buat 1 atau maksimal 2 utas pendek & padat (masing-masing <= 420 karakter), gaya ngobrol manusia asli di Threads (bukan bahasa brosur/iklan kaku).',
    '2. Utas utama ("posts") WAJIB BERSIH TANPA URL/LINK agar jangkauan organik maksimal.',
    '3. Jika memakai produk katalog, tulis "affiliate_reply" singkat & natural (<= 220 karakter, TANPA mengarang URL; sistem otomatis menempelkan link Shopee aslinya).',
    '',
    topicInstruction,
    '',
    'Stok Produk Affiliate:',
    ...productCatalogLines,
    ...performanceHint,
    ...(memories.length > 0
      ? ['Memori gaya akun:', ...memories.map((m) => `- ${m.key}: ${m.value}`)]
      : []),
    '',
    'Balas HANYA JSON valid:',
    '{',
    '  "topic": "Judul singkat konten",',
    '  "posts": ["Utas 1 hook tajam tanpa link", "Opsional utas 2 singkat tanpa link"],',
    '  "selected_product_id": 1,',
    '  "affiliate_reply": "Kalimat singkat pengantar link Shopee atau null"',
    '}',
  ].join('\n');

  let rawText = '';
  if (params.topic?.trim() && !targetProduct) {
    try {
      const grounded = await ai.models.generateContent({
        model,
        contents: prompt,
        config: { tools: [{ googleSearch: {} }] },
      });
      rawText = grounded.text?.trim() ?? '';
    } catch (err) {
      console.warn(
        '[threads] googleSearch grounding failed, falling back to standard JSON generation:',
        err
      );
    }
  }

  if (!rawText) {
    const res = await ai.models.generateContent({
      model,
      contents: prompt,
      config: { responseMimeType: 'application/json' },
    });
    rawText = res.text?.trim() ?? '';
  }

  const parsed = extractJsonObject(rawText);

  let chosenProduct = targetProduct;
  if (parsed && typeof parsed.selected_product_id === 'number') {
    const byAi = getAffiliateProductById(
      db,
      params.chatId,
      parsed.selected_product_id
    );
    if (byAi) chosenProduct = byAi;
  } else if (parsed && parsed.selected_product_id === null && !explicitProduct) {
    chosenProduct = undefined;
  }

  const rawPosts = Array.isArray(parsed?.posts)
    ? parsed.posts.map((p) => String(p).trim()).filter(Boolean)
    : rawText
      ? splitThreadsText(rawText.replace(/```[\s\S]*?```/g, '').trim(), 450).slice(
          0,
          2
        )
      : [];

  if (rawPosts.length === 0) {
    throw new Error('AI gagal menghasilkan draf konten Threads. Coba ulangi.');
  }

  const cleanPosts = enforceThreadsCharLimit(
    stripUrlsFromMainPosts(rawPosts, chosenProduct?.affiliate_url)
  );
  const affiliateReply = ensureAffiliateUrlInReply(
    typeof parsed?.affiliate_reply === 'string' ? parsed.affiliate_reply : null,
    chosenProduct
  );
  const resolvedTopic =
    (typeof parsed?.topic === 'string' && parsed.topic.trim()) ||
    params.topic?.trim() ||
    (chosenProduct ? chosenProduct.name : 'Kurasi Threads');

  if (chosenProduct) {
    markAffiliateProductCurated(db, chosenProduct.id);
  }

  return createThreadDraft(db, {
    chat_id: params.chatId,
    topic: resolvedTopic,
    posts: cleanPosts,
    affiliate_product_id: chosenProduct?.id ?? null,
    affiliate_reply_text: affiliateReply,
    auto_link_min_views: deps.autoLinkMinViews ?? 50,
  });
}

export async function reviseAndStoreDraft(
  deps: { db: AppDatabase; ai: GoogleGenAI; model: string },
  params: { chatId: string; draftId: number; instruction: string }
): Promise<ThreadPost> {
  const { db, ai, model } = deps;
  const draft = getThreadPostById(db, params.chatId, params.draftId);
  if (!draft || draft.status !== 'draft') {
    throw new Error(`Draft #${params.draftId} tidak ditemukan atau sudah diproses.`);
  }

  const product = draft.affiliate_product_id
    ? getAffiliateProductById(db, params.chatId, draft.affiliate_product_id)
    : undefined;

  const prompt = [
    'Revisi draf konten Threads Shopee Affiliate berikut sesuai instruksi user.',
    '- Setiap item di "posts" WAJIB <= 430 karakter dan TANPA URL/link.',
    '- Buat tetap natural, tidak kaku, dan "affiliate_reply" tanpa mengarang URL baru.',
    `Topik saat ini: ${draft.topic}`,
    `Utas saat ini: ${JSON.stringify(draft.posts)}`,
    `Pengantar link saat ini: ${JSON.stringify(draft.affiliate_reply_text)}`,
    `Instruksi revisi: "${params.instruction.trim()}"`,
    'Balas HANYA JSON valid: {"topic": "...", "posts": ["..."], "affiliate_reply": "..."}',
  ].join('\n');

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: { responseMimeType: 'application/json' },
  });

  const parsed = extractJsonObject(response.text?.trim() ?? '');
  const rawPosts = Array.isArray(parsed?.posts)
    ? parsed.posts.map((p) => String(p).trim()).filter(Boolean)
    : [];
  if (rawPosts.length === 0) {
    throw new Error('Gagal memproses hasil revisi AI.');
  }

  const cleanPosts = enforceThreadsCharLimit(
    stripUrlsFromMainPosts(rawPosts, product?.affiliate_url)
  );
  const affiliateReply =
    product || draft.affiliate_reply_text
      ? ensureAffiliateUrlInReply(
          typeof parsed?.affiliate_reply === 'string'
            ? parsed.affiliate_reply
            : draft.affiliate_reply_text,
          product
        )
      : null;

  const updated = updateThreadDraftContent(db, params.chatId, draft.id, {
    topic:
      typeof parsed?.topic === 'string' && parsed.topic.trim()
        ? parsed.topic.trim()
        : draft.topic,
    posts: cleanPosts,
    affiliate_reply_text: affiliateReply,
  });

  if (!updated) throw new Error(`Draft #${draft.id} gagal diperbarui.`);
  return updated;
}

async function sendInteractiveWithFallback(
  db: AppDatabase,
  gowa: GowaClient,
  req: SendInteractiveRequest,
  fallbackText: string
): Promise<string | undefined> {
  let sentId: string | undefined;
  let storedContent = req.body;
  try {
    const sent = await gowa.sendInteractive(req);
    sentId = sent.messageId;
  } catch (err) {
    console.warn(
      `[threads] sendInteractive failed for ${req.phone}, falling back to text:`,
      err
    );
    const sent = await gowa.sendMessage({
      phone: req.phone,
      message: fallbackText,
    });
    sentId = sent.messageId;
    storedContent = fallbackText;
  }

  saveMessage(db, {
    chat_id: req.phone,
    wa_message_id: sentId ?? null,
    role: 'assistant',
    sender_name: 'Assistant',
    content: storedContent,
    is_broadcast: true,
  });
  return sentId;
}

export function formatDraftPreviewBody(
  draft: ThreadPost,
  product?: AffiliateProduct
): string {
  const lines: string[] = [];
  if (product) {
    lines.push(`🛍️ *Produk:* ${product.name}`);
  } else {
    lines.push(`*Topik:* ${draft.topic}`);
  }
  lines.push('');

  draft.posts.forEach((post, idx) => {
    const label =
      draft.posts.length > 1
        ? `*Utas ${idx + 1}/${draft.posts.length}* _(${post.length}/500)_`
        : `*Post Utama* _(${post.length}/500)_`;
    lines.push(label, post, '');
  });

  if (draft.affiliate_reply_text) {
    const modeNote =
      draft.auto_link_min_views > 0
        ? `auto-reply saat ≥${draft.auto_link_min_views} views / maks 30 mnt`
        : 'langsung di-reply';
    lines.push(`🔗 *Reply Link Shopee* _(${modeNote})_:`, draft.affiliate_reply_text);
  }

  return lines.join('\n').trim();
}

export async function sendDraftReviewInteractive(
  deps: { db: AppDatabase; gowa: GowaClient },
  chatId: string,
  draft: ThreadPost,
  headerLabel = `🧵 Draft Threads #${draft.id}`
): Promise<string | undefined> {
  const { db, gowa } = deps;
  const product = draft.affiliate_product_id
    ? getAffiliateProductById(db, chatId, draft.affiliate_product_id)
    : undefined;
  const body = `*${headerLabel}*\n\n${formatDraftPreviewBody(draft, product)}`;

  const approveId =
    draft.affiliate_reply_text && draft.auto_link_min_views > 0
      ? `threads:approve_auto:${draft.id}`
      : `threads:approve_now:${draft.id}`;

  const buttons: InteractiveButton[] = [
    {
      name: 'quick_reply',
      params: { display_text: '✅ Approve', id: approveId },
    },
    {
      name: 'quick_reply',
      params: { display_text: '✏️ Revisi', id: `threads:revise:${draft.id}` },
    },
    {
      name: 'quick_reply',
      params: { display_text: '❌ Reject', id: `threads:reject:${draft.id}` },
    },
  ];

  const fallbackText = `${body}\n\n_Manual:_ \`/threads approve ${draft.id}\` | \`/threads reject ${draft.id}\``;
  const sentId = await sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: chatId,
      body,
      footer: 'Approve = tayang ke Threads',
      buttons,
    },
    fallbackText
  );

  if (sentId) {
    setThreadDraftReviewWaId(db, chatId, draft.id, sentId);
  }
  return sentId;
}

export async function sendThreadsHubInteractive(
  deps: {
    db: AppDatabase;
    gowa: GowaClient;
    scheduleHours?: number[];
  },
  chatId: string
): Promise<string | undefined> {
  const { db, gowa } = deps;
  const drafts = listThreadPosts(db, chatId, { status: 'draft', limit: 5 });
  const published = listThreadPosts(db, chatId, { status: 'published', limit: 5 });
  const products = listAffiliateProducts(db, chatId);
  const sub = getSubscription(db, chatId);
  const hoursStr = (deps.scheduleHours ?? [8, 13, 20])
    .map((h) => `${String(h).padStart(2, '0')}:00`)
    .join(', ');

  const modeLabel =
    sub.threads_mode === 'auto'
      ? `🤖 *Full Auto-Post* (${hoursStr})`
      : sub.threads_mode === 'review'
        ? `📝 *Auto-Draft Review* (${hoursStr})`
        : '❌ *Nonaktif* (`/threads auto`)';

  const body = [
    '*🛍️ Shopee Affiliate → Threads Autopilot*',
    `• Stok produk Shopee: *${products.length} produk*`,
    `• Post sudah tayang: *${published.length}*${drafts.length > 0 ? ` _(pending: ${drafts.length})_` : ''}`,
    `• Jadwal otomatis: ${modeLabel}`,
    '',
    '_Tips cepat: Langsung paste link/share Shopee ke chat ini untuk otomatis simpan & buat post!_',
  ].join('\n');

  const buttons: InteractiveButton[] = [
    {
      name: 'quick_reply',
      params: {
        display_text: '🚀 Post Otomatis 1x',
        id: 'threads:menu:autopost',
      },
    },
    {
      name: 'quick_reply',
      params: {
        display_text: '✨ Buat Draft',
        id: 'threads:menu:curate',
      },
    },
    {
      name: 'quick_reply',
      params: {
        display_text: '📦 Stok Produk',
        id: 'threads:menu:affiliates',
      },
    },
  ];

  return sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: chatId,
      body,
      footer: 'Tap tombol aksi di bawah',
      buttons,
    },
    body
  );
}

export async function approveAndPublishDraft(
  deps: {
    db: AppDatabase;
    gowa: GowaClient;
    threads: ThreadsClient;
    maxWaitMinutes?: number;
  },
  params: {
    chatId: string;
    draftId: number;
    immediateAffiliateLink: boolean;
    headerPrefix?: string;
  }
): Promise<ThreadPost> {
  const { db, gowa, threads } = deps;
  const draft = getThreadPostById(db, params.chatId, params.draftId);
  if (!draft) throw new Error(`Draft #${params.draftId} tidak ditemukan.`);
  if (draft.status === 'published') {
    throw new Error(`Draft #${params.draftId} sudah dipublish sebelumnya.`);
  }
  if (draft.status === 'rejected') {
    throw new Error(`Draft #${params.draftId} sudah dibatalkan.`);
  }

  const chain = await threads.publishChain(draft.posts);

  let affiliateReplyThreadId: string | null = null;
  const shouldPostLinkNow =
    Boolean(draft.affiliate_reply_text) &&
    (params.immediateAffiliateLink || draft.auto_link_min_views <= 0);

  if (shouldPostLinkNow && draft.affiliate_reply_text) {
    const replyRes = await threads.createAndPublishText({
      text: draft.affiliate_reply_text,
      replyToId: chain.lastThreadId,
    });
    affiliateReplyThreadId = replyRes.id;
  }

  const published = markThreadPostPublished(db, params.chatId, draft.id, {
    rootThreadId: chain.rootThreadId,
    lastThreadId: chain.lastThreadId,
    permalink: chain.permalink,
    affiliateReplyThreadId,
  });

  if (!published) {
    throw new Error(`Gagal menyimpan status publish Draft #${draft.id}.`);
  }

  const maxWait = deps.maxWaitMinutes ?? 30;
  const linkStatus = !published.affiliate_reply_text
    ? '• Link Shopee: _Tidak ada_'
    : published.affiliate_reply_thread_id
      ? '• Link Shopee: ✅ *Sudah tayang di komentar*'
      : `• Link Shopee: ⏳ *Auto-reply saat ≥${published.auto_link_min_views} views / ${maxWait} menit*`;

  const title = params.headerPrefix ?? `✅ Tayang di Threads! (#${published.id})`;
  const bodyLines = [
    `*${title}*`,
    '',
    `*Konten:* ${published.topic}`,
    linkStatus,
  ];
  if (published.permalink) {
    bodyLines.push(`• Link Post: ${published.permalink}`);
  }
  const body = bodyLines.join('\n');

  const buttons: InteractiveButton[] = [
    {
      name: 'quick_reply',
      params: {
        display_text: '📊 Cek Insights',
        id: `threads:insights:${published.id}`,
      },
    },
  ];
  if (published.affiliate_reply_text && !published.affiliate_reply_thread_id) {
    buttons.push({
      name: 'quick_reply',
      params: {
        display_text: '💬 Kirim Link',
        id: `threads:post_link:${published.id}`,
      },
    });
  }
  buttons.push({
    name: 'quick_reply',
    params: {
      display_text: '✨ Buat Draft Lagi',
      id: 'threads:menu:curate',
    },
  });

  await sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: params.chatId,
      body,
      footer: 'Shopee Affiliate Autopilot',
      buttons,
    },
    body
  );

  return published;
}

export async function postPendingAffiliateLinkNow(
  deps: { db: AppDatabase; gowa: GowaClient; threads: ThreadsClient },
  chatId: string,
  postId: number
): Promise<void> {
  const { db, gowa, threads } = deps;
  const post = getThreadPostById(db, chatId, postId);
  if (!post || post.status !== 'published' || !post.root_thread_id) {
    throw new Error(`Post #${postId} belum tayang di Threads.`);
  }
  if (!post.affiliate_reply_text) {
    throw new Error(`Post #${postId} tidak memiliki link affiliate.`);
  }
  if (post.affiliate_reply_thread_id) {
    await gowa.sendMessage({
      phone: chatId,
      message: `ℹ️ Link Shopee untuk Post #${postId} sudah terkirim sebelumnya.`,
    });
    return;
  }

  const replyRes = await threads.createAndPublishText({
    text: post.affiliate_reply_text,
    replyToId: post.last_thread_id || post.root_thread_id,
  });
  markThreadAffiliateReplyPosted(db, post.id, replyRes.id);

  const linkLine = post.permalink ? `\n\n🔗 ${post.permalink}` : '';
  const body = `💬 *Link Shopee Terkirim di Komentar!* (#${post.id})\n\n${post.affiliate_reply_text}${linkLine}`;
  await sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: chatId,
      body,
      footer: 'Shopee Affiliate Autopilot',
      buttons: [
        {
          name: 'quick_reply',
          params: {
            display_text: '📊 Cek Insights',
            id: `threads:insights:${post.id}`,
          },
        },
      ],
    },
    body
  );
}

export async function sendPostInsightsInteractive(
  deps: { db: AppDatabase; gowa: GowaClient; threads: ThreadsClient },
  chatId: string,
  postId?: number
): Promise<void> {
  const { db, gowa, threads } = deps;
  const target =
    typeof postId === 'number'
      ? getThreadPostById(db, chatId, postId)
      : listThreadPosts(db, chatId, { status: 'published', limit: 1 })[0];

  if (!target || target.status !== 'published' || !target.root_thread_id) {
    await gowa.sendMessage({
      phone: chatId,
      message: 'Belum ada post Threads yang tayang untuk dicek insights-nya.',
    });
    return;
  }

  const metrics = await threads.getInsights(target.root_thread_id);
  updateThreadPostMetrics(db, target.id, metrics);

  const linkLine = !target.affiliate_reply_text
    ? '• Link Shopee: _Tidak ada_'
    : target.affiliate_reply_thread_id
      ? '• Link Shopee: ✅ *Sudah tayang*'
      : `• Link Shopee: ⏳ *Menunggu (${metrics.views}/${target.auto_link_min_views} views)*`;

  const bodyLines = [
    `*📊 Insights Post #${target.id}*`,
    `*Konten:* ${target.topic}`,
    `• 👀 Views: *${metrics.views.toLocaleString('id-ID')}*`,
    `• ❤️ Likes: *${metrics.likes.toLocaleString('id-ID')}*`,
    `• 💬 Replies: *${metrics.replies.toLocaleString('id-ID')}*`,
    `• 🔁 Reposts: *${metrics.reposts.toLocaleString('id-ID')}*`,
    linkLine,
  ];
  if (target.permalink) bodyLines.push(`• Link: ${target.permalink}`);
  const body = bodyLines.join('\n');

  const buttons: InteractiveButton[] = [
    {
      name: 'quick_reply',
      params: {
        display_text: '🔄 Refresh',
        id: `threads:insights:${target.id}`,
      },
    },
  ];
  if (target.affiliate_reply_text && !target.affiliate_reply_thread_id) {
    buttons.push({
      name: 'quick_reply',
      params: {
        display_text: '💬 Kirim Link',
        id: `threads:post_link:${target.id}`,
      },
    });
  }

  await sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: chatId,
      body,
      footer: 'Shopee Affiliate Autopilot',
      buttons,
    },
    body
  );
}

export function formatAffiliateProductsList(
  products: AffiliateProduct[]
): string {
  if (products.length === 0) {
    return [
      '*📦 Stok Produk Shopee Affiliate*',
      '',
      '_Belum ada produk tersimpan._',
      'Cukup *paste teks/link Shopee* (`https://s.shopee.co.id/...`) langsung ke chat ini, atau simpan banyak stok dengan:',
      '`/produk <nama & keunggulan> https://s.shopee.co.id/xxx`',
    ].join('\n');
  }

  const lines = [`*📦 Stok Produk Shopee Affiliate (${products.length})*`, ''];
  for (const p of products) {
    lines.push(
      `*#${p.id} — ${p.name}* _(diposting ${p.post_count ?? 0}x)_`,
      `• Info: ${p.selling_points}`,
      `• Link: ${p.affiliate_url}`,
      ''
    );
  }
  lines.push('_Hapus produk: `/produk hapus <id>`_');
  return lines.join('\n').trim();
}

export function formatPublishedThreadsSummary(posts: ThreadPost[]): string {
  if (posts.length === 0) {
    return '_Belum ada post Threads yang tayang dari chat ini._';
  }
  const lines = [`*📈 Post Threads Tayang Terbaru (${posts.length})*`, ''];
  for (const p of posts) {
    const linkBadge = !p.affiliate_reply_text
      ? 'tanpa link'
      : p.affiliate_reply_thread_id
        ? '✅ link tayang'
        : '⏳ antre link';
    lines.push(
      `• *#${p.id}* — ${p.topic}\n  👀 ${p.views} views | ❤️ ${p.likes} likes | 💬 ${p.replies_count} replies _(${linkBadge})_`
    );
  }
  return lines.join('\n');
}

export async function generateAndAutoPublish(deps: {
  db: AppDatabase;
  gowa: GowaClient;
  ai: GoogleGenAI;
  threads: ThreadsClient;
  model: string;
  timeZone: string;
  chatId: string;
  topic?: string;
  autoLinkMinViews?: number;
  maxWaitMinutes?: number;
  headerPrefix?: string;
}): Promise<ThreadPost> {
  const draft = await generateAndStoreCuratedDraft(
    {
      db: deps.db,
      ai: deps.ai,
      model: deps.model,
      timeZone: deps.timeZone,
      autoLinkMinViews: deps.autoLinkMinViews ?? 50,
    },
    { chatId: deps.chatId, topic: deps.topic }
  );

  return approveAndPublishDraft(
    {
      db: deps.db,
      gowa: deps.gowa,
      threads: deps.threads,
      maxWaitMinutes: deps.maxWaitMinutes ?? 30,
    },
    {
      chatId: deps.chatId,
      draftId: draft.id,
      immediateAffiliateLink: false,
      headerPrefix:
        deps.headerPrefix ?? `🤖 Autopilot Tayang di Threads! (#${draft.id})`,
    }
  );
}

export async function handleThreadsInteractiveSelection(
  deps: {
    db: AppDatabase;
    gowa: GowaClient;
    ai: GoogleGenAI;
    config: AppConfig;
    threads?: ThreadsClient;
  },
  payload: GowaMessagePayload,
  selectedId: string
): Promise<boolean> {
  if (!selectedId.startsWith(THREADS_BUTTON_PREFIX)) return false;

  const { db, gowa, ai, config } = deps;
  const chatId = (payload.chat_id ?? '').trim();
  if (!chatId) return true;
  if (config.allowedChats.length > 0 && !config.allowedChats.includes(chatId)) {
    return true;
  }

  const threads = deps.threads ?? createThreadsClientFromConfig(config);
  const [, action = '', arg = ''] = selectedId.split(':');

  const [, typing] = await Promise.all([
    gowa.markMessageAsRead(chatId, payload.id),
    startTypingSession(gowa, resolveChatPresenceTarget(payload)),
  ]);

  try {
    if (action === 'approve_auto' || action === 'approve_now') {
      await approveAndPublishDraft(
        {
          db,
          gowa,
          threads,
          maxWaitMinutes: config.threadsAutoLinkMaxWaitMinutes ?? 30,
        },
        {
          chatId,
          draftId: Number.parseInt(arg, 10),
          immediateAffiliateLink: action === 'approve_now',
        }
      );
      return true;
    }

    if (action === 'reject') {
      const draftId = Number.parseInt(arg, 10);
      const ok = markThreadPostRejected(db, chatId, draftId);
      await gowa.sendMessage({
        phone: chatId,
        message: ok
          ? `❌ Draft Threads #${draftId} dibatalkan.`
          : `Draft #${draftId} sudah diproses atau tidak ditemukan.`,
      });
      return true;
    }

    if (action === 'revise') {
      const draftId = Number.parseInt(arg, 10);
      const ok = setThreadDraftAwaitingRevision(db, chatId, draftId, true);
      const promptMsg = ok
        ? `✏️ *Mode Revisi Draft #${draftId}*\nBalas langsung dengan catatan revisi (contoh: _"bikin lebih singkat & santai"_), atau ketik \`batal\`.`
        : `Draft #${draftId} tidak ditemukan atau sudah tayang.`;
      const sent = await gowa.sendMessage({ phone: chatId, message: promptMsg });
      saveMessage(db, {
        chat_id: chatId,
        wa_message_id: sent.messageId ?? null,
        role: 'assistant',
        sender_name: 'Assistant',
        content: promptMsg,
        is_broadcast: true,
      });
      return true;
    }

    if (action === 'review') {
      const draft = getThreadPostById(db, chatId, Number.parseInt(arg, 10));
      if (!draft || draft.status !== 'draft') {
        await gowa.sendMessage({
          phone: chatId,
          message: 'Draft tidak ditemukan atau sudah diproses.',
        });
        return true;
      }
      await sendDraftReviewInteractive({ db, gowa }, chatId, draft);
      return true;
    }

    if (action === 'insights') {
      const postId = Number.parseInt(arg, 10);
      await sendPostInsightsInteractive(
        { db, gowa, threads },
        chatId,
        Number.isInteger(postId) && postId > 0 ? postId : undefined
      );
      return true;
    }

    if (action === 'post_link') {
      await postPendingAffiliateLinkNow(
        { db, gowa, threads },
        chatId,
        Number.parseInt(arg, 10)
      );
      return true;
    }

    if (action === 'menu') {
      if (arg === 'autopost') {
        await generateAndAutoPublish({
          db,
          gowa,
          ai,
          threads,
          model: config.geminiModel,
          timeZone: config.timezone,
          chatId,
          autoLinkMinViews: config.threadsAutoLinkMinViews ?? 50,
          maxWaitMinutes: config.threadsAutoLinkMaxWaitMinutes ?? 30,
          headerPrefix: '🚀 Post Otomatis Tayang!',
        });
      } else if (arg === 'curate') {
        const draft = await generateAndStoreCuratedDraft(
          {
            db,
            ai,
            model: config.geminiModel,
            timeZone: config.timezone,
            autoLinkMinViews: config.threadsAutoLinkMinViews ?? 50,
          },
          { chatId }
        );
        await sendDraftReviewInteractive({ db, gowa }, chatId, draft);
      } else if (arg === 'affiliates') {
        await gowa.sendMessage({
          phone: chatId,
          message: formatAffiliateProductsList(listAffiliateProducts(db, chatId)),
        });
      } else if (arg === 'published') {
        await gowa.sendMessage({
          phone: chatId,
          message: formatPublishedThreadsSummary(
            listThreadPosts(db, chatId, { status: 'published', limit: 8 })
          ),
        });
      }
      return true;
    }
  } catch (err) {
    console.error(`[threads] Interactive action "${selectedId}" failed:`, err);
    const msg =
      err instanceof Error ? err.message : 'Gagal memproses aksi Threads.';
    await gowa.sendMessage({
      phone: chatId,
      message: `⚠️ *Gagal memproses aksi Threads:*\n${msg}`,
    });
  } finally {
    await typing.stop();
  }

  return true;
}

export async function runAutoLinkInsightsTick(deps: {
  db: AppDatabase;
  gowa: GowaClient;
  threads: ThreadsClient;
  maxWaitMinutes?: number;
  nowMs?: number;
}): Promise<{ checked: number; autoLinked: number }> {
  const { db, gowa, threads } = deps;
  if (!threads.isConfigured()) return { checked: 0, autoLinked: 0 };

  const pending = listPublishedPostsPendingAutoLink(db);
  if (pending.length === 0) return { checked: 0, autoLinked: 0 };

  const maxWaitMinutes = deps.maxWaitMinutes ?? 30;
  const nowMs = deps.nowMs ?? Date.now();
  let autoLinked = 0;

  for (const post of pending) {
    if (!post.root_thread_id || !post.affiliate_reply_text) continue;
    try {
      let views = post.views;
      try {
        const metrics = await threads.getInsights(post.root_thread_id);
        updateThreadPostMetrics(db, post.id, metrics);
        views = metrics.views;
      } catch (insErr) {
        console.warn(
          `[scheduler:threads] getInsights warning for post #${post.id}:`,
          insErr
        );
      }

      const publishedMs = post.published_at ? Date.parse(post.published_at) : nowMs;
      const ageMinutes = Number.isFinite(publishedMs)
        ? (nowMs - publishedMs) / 60_000
        : 0;
      const reachedViews = views >= post.auto_link_min_views;
      const reachedMaxWait = maxWaitMinutes > 0 && ageMinutes >= maxWaitMinutes;

      if (reachedViews || reachedMaxWait) {
        const replyRes = await threads.createAndPublishText({
          text: post.affiliate_reply_text,
          replyToId: post.last_thread_id || post.root_thread_id,
        });
        markThreadAffiliateReplyPosted(db, post.id, replyRes.id);
        autoLinked += 1;

        const reason = reachedViews
          ? `${views.toLocaleString('id-ID')} views tercapai`
          : `${Math.floor(ageMinutes)} menit tayang`;
        const bodyLines = [
          `*💬 Auto-Link Shopee Tayang! (#${post.id})*`,
          `• Pemicu: *${reason}*`,
          `• Komentar:`,
          post.affiliate_reply_text,
        ];
        if (post.permalink) bodyLines.push(`• Link: ${post.permalink}`);
        const body = bodyLines.join('\n');

        await sendInteractiveWithFallback(
          db,
          gowa,
          {
            phone: post.chat_id,
            body,
            footer: 'Shopee Affiliate Autopilot',
            buttons: [
              {
                name: 'quick_reply',
                params: {
                  display_text: '📊 Cek Insights',
                  id: `threads:insights:${post.id}`,
                },
              },
            ],
          },
          body
        );
      }
    } catch (err) {
      console.error(
        `[scheduler:threads] Auto-link failed for post #${post.id}:`,
        err
      );
    }
  }

  return { checked: pending.length, autoLinked };
}

export async function runScheduledThreadsCuratorTick(deps: {
  db: AppDatabase;
  gowa: GowaClient;
  ai: GoogleGenAI;
  threads?: ThreadsClient;
  model: string;
  timeZone: string;
  autoLinkMinViews?: number;
  maxWaitMinutes?: number;
}): Promise<number> {
  const targets = listThreadsScheduledChats(deps.db);
  if (targets.length === 0) return 0;

  let processed = 0;
  for (const { chatId, mode } of targets) {
    try {
      const hasProducts = listAffiliateProducts(deps.db, chatId).length > 0;
      const canAutoPublish =
        mode === 'auto' && Boolean(deps.threads?.isConfigured()) && hasProducts;

      if (canAutoPublish && deps.threads) {
        await generateAndAutoPublish({
          db: deps.db,
          gowa: deps.gowa,
          ai: deps.ai,
          threads: deps.threads,
          model: deps.model,
          timeZone: deps.timeZone,
          chatId,
          autoLinkMinViews: deps.autoLinkMinViews ?? 50,
          maxWaitMinutes: deps.maxWaitMinutes ?? 30,
        });
      } else {
        const draft = await generateAndStoreCuratedDraft(deps, { chatId });
        await sendDraftReviewInteractive(
          { db: deps.db, gowa: deps.gowa },
          chatId,
          draft,
          `🧵 Draft Jadwal Otomatis #${draft.id}`
        );
      }
      processed += 1;
    } catch (err) {
      console.error(
        `[scheduler:threads] Scheduled run failed for ${chatId} (mode=${mode}):`,
        err
      );
    }
  }
  return processed;
}

export { addAffiliateProduct };
