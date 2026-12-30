import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../config.js';
import { getSubscription, listSubscribedChats } from '../db/chats.js';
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
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = window.lastIndexOf('\n');
    }
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = window.lastIndexOf('. ');
      if (splitAt > 0) splitAt += 1;
    }
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = window.lastIndexOf(' ');
    }
    if (splitAt <= 0) {
      splitAt = maxLen;
    }

    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }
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
    if (!trimmed) {
      throw new Error('Teks post Threads tidak boleh kosong.');
    }
    if (trimmed.length > MAX_THREADS_POST_LENGTH) {
      throw new Error(
        `Teks post melebihi batas ${MAX_THREADS_POST_LENGTH} karakter (${trimmed.length}).`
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

    const createJson = (await createRes.json()) as { id?: string };
    const creationId = createJson.id?.trim();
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
      throw new Error(
        `Threads publish gagal (${pubRes.status}): ${errText}`
      );
    }

    const pubJson = (await pubRes.json()) as { id?: string };
    const publishedId = pubJson.id?.trim();
    if (!publishedId) {
      throw new Error('Threads API tidak mengembalikan ID post yang dipublish.');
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
      const data = (await res.json()) as { permalink?: string };
      return data.permalink?.trim() || null;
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
    const lastThreadId = publishedIds[publishedIds.length - 1];
    const permalink = await this.getPermalink(rootThreadId);

    return {
      rootThreadId,
      lastThreadId,
      publishedIds,
      permalink,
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
      const val = Number(
        item.total_value?.value ?? item.values?.[0]?.value ?? 0
      );
      const safeVal = Number.isFinite(val) ? val : 0;
      if (item.name === 'views') metrics.views = safeVal;
      else if (item.name === 'likes') metrics.likes = safeVal;
      else if (item.name === 'replies') metrics.replies = safeVal;
      else if (item.name === 'reposts') metrics.reposts = safeVal;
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
  if (!bannedUrl) return posts;
  return posts
    .map((p) => p.replaceAll(bannedUrl, '').replace(/\s+\n/g, '\n').trim())
    .filter(Boolean);
}

function ensureAffiliateUrlInReply(
  replyText: string | null | undefined,
  product: AffiliateProduct | undefined
): string | null {
  if (!product) {
    const clean = replyText?.trim();
    return clean || null;
  }
  const base =
    replyText?.trim() ||
    `Buat yang mau cek detail dan harganya (${product.name}):`;
  if (base.includes(product.affiliate_url)) {
    return splitThreadsText(base, MAX_THREADS_POST_LENGTH)[0] ?? base;
  }
  const maxPrefixLen =
    MAX_THREADS_POST_LENGTH - product.affiliate_url.length - 2;
  const trimmedBase =
    base.length > maxPrefixLen ? `${base.slice(0, maxPrefixLen - 3)}...` : base;
  return `${trimmedBase}\n${product.affiliate_url}`;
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

  const topPosts = listTopPerformingPosts(db, params.chatId, 3).filter(
    (p) => p.views > 0 || p.likes > 0
  );
  const memories = listMemories(db, params.chatId, 15);

  const productCatalogLines =
    products.length > 0
      ? products.map(
          (p) =>
            `- ID=${p.id} | Nama="${p.name}" | Niche="${p.niche}" | URL=${p.affiliate_url} | Keunggulan: ${p.selling_points}`
        )
      : ['(Belum ada katalog produk affiliate tersimpan)'];

  const performanceHint =
    topPosts.length > 0
      ? [
          'Referensi performa post terbaik akun ini (tiru kekuatan pola hook-nya):',
          ...topPosts.map(
            (p) =>
              `- (${p.views} views, ${p.likes} likes) Hook: "${(p.posts[0] ?? '').replace(/\s+/g, ' ').slice(0, 120)}"`
          ),
        ]
      : [];

  const memoryHint =
    memories.length > 0
      ? [
          'Konteks & preferensi akun dari memori chat:',
          ...memories.map((m) => `- ${m.key}: ${m.value}`),
        ]
      : [];

  const topicInstruction = params.topic?.trim()
    ? `Topik yang diminta: "${params.topic.trim()}". Jika ada produk di katalog yang relevan dengan topik ini, pilih ID-nya.`
    : targetProduct
      ? `Fokus kurasi untuk mengedukasi/membandingkan masalah di niche "${targetProduct.niche}" yang mengarah secara natural ke produk ID=${targetProduct.id} ("${targetProduct.name}").`
      : 'Pilih 1 topik kurasi bernilai tinggi (tips praktis / perbandingan tools atau produk populer hari ini).';

  const prompt = [
    `Waktu saat ini: ${getCurrentDateTimeString(timeZone)} (${timeZone}).`,
    'Kamu adalah kurator konten Threads & affiliate marketer berpengalaman.',
    'Tugasmu menyusun draf utas (thread chain) Threads dengan jangkauan organik tinggi:',
    '1. Utas utama (posts[0]) adalah HOOK kuat + insight/listicle/komparasi jujur TANPA link keluar sama sekali (agar reach tidak ditahan algoritma).',
    '2. Utas lanjutan (posts[1..2], total 2-3 utas) berisi poin kurasi padat, objektif, dan tidak terdengar seperti iklan kaku.',
    '3. Setiap item di "posts" WAJIB <= 450 karakter.',
    '4. Jika produk affiliate cocok, tulis "affiliate_reply" terpisah (<= 420 karakter) yang menyertakan URL affiliate persis dari katalog secara kasual & jujur (bukan hard-selling). Jika tidak ada produk yang cocok, isi null.',
    '',
    topicInstruction,
    '',
    'Katalog Produk Affiliate:',
    ...productCatalogLines,
    ...performanceHint,
    ...memoryHint,
    '',
    'Balas HANYA dalam blok JSON valid dengan skema berikut:',
    '```json',
    '{',
    '  "topic": "Judul singkat topik",',
    '  "posts": ["Utas 1 (hook + value tanpa URL)", "Utas 2 (isi kurasi tanpa URL)"],',
    '  "selected_product_id": 1,',
    '  "affiliate_reply": "Teks CTA balasan + URL affiliate atau null"',
    '}',
    '```',
  ].join('\n');

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
    },
  });

  const rawText = response.text?.trim() ?? '';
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
      ? splitThreadsText(rawText.replace(/```[\s\S]*?```/g, '').trim(), 460).slice(
          0,
          3
        )
      : [];

  if (rawPosts.length === 0) {
    throw new Error('AI gagal menghasilkan draf utas Threads. Coba ulangi.');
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
    (chosenProduct ? `${chosenProduct.niche}: ${chosenProduct.name}` : 'Kurasi Threads');

  if (chosenProduct) {
    markAffiliateProductCurated(db, chosenProduct.id);
  }

  return createThreadDraft(db, {
    chat_id: params.chatId,
    topic: resolvedTopic,
    posts: cleanPosts,
    affiliate_product_id: chosenProduct?.id ?? null,
    affiliate_reply_text: affiliateReply,
    auto_link_min_views: deps.autoLinkMinViews ?? 100,
  });
}

