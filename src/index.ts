import { serve } from '@hono/node-server';
import { GoogleGenAI } from '@google/genai';
import { Hono } from 'hono';
import { loadConfig } from './config.js';
import { initDatabase } from './db/index.js';
import { ensureDefaultChat } from './db/chats.js';
import { GowaClient } from './whatsapp/client.js';
import { AssistantService } from './services/ai.js';
import { registerWebhookRoutes } from './handlers/webhook.js';
import { startScheduler } from './scheduler/jobs.js';

const config = loadConfig();
const db = initDatabase(config.dbPath);

if (config.defaultChatId) {
  ensureDefaultChat(db, config.defaultChatId);
}

const gowa = new GowaClient({
  baseUrl: config.wapiBaseUrl,
  username: config.wapiUsername,
  password: config.wapiPassword,
  deviceId: config.wapiDeviceId,
});

const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
const assistant = new AssistantService(db, ai, gowa, config.geminiModel, config.timezone);

const app = new Hono();
registerWebhookRoutes(app, { db, gowa, ai, assistant, config });

const scheduler = startScheduler({ db, gowa, ai, config });

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
  },
  (info) => {
    console.log(`[server] WhatsApp AI Assistant listening on http://localhost:${info.port}`);
    if (!config.wapiWebhookSecret) {
      console.warn(
        '[server] WAPI_WEBHOOK_SECRET is empty — HMAC signature verification is disabled!'
      );
    }
  }
);

const shutdown = (signal: string) => {
  console.log(`[server] Received ${signal}, shutting down...`);
  scheduler.stopAll();
  server.close(() => {
    db.close();
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
