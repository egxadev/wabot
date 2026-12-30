import type { AppDatabase } from './index.js';

export interface AffiliateProduct {
  id: number;
  chat_id: string;
  name: string;
  niche: string;
  affiliate_url: string;
  selling_points: string;
  post_count: number;
  last_curated_at: string | null;
  created_at: string;
}

export type ThreadPostStatus = 'draft' | 'published' | 'rejected';

export interface ThreadPost {
  id: number;
  chat_id: string;
  topic: string;
  posts: string[];
  affiliate_product_id: number | null;
  affiliate_reply_text: string | null;
  auto_link_min_views: number;
  status: ThreadPostStatus;
  awaiting_revision: boolean;
  review_wa_id: string | null;
  root_thread_id: string | null;
  last_thread_id: string | null;
  permalink: string | null;
  affiliate_reply_thread_id: string | null;
  views: number;
  likes: number;
  replies_count: number;
  reposts: number;
  published_at: string | null;
  last_metrics_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawThreadPost extends Omit<ThreadPost, 'posts' | 'awaiting_revision'> {
  posts_json: string;
  awaiting_revision: number;
}

function mapThreadPost(row: RawThreadPost): ThreadPost {
  let posts: string[] = [];
  try {
    const parsed = JSON.parse(row.posts_json);
    if (Array.isArray(parsed)) {
      posts = parsed.map((item) => String(item));
    }
  } catch {
    posts = [];
  }

  const { posts_json: _ignored, awaiting_revision, ...rest } = row;
  return {
    ...rest,
    posts,
    awaiting_revision: awaiting_revision === 1,
  };
}

export function addAffiliateProduct(
  db: AppDatabase,
  input: {
    chat_id: string;
    name: string;
    niche?: string;
    affiliate_url: string;
    selling_points: string;
  }
): AffiliateProduct {
  const now = new Date().toISOString();
  const cleanUrl = input.affiliate_url.trim();
  const cleanName = input.name.trim();
  const cleanNiche = (input.niche ?? 'Shopee').trim() || 'Shopee';
  const cleanPoints = input.selling_points.trim() || cleanName;

  // Upsert by (chat_id, affiliate_url) so pasting the same Shopee link never duplicates rows
  const existing = db
    .prepare(
      `SELECT * FROM affiliate_products WHERE chat_id = ? AND affiliate_url = ? LIMIT 1`
    )
    .get(input.chat_id, cleanUrl) as AffiliateProduct | undefined;

  if (existing) {
    db.prepare(
      `UPDATE affiliate_products
       SET name = ?, niche = ?, selling_points = ?
       WHERE id = ?`
    ).run(cleanName, cleanNiche, cleanPoints, existing.id);
    return db
      .prepare(`SELECT * FROM affiliate_products WHERE id = ?`)
      .get(existing.id) as AffiliateProduct;
  }

  const info = db
    .prepare(
      `INSERT INTO affiliate_products
        (chat_id, name, niche, affiliate_url, selling_points, post_count, last_curated_at, created_at)
       VALUES (?, ?, ?, ?, ?, 0, NULL, ?)`
    )
    .run(input.chat_id, cleanName, cleanNiche, cleanUrl, cleanPoints, now);

  return db
    .prepare(`SELECT * FROM affiliate_products WHERE id = ?`)
    .get(Number(info.lastInsertRowid)) as AffiliateProduct;
}

export function listAffiliateProducts(
  db: AppDatabase,
  chatId: string
): AffiliateProduct[] {
  return db
    .prepare(
      `SELECT * FROM affiliate_products WHERE chat_id = ? ORDER BY id DESC`
    )
    .all(chatId) as AffiliateProduct[];
}

export function getAffiliateProductById(
  db: AppDatabase,
  chatId: string,
  id: number
): AffiliateProduct | undefined {
  return db
    .prepare(`SELECT * FROM affiliate_products WHERE chat_id = ? AND id = ?`)
    .get(chatId, id) as AffiliateProduct | undefined;
}

export function deleteAffiliateProduct(
  db: AppDatabase,
  chatId: string,
  id: number
): boolean {
  const res = db
    .prepare(`DELETE FROM affiliate_products WHERE chat_id = ? AND id = ?`)
    .run(chatId, id);
  return res.changes > 0;
}

export function pickNextAffiliateProductForCuration(
  db: AppDatabase,
  chatId: string
): AffiliateProduct | undefined {
  return db
    .prepare(
      `SELECT * FROM affiliate_products
       WHERE chat_id = ?
       ORDER BY (last_curated_at IS NOT NULL) ASC, last_curated_at ASC, id ASC
       LIMIT 1`
    )
    .get(chatId) as AffiliateProduct | undefined;
}

export function markAffiliateProductCurated(db: AppDatabase, id: number): void {
  db.prepare(
    `UPDATE affiliate_products
     SET post_count = COALESCE(post_count, 0) + 1, last_curated_at = ?
     WHERE id = ?`
  ).run(new Date().toISOString(), id);
}

export function createThreadDraft(
  db: AppDatabase,
  input: {
    chat_id: string;
    topic: string;
    posts: string[];
    affiliate_product_id?: number | null;
    affiliate_reply_text?: string | null;
    auto_link_min_views?: number;
  }
): ThreadPost {
  const now = new Date().toISOString();
  const cleanPosts = input.posts.map((p) => p.trim()).filter(Boolean);
  const info = db
    .prepare(
      `INSERT INTO thread_posts
        (chat_id, topic, posts_json, affiliate_product_id, affiliate_reply_text,
         auto_link_min_views, status, awaiting_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', 0, ?, ?)`
    )
    .run(
      input.chat_id,
      input.topic.trim(),
      JSON.stringify(cleanPosts),
      input.affiliate_product_id ?? null,
      input.affiliate_reply_text?.trim() || null,
      Math.max(0, Math.floor(input.auto_link_min_views ?? 100)),
      now,
      now
    );

  const row = db
    .prepare(`SELECT * FROM thread_posts WHERE id = ?`)
    .get(Number(info.lastInsertRowid)) as RawThreadPost;
  return mapThreadPost(row);
}

export function getThreadPostById(
  db: AppDatabase,
  chatId: string,
  id: number
): ThreadPost | undefined {
  const row = db
    .prepare(`SELECT * FROM thread_posts WHERE chat_id = ? AND id = ?`)
    .get(chatId, id) as RawThreadPost | undefined;
  return row ? mapThreadPost(row) : undefined;
}

export function listThreadPosts(
  db: AppDatabase,
  chatId: string,
  opts: { status?: ThreadPostStatus | 'all'; limit?: number } = {}
): ThreadPost[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 10, 50));
  const status = opts.status ?? 'all';
  const rows =
    status === 'all'
      ? (db
          .prepare(
            `SELECT * FROM thread_posts WHERE chat_id = ? ORDER BY id DESC LIMIT ?`
          )
          .all(chatId, limit) as RawThreadPost[])
      : (db
          .prepare(
            `SELECT * FROM thread_posts
             WHERE chat_id = ? AND status = ?
             ORDER BY id DESC LIMIT ?`
          )
          .all(chatId, status, limit) as RawThreadPost[]);
  return rows.map(mapThreadPost);
}