export async function reviseAndStoreDraft(
  deps: {
    db: AppDatabase;
    ai: GoogleGenAI;
    model: string;
  },
  params: {
    chatId: string;
    draftId: number;
    instruction: string;
  }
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
    'Revisi draf utas Threads berikut sesuai instruksi user.',
    '- Setiap item di "posts" WAJIB <= 450 karakter dan TANPA URL keluar.',
    product
      ? `- Pertahankan URL affiliate persis ini di dalam "affiliate_reply": ${product.affiliate_url}`
      : '- Jika ada "affiliate_reply", sesuaikan seperlunya (<= 450 karakter).',
    '',
    `Topik saat ini: ${draft.topic}`,
    `Utas saat ini: ${JSON.stringify(draft.posts)}`,
    `Reply affiliate saat ini: ${JSON.stringify(draft.affiliate_reply_text)}`,
    '',
    `Instruksi revisi user: "${params.instruction.trim()}"`,
    '',
    'Balas HANYA dalam blok JSON valid:',
    '```json',
    '{',
    '  "topic": "Judul topik",',
    '  "posts": ["Utas 1", "Utas 2"],',
    '  "affiliate_reply": "Teks reply affiliate atau null"',
    '}',
    '```',
  ].join('\n');

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
  });

  const parsed = extractJsonObject(response.text?.trim() ?? '');
  const rawPosts = Array.isArray(parsed?.posts)
    ? parsed.posts.map((p) => String(p).trim()).filter(Boolean)
    : [];
  if (rawPosts.length === 0) {
    throw new Error('Gagal memproses hasil revisi AI. Silakan coba instruksi lain.');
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
      : typeof parsed?.affiliate_reply === 'string'
        ? parsed.affiliate_reply.trim() || null
        : null;

  const updated = updateThreadDraftContent(db, params.chatId, draft.id, {
    topic:
      typeof parsed?.topic === 'string' && parsed.topic.trim()
        ? parsed.topic.trim()
        : draft.topic,
    posts: cleanPosts,
    affiliate_reply_text: affiliateReply,
  });

  if (!updated) {
    throw new Error(`Draft #${draft.id} gagal diperbarui.`);
  }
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
  const lines: string[] = [`*Topik:* ${draft.topic}`];
  if (product) {
    lines.push(`*Produk:* ${product.name} _(${product.niche})_`);
  }
  lines.push('');

  draft.posts.forEach((post, idx) => {
    lines.push(`*Utas ${idx + 1}/${draft.posts.length}* _(${post.length}/500)_`);
    lines.push(post);
    lines.push('');
  });

  if (draft.affiliate_reply_text) {
    const modeNote =
      draft.auto_link_min_views > 0
        ? `auto-reply saat ≥ ${draft.auto_link_min_views} views`
        : 'langsung di-reply';
    lines.push(`💬 *Reply Affiliate* _(${modeNote})_:`);
    lines.push(draft.affiliate_reply_text);
  } else {
    lines.push('_Tanpa link affiliate (murni edukasi/kurasi)._');
  }

  return lines.join('\n').trim();
}

