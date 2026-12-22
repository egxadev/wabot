import { describe, expect, it, vi } from 'vitest';
import { generateTransactionsCsv } from '../src/services/finance.js';
import { GowaClient } from '../src/whatsapp/client.js';
import { shouldProcessMessage } from '../src/handlers/webhook.js';
import type { Transaction } from '../src/db/transactions.js';
import type { GowaMessagePayload } from '../src/whatsapp/types.js';

describe('generateTransactionsCsv', () => {
  it('generates Excel-safe UTF-8 BOM CSV with escaping and formula neutralization', () => {
    const txs: Transaction[] = [
      {
        id: 1,
        chat_id: 'c1',
        sender_jid: 'u1',
        sender_name: 'Budi',
        type: 'expense',
        amount: 45000,
        category: 'Makanan',
        description: 'Nasi goreng, "spesial"',
        occurred_date: '2026-12-22',
        created_at: '2026-12-22T10:00:00Z',
      },
      {
        id: 2,
        chat_id: 'c1',
        sender_jid: 'u2',
        sender_name: '@admin',
        type: 'income',
        amount: 500000,
        category: '=HYPERLINK("bad")',
        description: '+100 bonus',
        occurred_date: '2026-12-22',
        created_at: '2026-12-22T11:00:00Z',
      },
    ];

    const csv = generateTransactionsCsv(txs);
    expect(csv.startsWith('\uFEFFID,Tanggal,Tipe,Nominal,Kategori,Deskripsi,Pengirim\r\n')).toBe(
      true
    );
    expect(csv).toContain('1,2026-12-22,Pengeluaran,45000,Makanan,"Nasi goreng, ""spesial""",Budi');
    expect(csv).toContain(`2,2026-12-22,Pemasukan,500000,"'=HYPERLINK(""bad"")",'+100 bonus,'@admin`);
  });
});