export function updateThreadDraftContent(
  db: AppDatabase,
  chatId: string,
  id: number,
  patch: {
    topic?: string;
    posts: string[];
    affiliate_reply_text?: string | null;
  }
): ThreadPost | undefined {
  const existing = getThreadPostById(db, chatId, id);
  if (!existing || existing.status !== 'draft') return undefined;

  const now = new Date().toISOString();
  const cleanPosts = patch.posts.map((p) => p.trim()).filter(Boolean);
  db.prepare(
    `UPDATE thread_posts
     SET topic = ?, posts_json = ?, affiliate_reply_text = ?, awaiting_revision = 0, updated_at = ?
     WHERE chat_id = ? AND id = ? AND status = 'draft'`
  ).run(
    patch.topic?.trim() || existing.topic,
    JSON.stringify(cleanPosts),
    patch.affiliate_reply_text !== undefined
      ? patch.affiliate_reply_text?.trim() || null
      : existing.affiliate_reply_text,
    now,
    chatId,
    id
  );
  return getThreadPostById(db, chatId, id);
}

export function setThreadDraftReviewWaId(
  db: AppDatabase,
  chatId: string,
  id: number,
  reviewWaId: string | null
): void {
  db.prepare(
    `UPDATE thread_posts SET review_wa_id = ?, updated_at = ? WHERE chat_id = ? AND id = ?`
  ).run(reviewWaId, new Date().toISOString(), chatId, id);
}