export async function sendDraftReviewInteractive(
  deps: { db: AppDatabase; gowa: GowaClient },
  chatId: string,
  draft: ThreadPost,
  headerLabel = `🧵 Review Draft Threads #${draft.id}`
): Promise<string | undefined> {
  const { db, gowa } = deps;
  const product = draft.affiliate_product_id
    ? getAffiliateProductById(db, chatId, draft.affiliate_product_id)
    : undefined;
  const body = formatDraftPreviewBody(draft, product);

  const buttons: InteractiveButton[] = [];
  if (draft.affiliate_reply_text && draft.auto_link_min_views > 0) {
    buttons.push(
      {
        name: 'quick_reply',
        params: {
          display_text: `⏳ Approve (Auto ≥${draft.auto_link_min_views} views)`,
          id: `threads:approve_auto:${draft.id}`,
        },
      },
      {
        name: 'quick_reply',
        params: {
          display_text: '🚀 Post + Link Sekarang',
          id: `threads:approve_now:${draft.id}`,
        },
      }
    );
  } else {
    buttons.push({
      name: 'quick_reply',
      params: {
        display_text: '🚀 Approve & Publish',
        id: `threads:approve_now:${draft.id}`,
      },
    });
  }

  buttons.push(
    {
      name: 'quick_reply',
      params: {
        display_text: '✏️ Revisi Draft',
        id: `threads:revise:${draft.id}`,
      },
    },
    {
      name: 'quick_reply',
      params: {
        display_text: '🔄 Buat Ulang',
        id: `threads:regen:${draft.id}`,
      },
    },
    {
      name: 'quick_reply',
      params: {
        display_text: '❌ Reject',
        id: `threads:reject:${draft.id}`,
      },
    }
  );

  const fallbackText = [
    `*${headerLabel}*`,
    '',
    body,
    '',
    `_Perintah manual:_ \`/threads approve ${draft.id}\` | \`/threads revisi ${draft.id} <catatan>\` | \`/threads reject ${draft.id}\``,
  ].join('\n');

  const sentId = await sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: chatId,
      header: headerLabel,
      body,
      footer: 'Pilih aksi untuk draf Threads ini',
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
  deps: { db: AppDatabase; gowa: GowaClient },
  chatId: string
): Promise<string | undefined> {
  const { db, gowa } = deps;
  const drafts = listThreadPosts(db, chatId, { status: 'draft', limit: 8 });
  const published = listThreadPosts(db, chatId, { status: 'published', limit: 5 });
  const products = listAffiliateProducts(db, chatId);
  const sub = getSubscription(db, chatId);

  const body = [
    '*🧵 Dashboard Threads Affiliate Curator*',
    `• Draft menunggu review: *${drafts.length}*`,
    `• Post sudah tayang: *${published.length}*`,
    `• Produk affiliate aktif: *${products.length}*`,
    `• Jadwal Auto-Curator harian: ${sub.threads_curator_enabled ? '✅ Aktif' : '❌ Nonaktif'} (\`/subscribe threads\`)`,
  ].join('\n');

  const sections: Array<{
    title: string;
    rows: Array<{ id: string; title: string; description?: string }>;
  }> = [
    {
      title: 'Aksi Kurator',
      rows: [
        {
          id: 'threads:menu:curate',
          title: '✨ Buat Draft Kurasi Baru',
          description: 'Riset tren & susun utas dari katalog affiliate',
        },
        {
          id: 'threads:menu:published',
          title: '📈 Performa Post Tayang',
          description: 'Lihat riwayat post & cek insights views/likes',
        },
        {
          id: 'threads:menu:affiliates',
          title: '📦 Katalog Produk Affiliate',
          description: 'Lihat daftar produk & link affiliate tersimpan',
        },
      ],
    },
  ];

  if (drafts.length > 0) {
    sections.push({
      title: 'Review Draft Pending',
      rows: drafts.map((d) => ({
        id: `threads:review:${d.id}`,
        title: `Draft #${d.id} (${d.posts.length} utas)`,
        description: d.topic.slice(0, 68),
      })),
    });
  }

  const fallbackText = [
    body,
    '',
    '*Perintah Cepat:*',
    '• `/threads buat [topik]` — Buat draf kurasi baru',
    '• `/threads draft` — Buka review draf terakhir',
    '• `/threads insights [id]` — Cek performa post',
    '• `/affiliate` — Kelola katalog link affiliate',
  ].join('\n');

  return sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: chatId,
      header: 'Threads Curator Hub',
      body,
      footer: 'Tap menu di bawah untuk memilih aksi',
      buttons: [
        {
          name: 'single_select',
          params: {
            title: 'Buka Menu Threads',
            sections,
          },
        },
      ],
    },
    fallbackText
  );
}

