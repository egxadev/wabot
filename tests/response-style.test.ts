import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { GoogleGenAI } from '@google/genai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config.js';
import {
  getSubscription,
  parseResponseStyle,
  RESPONSE_STYLE_META,
  setResponseStyle,
} from '../src/db/chats.js';
import { initDatabase, type AppDatabase } from '../src/db/index.js';
import { handleCommand } from '../src/handlers/commands.js';
import { handlePollVoteEvent } from '../src/handlers/polls.js';
import { AssistantService } from '../src/services/ai.js';
import type { GowaClient } from '../src/whatsapp/client.js';

describe('response style per chat', () => {
  let db: AppDatabase;
  const chatA = '628111@s.whatsapp.net';
  const chatB = '120363222@g.us';

  beforeEach(() => {
    db = initDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('parses style aliases and defaults new chats to kasual', () => {
    expect(getSubscription(db, chatA).response_style).toBe('kasual');
    expect(parseResponseStyle('professional')).toBe('profesional');
    expect(parseResponseStyle('formal')).toBe('profesional');
    expect(parseResponseStyle('santai')).toBe('kasual');
    expect(parseResponseStyle('gen z')).toBe('kasual');
    expect(parseResponseStyle('gaul')).toBe('kasual');
    expect(parseResponseStyle('to the point')).toBe('to_the_point');
    expect(parseResponseStyle('singkat')).toBe('to_the_point');
    expect(parseResponseStyle('jenaka')).toBe('humoris');
    expect(parseResponseStyle('unknown_style')).toBeNull();

    setResponseStyle(db, chatA, 'profesional');
    setResponseStyle(db, chatB, 'humoris');
    expect(getSubscription(db, chatA).response_style).toBe('profesional');
    expect(getSubscription(db, chatB).response_style).toBe('humoris');
  });

  it('switches style via /gaya command, /gaya Poll vote, and shows it in /status', async () => {
    const sendPoll = vi.fn().mockResolvedValue({ messageId: 'POLL-STYLE-1' });
    const sendMessage = vi.fn().mockResolvedValue({ messageId: 'MSG-1' });
    const sendPresence = vi.fn().mockResolvedValue(undefined);
    const sendChatPresence = vi.fn().mockResolvedValue(undefined);
    const gowa = {
      sendPoll,
      sendMessage,
      sendPresence,
      sendChatPresence,
    } as unknown as GowaClient;
    const ai = {} as unknown as GoogleGenAI;
    const config: AppConfig = {
      port: 3000,
      timezone: 'Asia/Jakarta',
      dbPath: ':memory:',
      wapiBaseUrl: 'http://localhost:8090',
      wapiUsername: 'u',
      wapiPassword: 'p',
      wapiDeviceId: 'dev',
      wapiWebhookSecret: '',
      botPhone: '628000',
      botPrefix: '!ai',
      defaultChatId: '',
      allowedChats: [],
      geminiApiKey: 'key',
      geminiModel: 'gemini-2.5-flash',
      geminiTtsModel: 'gemini-2.5-flash-preview-tts',
      geminiTtsVoice: 'Kore',
      billReminderHour: 9,
    };

    // Direct command
    const directRes = await handleCommand({
      db,
      ai,
      gowa,
      model: config.geminiModel,
      timeZone: config.timezone,
      billReminderHour: config.billReminderHour,
      chatId: chatA,
      isGroup: false,
      senderJid: chatA,
      senderName: 'Ega',
      text: '/gaya singkat',
    });
    expect(directRes).toContain('To the Point');
    expect(getSubscription(db, chatA).response_style).toBe('to_the_point');

    // Poll picker
    const pollRes = await handleCommand({
      db,
      ai,
      gowa,
      model: config.geminiModel,
      timeZone: config.timezone,
      billReminderHour: config.billReminderHour,
      chatId: chatA,
      isGroup: false,
      senderJid: chatA,
      senderName: 'Ega',
      text: '/gaya',
    });
    expect(pollRes).toBe('');
    expect(sendPoll).toHaveBeenCalledTimes(1);

    // Vote on Humoris option
    await handlePollVoteEvent(
      { db, gowa, ai, config },
      {
        id: 'VOTE-1',
        chat_id: chatA,
        from: chatA,
        poll: {
          type: 'vote',
          poll_id: 'POLL-STYLE-1',
          selected_options: [RESPONSE_STYLE_META.humoris.pollOption],
        },
      }
    );
    expect(getSubscription(db, chatA).response_style).toBe('humoris');

    // Status reflects updated style
    const statusRes = await handleCommand({
      db,
      ai,
      gowa,
      model: config.geminiModel,
      timeZone: config.timezone,
      billReminderHour: config.billReminderHour,
      chatId: chatA,
      isGroup: false,
      senderJid: chatA,
      senderName: 'Ega',
      text: '/status',
    });
    expect(statusRes).toContain('Humoris');
  });

  it('injects active response style rule into AssistantService systemInstruction', async () => {
    setResponseStyle(db, chatA, 'profesional');
    const generateContent = vi.fn().mockResolvedValue({ text: 'Baik, siap membantu.' });
    const ai = { models: { generateContent } } as unknown as GoogleGenAI;
    const gowa = {} as unknown as GowaClient;

    const assistant = new AssistantService(db, ai, gowa, 'gemini-2.5-flash', 'Asia/Jakarta');
    await assistant.reply({
      chatId: chatA,
      isGroup: false,
      senderJid: chatA,
      senderName: 'Ega',
      userText: 'halo',
    });

    const callArgs = generateContent.mock.calls[0]?.[0] as {
      config?: { systemInstruction?: string };
    };
    expect(callArgs.config?.systemInstruction).toContain('PROFESIONAL');
  });

  it('migrates legacy chat_subscriptions table missing response_style idempotently', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'wa-bot-style-'));
    const legacyPath = join(tmpDir, 'legacy.db');
    try {
      const raw = new Database(legacyPath);
      raw.exec(`
        CREATE TABLE chat_subscriptions (
          chat_id TEXT PRIMARY KEY,
          btc_enabled INTEGER NOT NULL DEFAULT 0,
          finance_report_enabled INTEGER NOT NULL DEFAULT 0,
          bill_reminder_enabled INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        );
        INSERT INTO chat_subscriptions (chat_id, btc_enabled, finance_report_enabled, bill_reminder_enabled, updated_at)
        VALUES ('${chatA}', 1, 1, 1, '2026-12-20T00:00:00.000Z');
      `);
      raw.close();

      const migrated = initDatabase(legacyPath);
      expect(getSubscription(migrated, chatA).response_style).toBe('kasual');
      setResponseStyle(migrated, chatA, 'to_the_point');
      migrated.close();

      const reopened = initDatabase(legacyPath);
      expect(getSubscription(reopened, chatA).response_style).toBe('to_the_point');
      reopened.close();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
