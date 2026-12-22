import cron, { type ScheduledTask } from 'node-cron';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/index.js';
import { listSubscribedChats } from '../db/chats.js';
import { markBillReminded } from '../db/bills.js';
import {
  completeOrAdvanceReminder,
  computeNextReminderUtcIso,
  getDueReminders,
} from '../db/reminders.js';
import {
  listAllActivePriceAlerts,
  markPriceAlertTriggered,
} from '../db/price-alerts.js';
import { pruneOldData, saveMessage } from '../db/messages.js';
import { pruneOldGroupLogs } from '../db/group-logs.js';
import type { GowaClient } from '../whatsapp/client.js';
import { getCurrentHour, getTodayDate } from '../utils/date.js';
import { generateBtcAnalysis } from '../services/btc.js';
import { buildDailyReport } from '../services/finance.js';
import {
  formatBillReminderMessage,
  getDueRemindersForChat,
} from '../services/bills.js';
import {
  fetchSpotPrices,
  formatFiredReminder,
  formatTriggeredPriceAlert,
  isPriceAlertTriggered,
} from '../services/alerts.js';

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
      is_broadcast: true,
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

  // 4. Dynamic user reminders (checked every minute; indexed SQLite lookup)
  let reminderTickRunning = false;
  tasks.push(
    cron.schedule(
      '* * * * *',
      () => {
        if (reminderTickRunning) return;
        reminderTickRunning = true;
        void (async () => {
          try {
            const nowUtcIso = new Date().toISOString();
            const due = getDueReminders(db, nowUtcIso);
            if (due.length === 0) return;

            console.log(`[scheduler:reminders] Firing ${due.length} due reminder(s)`);
            for (const reminder of due) {
              try {
                const nextRemindAt = computeNextReminderUtcIso(
                  reminder,
                  config.timezone,
                  nowUtcIso
                );
                const message = formatFiredReminder(
                  reminder,
                  nextRemindAt,
                  config.timezone
                );
                await sendAndRecord(reminder.chat_id, message);
                completeOrAdvanceReminder(
                  db,
                  reminder,
                  config.timezone,
                  nowUtcIso
                );
              } catch (err) {
                console.error(
                  `[scheduler:reminders] Failed firing reminder #${reminder.id}:`,
                  err
                );
              }
            }
          } finally {
            reminderTickRunning = false;
          }
        })();
      },
      cronOpts
    )
  );

  // 5. Crypto Price Alerts (checked every 5 minutes; zero network calls if no active alerts)
  let alertTickRunning = false;
  tasks.push(
    cron.schedule(
      '*/5 * * * *',
      () => {
        if (alertTickRunning) return;
        alertTickRunning = true;
        void (async () => {
          try {
            const activeAlerts = listAllActivePriceAlerts(db);
            if (activeAlerts.length === 0) return;

            const symbols = activeAlerts.map((a) => a.symbol);
            const prices = await fetchSpotPrices(symbols);
            if (prices.size === 0) return;

            let triggeredCount = 0;
            for (const alert of activeAlerts) {
              const currentPrice = prices.get(alert.symbol);
              if (currentPrice === undefined) continue;
              if (!isPriceAlertTriggered(alert, currentPrice)) continue;

              try {
                const message = formatTriggeredPriceAlert(alert, currentPrice);
                await sendAndRecord(alert.chat_id, message);
                markPriceAlertTriggered(db, alert.id);
                triggeredCount += 1;
              } catch (err) {
                console.error(
                  `[scheduler:alerts] Failed sending alert #${alert.id}:`,
                  err
                );
              }
            }
            if (triggeredCount > 0) {
              console.log(
                `[scheduler:alerts] Triggered ${triggeredCount}/${activeAlerts.length} alert(s)`
              );
            }
          } catch (err) {
            console.error('[scheduler:alerts] Price check failed:', err);
          } finally {
            alertTickRunning = false;
          }
        })();
      },
      cronOpts
    )
  );

  // 6. Daily SQLite cleanup at 03:00
  tasks.push(
    cron.schedule(
      '0 3 * * *',
      () => {
        try {
          const res = pruneOldData(db);
          const deletedGroupLogs = pruneOldGroupLogs(db);
          console.log(
            `[scheduler:cleanup] Pruned webhooks=${res.deletedWebhooks} messages=${res.deletedMessages} groupLogs=${deletedGroupLogs}`
          );
        } catch (err) {
          console.error('[scheduler:cleanup] Failed pruning old data:', err);
        }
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
