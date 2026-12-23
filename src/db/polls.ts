import { createHash } from 'node:crypto';
import type { GowaPollPayload } from '../whatsapp/types.js';
import type { AppDatabase } from './index.js';

export type PollKind = 'menu' | 'approval' | 'group_poll';
export type PollStatus = 'open' | 'closed';

export interface StoredPoll {
  poll_wa_id: string;
  chat_id: string;
  kind: PollKind;
  question: string;
  options: string[];
  meta: Record<string, unknown> | null;
  status: PollStatus;
  created_at: string;
}

export interface StoredPollVote {
  chat_id: string;
  poll_wa_id: string;
  voter_jid: string;
  voter_name: string | null;
  selected_options: string[];
  updated_at: string;
}

interface RawPollRow {
  poll_wa_id: string;
  chat_id: string;
  kind: PollKind;
  question: string;
  options_json: string;
  meta_json: string | null;
  status: PollStatus;
  created_at: string;
}

interface RawPollVoteRow {
  chat_id: string;
  poll_wa_id: string;
  voter_jid: string;
  voter_name: string | null;
  selected_json: string;
  updated_at: string;
}

function mapPollRow(row: RawPollRow): StoredPoll {
  return {
    poll_wa_id: row.poll_wa_id,
    chat_id: row.chat_id,
    kind: row.kind,
    question: row.question,
    options: JSON.parse(row.options_json) as string[],
    meta: row.meta_json ? (JSON.parse(row.meta_json) as Record<string, unknown>) : null,
    status: row.status,
    created_at: row.created_at,
  };
}

export function hashPollOption(optionText: string): string {
  return createHash('sha256').update(optionText, 'utf8').digest('hex');
}

export function resolveSelectedPollOptions(
  storedOptions: string[],
  pollPayload: GowaPollPayload | undefined
): string[] {
  if (!pollPayload) return [];

  if (
    Array.isArray(pollPayload.selected_options) &&
    pollPayload.selected_options.length > 0
  ) {
    const valid = pollPayload.selected_options
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (valid.length > 0) return valid;
  }

  if (
    Array.isArray(pollPayload.selected_option_hashes) &&
    pollPayload.selected_option_hashes.length > 0
  ) {
    const wanted = new Set(
      pollPayload.selected_option_hashes.map((h) => h.trim().toLowerCase())
    );
    return storedOptions.filter((opt) => wanted.has(hashPollOption(opt)));
  }

  return [];
}

export function savePoll(
  db: AppDatabase,
  input: {
    poll_wa_id: string;
    chat_id: string;
    kind: PollKind;
    question: string;
    options: string[];
    meta?: Record<string, unknown> | null;
  }
): StoredPoll {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO polls
      (poll_wa_id, chat_id, kind, question, options_json, meta_json, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`
  ).run(
    input.poll_wa_id,
    input.chat_id,
    input.kind,
    input.question.trim(),
    JSON.stringify(input.options),
    input.meta ? JSON.stringify(input.meta) : null,
    now
  );

  return getPollById(db, input.chat_id, input.poll_wa_id)!;
}

export function getPollById(
  db: AppDatabase,
  chatId: string,
  pollWaId: string
): StoredPoll | undefined {
  const row = db
    .prepare(`SELECT * FROM polls WHERE chat_id = ? AND poll_wa_id = ?`)
    .get(chatId, pollWaId) as RawPollRow | undefined;
  return row ? mapPollRow(row) : undefined;
}

export function getLatestGroupPoll(
  db: AppDatabase,
  chatId: string
): StoredPoll | undefined {
  const row = db
    .prepare(
      `SELECT * FROM polls
       WHERE chat_id = ? AND kind = 'group_poll'
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .get(chatId) as RawPollRow | undefined;
  return row ? mapPollRow(row) : undefined;
}

export function closePoll(
  db: AppDatabase,
  chatId: string,
  pollWaId: string
): void {
  db.prepare(
    `UPDATE polls SET status = 'closed' WHERE chat_id = ? AND poll_wa_id = ?`
  ).run(chatId, pollWaId);
}

export function recordPollVote(
  db: AppDatabase,
  input: {
    chat_id: string;
    poll_wa_id: string;
    voter_jid: string;
    voter_name?: string | null;
    selected_options: string[];
  }
): void {
  if (input.selected_options.length === 0) {
    db.prepare(
      `DELETE FROM poll_votes WHERE chat_id = ? AND poll_wa_id = ? AND voter_jid = ?`
    ).run(input.chat_id, input.poll_wa_id, input.voter_jid);
    return;
  }

  db.prepare(
    `INSERT INTO poll_votes (chat_id, poll_wa_id, voter_jid, voter_name, selected_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id, poll_wa_id, voter_jid)
     DO UPDATE SET voter_name = COALESCE(excluded.voter_name, poll_votes.voter_name),
                   selected_json = excluded.selected_json,
                   updated_at = excluded.updated_at`
  ).run(
    input.chat_id,
    input.poll_wa_id,
    input.voter_jid,
    input.voter_name ?? null,
    JSON.stringify(input.selected_options),
    new Date().toISOString()
  );
}

export function getPollVotes(
  db: AppDatabase,
  chatId: string,
  pollWaId: string
): StoredPollVote[] {
  const rows = db
    .prepare(
      `SELECT * FROM poll_votes
       WHERE chat_id = ? AND poll_wa_id = ?
       ORDER BY updated_at ASC`
    )
    .all(chatId, pollWaId) as RawPollVoteRow[];

  return rows.map((r) => ({
    chat_id: r.chat_id,
    poll_wa_id: r.poll_wa_id,
    voter_jid: r.voter_jid,
    voter_name: r.voter_name,
    selected_options: JSON.parse(r.selected_json) as string[],
    updated_at: r.updated_at,
  }));
}

export function pruneOldPolls(
  db: AppDatabase,
  options: { maxAgeDays?: number; now?: Date } = {}
): number {
  const maxAgeDays = options.maxAgeDays ?? 14;
  const now = options.now ?? new Date();
  const cutoffIso = new Date(
    now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000
  ).toISOString();

  const expiredPolls = db
    .prepare(`SELECT chat_id, poll_wa_id FROM polls WHERE created_at < ?`)
    .all(cutoffIso) as Array<{ chat_id: string; poll_wa_id: string }>;

  const delVotes = db.prepare(
    `DELETE FROM poll_votes WHERE chat_id = ? AND poll_wa_id = ?`
  );
  let deleted = 0;
  const tx = db.transaction((rows: Array<{ chat_id: string; poll_wa_id: string }>) => {
    for (const r of rows) {
      deleted += delVotes.run(r.chat_id, r.poll_wa_id).changes;
    }
    deleted += db.prepare(`DELETE FROM polls WHERE created_at < ?`).run(cutoffIso).changes;
  });
  tx(expiredPolls);
  return deleted;
}
