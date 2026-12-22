import cron, { type ScheduledTask } from 'node-cron';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/index.js';
import { listSubscribedChats } from '../db/chats.js';
import { markBillReminded } from '../db/bills.js';
import { saveMessage } from '../db/messages.js';
import type { GowaClient } from '../whatsapp/client.js';
import { getCurrentHour, getTodayDate } from '../utils/date.js';
import { generateBtcAnalysis } from '../services/btc.js';
import { buildDailyReport } from '../services/finance.js';
import {
  formatBillReminderMessage,
  getDueRemindersForChat,
} from '../services/bills.js';

export interface SchedulerDependencies {
  db: AppDatabase;
  gowa: GowaClient;
  ai: GoogleGenAI;
  config: AppConfig;
}

export function startScheduler(deps: SchedulerDependencies): {
  stopAll: () => void;
} {
  const { db, gowa, ai, config } = deps;
  const tasks: ScheduledTask[] = [];
  const cronOpts = { timezone: config.timezone };

  const sendAndRecord = async (chatId: string, message: string): Promise<void> => {
    const sent = await gowa.sendMessage({ phone: chatId, message });
    saveMessage(db, {
      chat_id: chatId,
      wa_message_id: sent.messageId ?? null,
      role: 'assistant',
      sender_name: 'Assistant',
      content: message,
    });
  };

  // 1. BTC Market Analysis every 3 hours
  tasks.push(
    cron.schedule(
      '0 */3 * * *',
      () => {
        void (async () => {
          const targets = listSubscribedChats(db, 'btc');
          if (targets.length === 0) return;

          console.log(`[scheduler:btc] Running for ${targets.length} chat(s)`);
          let sentCount = 0;
          try {
            const analysis = await generateBtcAnalysis(
              ai,
              config.geminiModel,
              config.timezone
            );
            for (const chatId of targets) {
              try {
                await sendAndRecord(chatId, analysis);
                sentCount += 1;
              } catch (err) {
                console.error(`[scheduler:btc] Failed sending to ${chatId}:`, err);
              }
            }
            console.log(`[scheduler:btc] Finished sent=${sentCount}/${targets.length}`);
          } catch (err) {
            console.error('[scheduler:btc] Failed generating analysis:', err);
          }
        })();
      },
      cronOpts
    )
  );

  // 2. Daily Finance Report at 23:00
  tasks.push(
    cron.schedule(
      '0 23 * * *',
      () => {
        void (async () => {
          const targets = listSubscribedChats(db, 'finance_report');
          if (targets.length === 0) return;
          const today = getTodayDate(config.timezone);

          console.log(`[scheduler:finance] Running daily report (${today}) for ${targets.length} chat(s)`);
          let sentCount = 0;
          for (const chatId of targets) {
            try {
              const report = await buildDailyReport(
                db,
                chatId,
                today,
                ai,
                config.geminiModel
              );
              await sendAndRecord(chatId, report);
              sentCount += 1;
            } catch (err) {
              console.error(`[scheduler:finance] Failed sending to ${chatId}:`, err);
            }
          }
          console.log(`[scheduler:finance] Finished sent=${sentCount}/${targets.length}`);
        })();
      },
      cronOpts
    )
  );

  // 3. Bill Payment Reminders (checked hourly from BILL_REMINDER_HOUR onwards)
  tasks.push(
    cron.schedule(
      '0 * * * *',
      () => {
        void (async () => {
          const currentHour = getCurrentHour(config.timezone);
          if (currentHour < config.billReminderHour) return;

          const targets = listSubscribedChats(db, 'bill_reminder');
          if (targets.length === 0) return;
          const today = getTodayDate(config.timezone);

          console.log(`[scheduler:bills] Checking reminders (${today}) for ${targets.length} chat(s)`);
          let sentCount = 0;
          for (const chatId of targets) {
            try {
              const dueBills = getDueRemindersForChat(db, chatId, today);
              if (dueBills.length === 0) continue;

              const message = formatBillReminderMessage(dueBills, today);
              await sendAndRecord(chatId, message);
              markBillReminded(
                db,
                chatId,
                dueBills.map((b) => b.id),
                today
              );
              sentCount += 1;
            } catch (err) {
              console.error(`[scheduler:bills] Failed sending to ${chatId}:`, err);
            }
          }
          console.log(`[scheduler:bills] Finished sent=${sentCount}/${targets.length}`);
        })();
      },
      cronOpts
    )
  );

  console.log(
    `[scheduler] Started (timezone=${config.timezone}, billReminderHour=${config.billReminderHour})`
  );

  return {
    stopAll: () => {
      for (const task of tasks) {
        task.stop();
      }
    },
  };
}
