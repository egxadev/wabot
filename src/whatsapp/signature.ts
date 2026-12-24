import { createHmac, timingSafeEqual } from 'node:crypto';
import type { GowaMessagePayload } from './types.js';

export function computeWebhookSignature(
  rawBody: string | Buffer,
  secret: string
): string {
  const digest = createHmac('sha256', secret).update(rawBody).digest('hex');
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;

  const expected = computeWebhookSignature(rawBody, secret);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(signatureHeader.trim(), 'utf8');

  if (expectedBuf.length !== receivedBuf.length) return false;
  return timingSafeEqual(expectedBuf, receivedBuf);
}

export function normalizeJid(jid: string | undefined): string {
  if (!jid) return '';
  return jid.trim().toLowerCase().replace(/:\d+(?=@)/, '');
}

export function extractPhoneFromJid(jid: string | undefined): string {
  const normalized = normalizeJid(jid);
  const atIdx = normalized.indexOf('@');
  const user = atIdx >= 0 ? normalized.slice(0, atIdx) : normalized;
  return user.replace(/\D/g, '');
}

export function resolveSenderName(
  payload: Pick<
    GowaMessagePayload,
    'sender_display_name' | 'from_name' | 'from' | 'chat_id'
  >,
  fallback = 'User'
): string {
  const senderJid =
    payload.from ||
    (payload.chat_id?.endsWith('@g.us') ? undefined : payload.chat_id);
  return (
    payload.sender_display_name?.trim() ||
    payload.from_name?.trim() ||
    extractPhoneFromJid(senderJid) ||
    fallback
  );
}

export function resolveChatPresenceTargets(
  payload: Pick<GowaMessagePayload, 'chat_id' | 'chat_lid' | 'from_lid'>
): { primary: string; fallback?: string } {
  const chatId = normalizeJid(payload.chat_id) || (payload.chat_id ?? '').trim();
  if (chatId.endsWith('@g.us')) {
    return { primary: chatId };
  }

  const lid = normalizeJid(payload.chat_lid) || normalizeJid(payload.from_lid);
  if (lid && lid.endsWith('@lid') && lid !== chatId) {
    return { primary: lid, fallback: chatId };
  }

  return { primary: chatId };
}
