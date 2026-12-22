import { createHmac, timingSafeEqual } from 'node:crypto';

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