export function setThreadDraftAwaitingRevision(
  db: AppDatabase,
  chatId: string,
  id: number,
  awaiting: boolean
): boolean {
  // Clear any other awaiting_revision flag in this chat first so at most 1 draft is active
  if (awaiting) {
    db.prepare(
      `UPDATE thread_posts SET awaiting_revision = 0 WHERE chat_id = ? AND awaiting_revision = 1`
    ).run(chatId);
  }
  const res = db
    .prepare(
      `UPDATE thread_posts
       SET awaiting_revision = ?, updated_at = ?
       WHERE chat_id = ? AND id = ? AND status = 'draft'`
    )
    .run(awaiting ? 1 : 0, new Date().toISOString(), chatId, id);
  return res.changes > 0;
}

export function getAwaitingRevisionDraft(
  db: AppDatabase,
  chatId: string
): ThreadPost | undefined {
  const row = db
    .prepare(
      `SELECT * FROM thread_posts
       WHERE chat_id = ? AND status = 'draft' AND awaiting_revision = 1
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(chatId) as RawThreadPost | undefined;
  return row ? mapThreadPost(row) : undefined;
}

export function markThreadPostRejected(
  db: AppDatabase,
  chatId: string,
  id: number
): boolean {
  const res = db
    .prepare(
      `UPDATE thread_posts
       SET status = 'rejected', awaiting_revision = 0, updated_at = ?
       WHERE chat_id = ? AND id = ? AND status = 'draft'`
    )
    .run(new Date().toISOString(), chatId, id);
  return res.changes > 0;
}

export function markThreadPostPublished(
  db: AppDatabase,
  chatId: string,
  id: number,
  data: {
    rootThreadId: string;
    lastThreadId: string;
    permalink?: string | null;
    affiliateReplyThreadId?: string | null;
    autoLinkMinViews?: number;
  }
): ThreadPost | undefined {
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `UPDATE thread_posts
       SET status = 'published',
           awaiting_revision = 0,
           root_thread_id = ?,
           last_thread_id = ?,
           permalink = ?,
           affiliate_reply_thread_id = ?,
           auto_link_min_views = COALESCE(?, auto_link_min_views),
           published_at = ?,
           updated_at = ?
       WHERE chat_id = ? AND id = ?`
    )
    .run(
      data.rootThreadId,
      data.lastThreadId,
      data.permalink ?? null,
      data.affiliateReplyThreadId ?? null,
      data.autoLinkMinViews ?? null,
      now,
      now,
      chatId,
      id
    );
  if (res.changes === 0) return undefined;
  return getThreadPostById(db, chatId, id);
}

export function markThreadAffiliateReplyPosted(
  db: AppDatabase,
  id: number,
  affiliateReplyThreadId: string
): void {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE thread_posts
     SET affiliate_reply_thread_id = ?, updated_at = ?
     WHERE id = ?`
  ).run(affiliateReplyThreadId, now, id);
}

export function updateThreadPostMetrics(
  db: AppDatabase,
  id: number,
  metrics: { views: number; likes: number; replies: number; reposts: number }
): void {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE thread_posts
     SET views = ?, likes = ?, replies_count = ?, reposts = ?, last_metrics_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    metrics.views,
    metrics.likes,
    metrics.replies,
    metrics.reposts,
    now,
    now,
    id
  );
}

export function listPublishedPostsPendingAutoLink(db: AppDatabase): ThreadPost[] {
  const rows = db
    .prepare(
      `SELECT * FROM thread_posts
       WHERE status = 'published'
         AND root_thread_id IS NOT NULL
         AND affiliate_reply_text IS NOT NULL
         AND affiliate_reply_text != ''
         AND affiliate_reply_thread_id IS NULL
       ORDER BY id ASC`
    )
    .all() as RawThreadPost[];
  return rows.map(mapThreadPost);
}

export function listTopPerformingPosts(
  db: AppDatabase,
  chatId: string,
  limit = 5
): ThreadPost[] {
  const rows = db
    .prepare(
      `SELECT * FROM thread_posts
       WHERE chat_id = ? AND status = 'published'
       ORDER BY views DESC, likes DESC, id DESC
       LIMIT ?`
    )
    .all(chatId, limit) as RawThreadPost[];
  return rows.map(mapThreadPost);
}

export function pruneOldThreadPosts(db: AppDatabase): number {
  const cutoffIso = new Date(
    Date.now() - 30 * 24 * 60 * 60 * 1000
  ).toISOString();
  return db
    .prepare(
      `DELETE FROM thread_posts WHERE status = 'rejected' AND updated_at < ?`
    )
    .run(cutoffIso).changes;
}