describe('GowaClient Fase 1 endpoints', () => {
  it('sends reaction to POST /message/{id}/reaction', async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ code: 'SUCCESS' }), { status: 200 }));
    const client = new GowaClient({
      baseUrl: 'https://wapi.example.com',
      username: 'u',
      password: 'p',
      deviceId: 'dev-1',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    await client.sendReaction('628111@s.whatsapp.net', 'MSG-123', '⏳');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://wapi.example.com/message/MSG-123/reaction');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      phone: '628111@s.whatsapp.net',
      emoji: '⏳',
    });
  });

  it('uploads file via multipart POST /send/file', async () => {
    const mockFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ results: { message_id: 'FILE-1' } }), { status: 200 })
    );
    const client = new GowaClient({
      baseUrl: 'https://wapi.example.com',
      username: 'u',
      password: 'p',
      deviceId: 'dev-1',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const res = await client.sendFile({
      phone: '628111@s.whatsapp.net',
      filename: 'laporan.csv',
      content: Buffer.from('a,b\n1,2\n', 'utf8'),
      mimeType: 'text/csv; charset=utf-8',
      caption: 'Laporan bulanan',
    });

    expect(res.messageId).toBe('FILE-1');
    const [url, init] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://wapi.example.com/send/file');
    expect(init.body).toBeInstanceOf(FormData);
    const fd = init.body as FormData;
    expect(fd.get('phone')).toBe('628111@s.whatsapp.net');
    expect(fd.get('caption')).toBe('Laporan bulanan');
    expect(fd.get('file')).toBeInstanceOf(File);
  });

  it('downloads media via GOWA two-step JSON response and strips codec params from MIME', async () => {
    const audioBytes = new Uint8Array([1, 2, 3, 4]);
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/message/VN-1/download')) {
        return new Response(
          JSON.stringify({
            code: 200,
            results: {
              file_path: 'statics/media/628111/voice.ogg',
              file_url: 'http://localhost:8090/statics/media/628111/voice.ogg',
              file_size: 4,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://wapi.example.com/statics/media/628111/voice.ogg') {
        return new Response(audioBytes, {
          status: 200,
          headers: { 'Content-Type': 'audio/ogg; codecs=opus' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const client = new GowaClient({
      baseUrl: 'https://wapi.example.com',
      username: 'u',
      password: 'p',
      deviceId: 'dev-1',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const media = await client.downloadMedia({
      messageId: 'VN-1',
      chatId: '628111@s.whatsapp.net',
      expectedMimeType: 'audio/ogg; codecs=opus',
    });

    expect(media.mimeType).toBe('audio/ogg');
    expect(media.buffer).toEqual(Buffer.from(audioBytes));
  });

  it('rejects oversized media before downloading', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          results: {
            file_path: 'statics/media/huge.pdf',
            file_size: 20 * 1024 * 1024,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const client = new GowaClient({
      baseUrl: 'https://wapi.example.com',
      username: 'u',
      password: 'p',
      deviceId: 'dev-1',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    await expect(
      client.downloadMedia({
        messageId: 'HUGE-1',
        chatId: '628111@s.whatsapp.net',
        maxBytes: 15 * 1024 * 1024,
      })
    ).rejects.toThrow(/melebihi batas/i);
  });
});

describe('shouldProcessMessage with multimodal media', () => {
  const opts = {
    deviceJid: '628111000222@s.whatsapp.net',
    botPhone: '628111000222',
    botPrefix: '!ai',
    allowedChats: [] as string[],
    isBotReplyTarget: (id: string | undefined) => id === 'BOT_MSG',
  };

  it('accepts personal image, audio, and PDF without caption', () => {
    const img: GowaMessagePayload = {
      id: 'M1',
      chat_id: '628999@s.whatsapp.net',
      from: '628999@s.whatsapp.net',
      is_from_me: false,
      media_type: 'image',
      media_info: { mime_type: 'image/jpeg', file_length: 12000 },
      image: 'statics/media/struk.jpg',
    };
    const imgRes = shouldProcessMessage(img, opts);
    expect(imgRes.shouldProcess).toBe(true);
    expect(imgRes.reason).toBe('personal_media');
    expect(imgRes.media?.kind).toBe('image');
    expect(imgRes.cleanedText.length).toBeGreaterThan(10);

    const audio: GowaMessagePayload = {
      id: 'M2',
      chat_id: '628999@s.whatsapp.net',
      from: '628999@s.whatsapp.net',
      is_from_me: false,
      media_type: 'audio',
      media_info: { mime_type: 'audio/ogg; codecs=opus' },
    };
    const audioRes = shouldProcessMessage(audio, opts);
    expect(audioRes.shouldProcess).toBe(true);
    expect(audioRes.media?.kind).toBe('audio');
    expect(audioRes.media?.mimeType).toBe('audio/ogg');

    const pdf: GowaMessagePayload = {
      id: 'M3',
      chat_id: '628999@s.whatsapp.net',
      from: '628999@s.whatsapp.net',
      is_from_me: false,
      media_type: 'document',
      media_info: { mime_type: 'application/pdf', file_name: 'tagihan.pdf' },
    };
    const pdfRes = shouldProcessMessage(pdf, opts);
    expect(pdfRes.shouldProcess).toBe(true);
    expect(pdfRes.media?.kind).toBe('document');
    expect(pdfRes.media?.fileName).toBe('tagihan.pdf');
  });

  it('ignores unsupported non-PDF documents without body', () => {
    const zip: GowaMessagePayload = {
      id: 'M4',
      chat_id: '628999@s.whatsapp.net',
      from: '628999@s.whatsapp.net',
      is_from_me: false,
      media_type: 'document',
      media_info: { mime_type: 'application/zip', file_name: 'archive.zip' },
    };
    const res = shouldProcessMessage(zip, opts);
    expect(res.shouldProcess).toBe(false);
    expect(res.reason).toBe('empty_body');
  });

  it('requires a trigger for group media but passes media when triggered', () => {
    const groupImgNoTrigger: GowaMessagePayload = {
      id: 'G1',
      chat_id: '120363000@g.us',
      from: '628999@s.whatsapp.net',
      is_from_me: false,
      media_type: 'image',
      media_info: { mime_type: 'image/jpeg' },
    };
    expect(shouldProcessMessage(groupImgNoTrigger, opts).shouldProcess).toBe(false);

    const groupImgWithPrefix: GowaMessagePayload = {
      ...groupImgNoTrigger,
      id: 'G2',
      body: '!ai bagi 4 orang struk ini',
    };
    const res = shouldProcessMessage(groupImgWithPrefix, opts);
    expect(res.shouldProcess).toBe(true);
    expect(res.reason).toBe('group_prefix');
    expect(res.cleanedText).toBe('bagi 4 orang struk ini');
    expect(res.media?.kind).toBe('image');

    const groupVnReply: GowaMessagePayload = {
      id: 'G3',
      chat_id: '120363000@g.us',
      from: '628999@s.whatsapp.net',
      is_from_me: false,
      media_type: 'audio',
      replied_to_id: 'BOT_MSG',
    };
    const vnRes = shouldProcessMessage(groupVnReply, opts);
    expect(vnRes.shouldProcess).toBe(true);
    expect(vnRes.reason).toBe('group_reply_to_bot');
    expect(vnRes.media?.kind).toBe('audio');
  });
});
