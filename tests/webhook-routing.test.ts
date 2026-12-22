import { describe, expect, it } from 'vitest';
import { shouldProcessMessage } from '../src/handlers/webhook.js';
import type { GowaMessagePayload } from '../src/whatsapp/types.js';

const baseOpts = {
  deviceJid: '628111000222:4@s.whatsapp.net',
  botPhone: '628111000222',
  botPrefix: '!ai',
  allowedChats: [] as string[],
  isBotReplyTarget: (id: string | undefined) => id === 'BOT_MSG_ID',
};

function makePayload(overrides: Partial<GowaMessagePayload>): GowaMessagePayload {
  return {
    id: 'MSG1',
    chat_id: '628999888777@s.whatsapp.net',
    from: '628999888777@s.whatsapp.net',
    is_from_me: false,
    body: 'halo bot',
    ...overrides,
  };
}

describe('shouldProcessMessage', () => {
  it('processes personal messages directly', () => {
    const res = shouldProcessMessage(makePayload({ body: 'beli kopi 25rb' }), baseOpts);
    expect(res).toEqual({
      shouldProcess: true,
      isGroup: false,
      cleanedText: 'beli kopi 25rb',
    });
  });

  it('ignores messages sent by the bot itself', () => {
    const res = shouldProcessMessage(makePayload({ is_from_me: true }), baseOpts);
    expect(res.shouldProcess).toBe(false);
  });

  it('ignores status broadcasts and empty bodies', () => {
    expect(
      shouldProcessMessage(makePayload({ chat_id: 'status@broadcast' }), baseOpts)
        .shouldProcess
    ).toBe(false);
    expect(shouldProcessMessage(makePayload({ body: '   ' }), baseOpts).shouldProcess).toBe(
      false
    );
  });

  it('respects ALLOWED_CHATS whitelist when configured', () => {
    const opts = { ...baseOpts, allowedChats: ['628555666777@s.whatsapp.net'] };
    expect(shouldProcessMessage(makePayload({}), opts).shouldProcess).toBe(false);
    expect(
      shouldProcessMessage(
        makePayload({ chat_id: '628555666777@s.whatsapp.net' }),
        opts
      ).shouldProcess
    ).toBe(true);
  });

  it('ignores normal group chatter without trigger', () => {
    const res = shouldProcessMessage(
      makePayload({
        chat_id: '120363000000000000@g.us',
        body: 'makan yuk siang ini',
      }),
      baseOpts
    );
    expect(res).toEqual({ shouldProcess: false, isGroup: true, cleanedText: '' });
  });

  it('triggers in group on slash command', () => {
    const res = shouldProcessMessage(
      makePayload({
        chat_id: '120363000000000000@g.us',
        body: '/btc',
      }),
      baseOpts
    );
    expect(res).toEqual({ shouldProcess: true, isGroup: true, cleanedText: '/btc' });
  });

  it('triggers in group on !ai prefix and strips it', () => {
    const res = shouldProcessMessage(
      makePayload({
        chat_id: '120363000000000000@g.us',
        body: '!AI catat keluar 20rb parkir',
      }),
      baseOpts
    );
    expect(res).toEqual({
      shouldProcess: true,
      isGroup: true,
      cleanedText: 'catat keluar 20rb parkir',
    });
  });

  it('triggers in group when bot is mentioned', () => {
    const res = shouldProcessMessage(
      makePayload({
        chat_id: '120363000000000000@g.us',
        body: '@628111000222 gimana BTC hari ini?',
        mentions: ['628111000222@s.whatsapp.net'],
      }),
      baseOpts
    );
    expect(res).toEqual({
      shouldProcess: true,
      isGroup: true,
      cleanedText: 'gimana BTC hari ini?',
    });
  });

  it('triggers in group when replying to bot by sender JID or stored message ID', () => {
    const bySender = shouldProcessMessage(
      makePayload({
        chat_id: '120363000000000000@g.us',
        body: 'rekap bulan ini dong',
        replied_to_sender: '628111000222@s.whatsapp.net',
      }),
      baseOpts
    );
    expect(bySender.shouldProcess).toBe(true);

    const byId = shouldProcessMessage(
      makePayload({
        chat_id: '120363000000000000@g.us',
        body: 'sudah bayar',
        replied_to_sender: '999999999999@lid',
        replied_to_id: 'BOT_MSG_ID',
      }),
      baseOpts
    );
    expect(byId.shouldProcess).toBe(true);
  });
});
