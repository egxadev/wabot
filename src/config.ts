import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  TIMEZONE: z
    .string()
    .min(1)
    .default('Asia/Jakarta')
    .refine(
      (tz) => {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      },
      { message: 'TIMEZONE must be a valid IANA timezone (e.g. Asia/Jakarta)' }
    ),
  DB_PATH: z.string().min(1).default('./data/assistant.db'),
  WAPI_BASE_URL: z.string().url().transform((v) => v.replace(/\/+$/, '')),
  WAPI_USERNAME: z.string().min(1),
  WAPI_PASSWORD: z.string().min(1),
  WAPI_DEVICE_ID: z.string().min(1),
  WAPI_WEBHOOK_SECRET: z.string().default(''),
  BOT_PHONE: z.string().default(''),
  BOT_PREFIX: z.string().min(1).default('!ai'),
  DEFAULT_CHAT_ID: z.string().default(''),
  ALLOWED_CHATS: z.string().default(''),
  GEMINI_API_KEY: z.string().min(1),
  GEMINI_MODEL: z.string().min(1).default('gemini-2.5-flash'),
  GEMINI_TTS_MODEL: z.string().min(1).default('gemini-2.5-flash-preview-tts'),
  GEMINI_TTS_VOICE: z.string().min(1).default('Kore'),
  BILL_REMINDER_HOUR: z.coerce.number().int().min(0).max(23).default(9),
  THREADS_USER_ID: z.string().default(''),
  THREADS_ACCESS_TOKEN: z.string().default(''),
  THREADS_API_BASE_URL: z
    .string()
    .url()
    .default('https://graph.threads.net/v1.0')
    .transform((v) => v.replace(/\/+$/, '')),
  THREADS_AUTO_LINK_MIN_VIEWS: z.coerce.number().int().min(0).default(50),
  THREADS_AUTO_LINK_MAX_WAIT_MINUTES: z.coerce.number().int().min(0).default(30),
  THREADS_SCHEDULE_HOURS: z.string().default('8,13,20'),
  THREADS_CURATOR_HOUR: z.coerce.number().int().min(0).max(23).optional(),
});

export interface AppConfig {
  port: number;
  timezone: string;
  dbPath: string;
  wapiBaseUrl: string;
  wapiUsername: string;
  wapiPassword: string;
  wapiDeviceId: string;
  wapiWebhookSecret: string;
  botPhone: string;
  botPrefix: string;
  defaultChatId: string;
  allowedChats: string[];
  geminiApiKey: string;
  geminiModel: string;
  geminiTtsModel: string;
  geminiTtsVoice: string;
  billReminderHour: number;
  threadsUserId?: string;
  threadsAccessToken?: string;
  threadsApiBaseUrl?: string;
  threadsAutoLinkMinViews?: number;
  threadsAutoLinkMaxWaitMinutes?: number;
  threadsScheduleHours?: number[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  const allowedChats = parsed.ALLOWED_CHATS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const rawSchedule =
    parsed.THREADS_CURATOR_HOUR !== undefined &&
    !env.THREADS_SCHEDULE_HOURS
      ? String(parsed.THREADS_CURATOR_HOUR)
      : parsed.THREADS_SCHEDULE_HOURS;
  const threadsScheduleHours = Array.from(
    new Set(
      rawSchedule
        .split(',')
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 23)
    )
  ).sort((a, b) => a - b);

  return {
    port: parsed.PORT,
    timezone: parsed.TIMEZONE,
    dbPath: parsed.DB_PATH,
    wapiBaseUrl: parsed.WAPI_BASE_URL,
    wapiUsername: parsed.WAPI_USERNAME,
    wapiPassword: parsed.WAPI_PASSWORD,
    wapiDeviceId: parsed.WAPI_DEVICE_ID,
    wapiWebhookSecret: parsed.WAPI_WEBHOOK_SECRET.trim(),
    botPhone: parsed.BOT_PHONE.replace(/\D/g, ''),
    botPrefix: parsed.BOT_PREFIX.trim(),
    defaultChatId: parsed.DEFAULT_CHAT_ID.trim(),
    allowedChats,
    geminiApiKey: parsed.GEMINI_API_KEY,
    geminiModel: parsed.GEMINI_MODEL,
    geminiTtsModel: parsed.GEMINI_TTS_MODEL,
    geminiTtsVoice: parsed.GEMINI_TTS_VOICE,
    billReminderHour: parsed.BILL_REMINDER_HOUR,
    threadsUserId: parsed.THREADS_USER_ID.trim(),
    threadsAccessToken: parsed.THREADS_ACCESS_TOKEN.trim(),
    threadsApiBaseUrl: parsed.THREADS_API_BASE_URL,
    threadsAutoLinkMinViews: parsed.THREADS_AUTO_LINK_MIN_VIEWS,
    threadsAutoLinkMaxWaitMinutes: parsed.THREADS_AUTO_LINK_MAX_WAIT_MINUTES,
    threadsScheduleHours:
      threadsScheduleHours.length > 0 ? threadsScheduleHours : [8, 13, 20],
  };
}