export async function approveAndPublishDraft(
  deps: {
    db: AppDatabase;
    gowa: GowaClient;
    threads: ThreadsClient;
  },
  params: {
    chatId: string;
    draftId: number;
    immediateAffiliateLink: boolean;
  }
): Promise<ThreadPost> {
  const { db, gowa, threads } = deps;
  const draft = getThreadPostById(db, params.chatId, params.draftId);
  if (!draft) {
    throw new Error(`Draft #${params.draftId} tidak ditemukan.`);
  }
  if (draft.status === 'published') {
    throw new Error(`Draft #${params.draftId} sudah pernah dipublish sebelumnya.`);
  }
  if (draft.status === 'rejected') {
    throw new Error(`Draft #${params.draftId} sudah dibatalkan/rejected.`);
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
    throw new Error(`Gagal menyimpan status publish untuk Draft #${draft.id}.`);
  }

  const linkStatus = !published.affiliate_reply_text
    ? '• Link Affiliate: _Tidak ada_'
    : published.affiliate_reply_thread_id
      ? '• Link Affiliate: *Sudah ikut tayang di reply*'
      : `• Link Affiliate: *Menunggu ≥ ${published.auto_link_min_views} views* _(otomatis dicek tiap 15 menit)_`;

  const bodyLines = [
    `*Topik:* ${published.topic}`,
    `• Jumlah utas tayang: *${chain.publishedIds.length} post*`,
    linkStatus,
  ];
  if (published.permalink) {
    bodyLines.push(`• Link: ${published.permalink}`);
  }
  const body = bodyLines.join('\n');

  const buttons: InteractiveButton[] = [];
  if (published.permalink) {
    buttons.push({
      name: 'cta_url',
      params: {
        display_text: '🔗 Lihat di Threads',
        url: published.permalink,
      },
    });
  }
  buttons.push({
    name: 'quick_reply',
    params: {
      display_text: '📊 Cek Insights',
      id: `threads:insights:${published.id}`,
    },
  });
  if (published.affiliate_reply_text && !published.affiliate_reply_thread_id) {
    buttons.push({
      name: 'quick_reply',
      params: {
        display_text: '💬 Kirim Link Sekarang',
        id: `threads:post_link:${published.id}`,
      },
    });
  }

  await sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: params.chatId,
      header: `✅ Tayang di Threads! (#${published.id})`,
      body,
      footer: 'Threads Affiliate Curator',
      buttons,
    },
    `✅ *Tayang di Threads! (#${published.id})*\n${body}`
  );

  return published;
}

