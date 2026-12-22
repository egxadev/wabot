import { describe, expect, it } from 'vitest';
import {
  computeWebhookSignature,
  normalizeJid,
  verifyWebhookSignature,
} from '../src/whatsapp/signature.js';

describe('webhook signature verification', () => {
  const secret = 'test-secret-key';
  const body = JSON.stringify({ event: 'message', payload: { id: 'abc', body: 'hi' } });

  it('accepts a valid HMAC-SHA256 signature', () => {
    const sig = computeWebhookSignature(body, secret);
    expect(verifyWebhookSignature(body, sig, secret)).toBe(true);
  });

  it('rejects a signature computed with the wrong secret', () => {
    const sig = computeWebhookSignature(body, 'other-secret');
    expect(verifyWebhookSignature(body, sig, secret)).toBe(false);
  });

  it('rejects a tampered body', () => {
    const sig = computeWebhookSignature(body, secret);
    expect(verifyWebhookSignature(`${body} `, sig, secret)).toBe(false);
  });

  it('rejects missing header or malformed prefix', () => {
    const hexOnly = computeWebhookSignature(body, secret).replace('sha256=', '');
    expect(verifyWebhookSignature(body, undefined, secret)).toBe(false);
    expect(verifyWebhookSignature(body, '', secret)).toBe(false);
    expect(verifyWebhookSignature(body, hexOnly, secret)).toBe(false);
    expect(verifyWebhookSignature(body, 'sha256=deadbeef', secret)).toBe(false);
  });

  it('normalizes device suffixes from WhatsApp JIDs', () => {
    expect(normalizeJid('628123456789:12@s.whatsapp.net')).toBe(
      '628123456789@s.whatsapp.net'
    );
    expect(normalizeJid(' 628123456789@S.WHATSAPP.NET ')).toBe(
      '628123456789@s.whatsapp.net'
    );
  });
});