export async function postPendingAffiliateLinkNow(
  deps: {
    db: AppDatabase;
    gowa: GowaClient;
    threads: ThreadsClient;
  },
  chatId: string,
  postId: number
): Promise<void> {
  const { db, gowa, threads } = deps;
  const post = getThreadPostById(db, chatId, postId);
  if (!post || post.status !== 'published' || !post.root_thread_id) {
    throw new Error(`Post #${postId} belum tayang di Threads.`);
  }
  if (!post.affiliate_reply_text) {
    throw new Error(`Post #${postId} tidak memiliki teks reply affiliate.`);
  }
  if (post.affiliate_reply_thread_id) {
    await gowa.sendMessage({
      phone: chatId,
      message: `ℹ️ Link affiliate untuk Post #${postId} sudah pernah terkirim sebelumnya.`,
    });
    return;
  }

  const replyRes = await threads.createAndPublishText({
    text: post.affiliate_reply_text,
    replyToId: post.last_thread_id || post.root_thread_id,
  });
  markThreadAffiliateReplyPosted(db, post.id, replyRes.id);

  const buttons: InteractiveButton[] = [];
  if (post.permalink) {
    buttons.push({
      name: 'cta_url',
      params: {
        display_text: '🔗 Lihat di Threads',
        url: post.permalink,
      },
    });
  }
  buttons.push({
    name: 'quick_reply',
    params: {
      display_text: '📊 Cek Insights',
      id: `threads:insights:${post.id}`,
    },
  });

  const body = `💬 *Reply Affiliate Terkirim!* (#${post.id})\n\n${post.affiliate_reply_text}`;
  await sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: chatId,
      header: `💬 Link Affiliate Tayang (#${post.id})`,
      body,
      buttons,
    },
    body
  );
}

export async function sendPostInsightsInteractive(
  deps: {
    db: AppDatabase;
    gowa: GowaClient;
    threads: ThreadsClient;
  },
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
      message:
        'Belum ada post Threads yang tayang untuk dicek insights-nya. Buat draf dulu dengan `/threads buat`.',
    });
    return;
  }

  const metrics = await threads.getInsights(target.root_thread_id);
  updateThreadPostMetrics(db, target.id, metrics);

  const linkLine = !target.affiliate_reply_text
    ? '• Affiliate Reply: _Tidak ada_'
    : target.affiliate_reply_thread_id
      ? '• Affiliate Reply: ✅ *Sudah tayang*'
      : `• Affiliate Reply: ⏳ *Menunggu ${metrics.views}/${target.auto_link_min_views} views*`;

  const body = [
    `*Topik:* ${target.topic}`,
    `• 👀 Views: *${metrics.views.toLocaleString('id-ID')}*`,
    `• ❤️ Likes: *${metrics.likes.toLocaleString('id-ID')}*`,
    `• 💬 Replies: *${metrics.replies.toLocaleString('id-ID')}*`,
    `• 🔁 Reposts: *${metrics.reposts.toLocaleString('id-ID')}*`,
    linkLine,
  ].join('\n');

  const buttons: InteractiveButton[] = [
    {
      name: 'quick_reply',
      params: {
        display_text: '🔄 Refresh Insights',
        id: `threads:insights:${target.id}`,
      },
    },
  ];
  if (target.affiliate_reply_text && !target.affiliate_reply_thread_id) {
    buttons.push({
      name: 'quick_reply',
      params: {
        display_text: '💬 Kirim Link Sekarang',
        id: `threads:post_link:${target.id}`,
      },
    });
  }
  if (target.permalink) {
    buttons.push({
      name: 'cta_url',
      params: {
        display_text: '🔗 Lihat di Threads',
        url: target.permalink,
      },
    });
  }

  await sendInteractiveWithFallback(
    db,
    gowa,
    {
      phone: chatId,
      header: `📊 Insights Post #${target.id}`,
      body,
      buttons,
    },
    `*📊 Insights Post #${target.id}*\n${body}`
  );
}

export function formatAffiliateProductsList(
  products: AffiliateProduct[]
): string {
  if (products.length === 0) {
    return [
      '*📦 Katalog Produk Affiliate*',
      '',
      '_Belum ada produk affiliate yang disimpan._',
      'Tambah lewat chat natural atau command:',
      '`/affiliate tambah <Nama> | <Niche> | <URL> | <Keunggulan>`',
    ].join('\n');
  }

  const lines = [`*📦 Katalog Produk Affiliate (${products.length})*`, ''];
  for (const p of products) {
    lines.push(`*#${p.id} — ${p.name}* _(${p.niche})_`);
    lines.push(`• Keunggulan: ${p.selling_points}`);
    lines.push(`• Link: ${p.affiliate_url}`);
    lines.push('');
  }
  lines.push('_Hapus produk: `/affiliate hapus <id>`_');
  return lines.join('\n').trim();
}

export function formatPublishedThreadsSummary(posts: ThreadPost[]): string {
  if (posts.length === 0) {
    return '_Belum ada post Threads yang dipublish dari chat ini._';
  }
  const lines = [`*📈 Post Threads Tayang Terbaru (${posts.length})*`, ''];
  for (const p of posts) {
    const linkBadge = !p.affiliate_reply_text
      ? 'tanpa affiliate'
      : p.affiliate_reply_thread_id
        ? '✅ link tayang'
        : `⏳ auto ≥${p.auto_link_min_views} views`;
    lines.push(
      `• *#${p.id}* — ${p.topic}\n  👀 ${p.views} views | ❤️ ${p.likes} likes | 💬 ${p.replies_count} replies _(${linkBadge})_`
    );
  }
  lines.push('', '_Ketik `/threads insights <id>` untuk refresh metrik terbaru._');
  return lines.join('\n');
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
  const parts = selectedId.split(':');
  const action = parts[1] ?? '';
  const arg = parts[2] ?? '';

  const [, typing] = await Promise.all([
    gowa.markMessageAsRead(chatId, payload.id),
    startTypingSession(gowa, resolveChatPresenceTarget(payload)),
  ]);

  try {
    if (action === 'approve_auto' || action === 'approve_now') {
      const draftId = Number.parseInt(arg, 10);
      await approveAndPublishDraft(
        { db, gowa, threads },
        {
          chatId,
          draftId,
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
          ? `❌ Draft Threads #${draftId} ditolak dan dibatalkan.`
          : `Draft #${draftId} sudah diproses atau tidak ditemukan.`,
      });
      return true;
    }

    if (action === 'revise') {
      const draftId = Number.parseInt(arg, 10);
      const ok = setThreadDraftAwaitingRevision(db, chatId, draftId, true);
      const promptMsg = ok
        ? `✏️ *Mode Revisi Draft #${draftId}*\nBalas langsung dengan instruksi revisi (contoh: _"buat hook lebih nendang, pendekkan utas ke-2"_), atau ketik \`batal\`.`
        : `Draft #${draftId} tidak ditemukan atau sudah dipublish.`;
      const sent = await gowa.sendMessage({
        phone: chatId,
        message: promptMsg,
      });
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

    if (action === 'regen') {
      const draftId = Number.parseInt(arg, 10);
      const existing = getThreadPostById(db, chatId, draftId);
      if (!existing || existing.status !== 'draft') {
        await gowa.sendMessage({
          phone: chatId,
          message: `Draft #${draftId} tidak ditemukan atau sudah diproses.`,
        });
        return true;
      }
      const revised = await reviseAndStoreDraft(
        { db, ai, model: config.geminiModel },
        {
          chatId,
          draftId,
          instruction:
            'Tulis ulang dengan sudut pandang (angle) dan kalimat hook pembuka yang benar-benar baru dan segar, tetap ringkas dan menarik.',
        }
      );
      await sendDraftReviewInteractive(
        { db, gowa },
        chatId,
        revised,
        `🔄 Draft Baru Threads #${revised.id}`
      );
      return true;
    }

    if (action === 'review') {
      const draftId = Number.parseInt(arg, 10);
      const draft = getThreadPostById(db, chatId, draftId);
      if (!draft || draft.status !== 'draft') {
        await gowa.sendMessage({
          phone: chatId,
          message: `Draft #${draftId} tidak ditemukan atau sudah diproses.`,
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
      const postId = Number.parseInt(arg, 10);
      await postPendingAffiliateLinkNow({ db, gowa, threads }, chatId, postId);
      return true;
    }

    if (action === 'menu') {
      if (arg === 'curate') {
        const draft = await generateAndStoreCuratedDraft(
          {
            db,
            ai,
            model: config.geminiModel,
            timeZone: config.timezone,
            autoLinkMinViews: config.threadsAutoLinkMinViews ?? 100,
          },
          { chatId }
        );
        await sendDraftReviewInteractive({ db, gowa }, chatId, draft);
      } else if (arg === 'affiliates') {
        const list = listAffiliateProducts(db, chatId);
        await gowa.sendMessage({
          phone: chatId,
          message: formatAffiliateProductsList(list),
        });
      } else if (arg === 'published') {
        const list = listThreadPosts(db, chatId, {
          status: 'published',
          limit: 8,
        });
        await gowa.sendMessage({
          phone: chatId,
          message: formatPublishedThreadsSummary(list),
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
}): Promise<{ checked: number; autoLinked: number }> {
  const { db, gowa, threads } = deps;
  if (!threads.isConfigured()) {
    return { checked: 0, autoLinked: 0 };
  }

  const pending = listPublishedPostsPendingAutoLink(db);
  if (pending.length === 0) {
    return { checked: 0, autoLinked: 0 };
  }

  let autoLinked = 0;
  for (const post of pending) {
    if (!post.root_thread_id || !post.affiliate_reply_text) continue;
    try {
      const metrics = await threads.getInsights(post.root_thread_id);
      updateThreadPostMetrics(db, post.id, metrics);

      if (metrics.views >= post.auto_link_min_views) {
        const replyRes = await threads.createAndPublishText({
          text: post.affiliate_reply_text,
          replyToId: post.last_thread_id || post.root_thread_id,
        });
        markThreadAffiliateReplyPosted(db, post.id, replyRes.id);
        autoLinked += 1;

        const buttons: InteractiveButton[] = [];
        if (post.permalink) {
          buttons.push({
            name: 'cta_url',
            params: {
              display_text: '🔗 Lihat di Threads',
              url: post.permalink,
            },
          });
        }
        buttons.push({
          name: 'quick_reply',
          params: {
            display_text: '📊 Cek Insights',
            id: `threads:insights:${post.id}`,
          },
        });

        const body = [
          `*Topik:* ${post.topic}`,
          `• Views saat ini: *${metrics.views.toLocaleString('id-ID')}* _(target ≥ ${post.auto_link_min_views})_`,
          `• Reply affiliate otomatis tayang:`,
          post.affiliate_reply_text,
        ].join('\n');

        await sendInteractiveWithFallback(
          db,
          gowa,
          {
            phone: post.chat_id,
            header: `💬 Auto-Link Affiliate Tayang! (#${post.id})`,
            body,
            buttons,
          },
          `💬 *Auto-Link Affiliate Tayang! (#${post.id})*\n${body}`
        );
      }
    } catch (err) {
      console.error(
        `[scheduler:threads] Auto-link check failed for post #${post.id}:`,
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
  model: string;
  timeZone: string;
  autoLinkMinViews?: number;
}): Promise<number> {
  const targets = listSubscribedChats(deps.db, 'threads');
  if (targets.length === 0) return 0;

  let generated = 0;
  for (const chatId of targets) {
    try {
      const draft = await generateAndStoreCuratedDraft(deps, { chatId });
      await sendDraftReviewInteractive(
        { db: deps.db, gowa: deps.gowa },
        chatId,
        draft,
        `🧵 Draft Kurasi Harian #${draft.id}`
      );
      generated += 1;
    } catch (err) {
      console.error(
        `[scheduler:threads] Failed generating daily draft for ${chatId}:`,
        err
      );
    }
  }
  return generated;
}

export { addAffiliateProduct };
