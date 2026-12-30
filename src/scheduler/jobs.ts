import cron, { type ScheduledTask } from 'node-cron';
import type { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/index.js';
import { listSubscribedChats } from '../db/chats.js';
import { getPendingBillsDue, markBillReminded } from '../db/bills.js';
import {
  completeOrAdvanceReminder,
  computeNextReminderUtcIso,
  getDueReminders,
} from '../db/reminders.js';
import {
  getDueScheduledMessages,
  markScheduledMessageSent,
  pruneOldScheduledMessages,
} from '../db/scheduled-messages.js';
import {
  listAllActivePriceAlerts,
  markPriceAlertTriggered,
} from '../db/price-alerts.js';
import { pruneOldData, saveMessage } from '../db/messages.js';
import { pruneOldGroupLogs } from '../db/group-logs.js';
import {
  pruneOldMessageActions,
  recordMessageAction,
} from '../db/message-actions.js';
import { pruneOldPolls } from '../db/polls.js';
import { pruneOldThreadPosts } from '../db/threads.js';
import type { GowaClient } from '../whatsapp/client.js';
import { getCurrentHour, getTodayDate } from '../utils/date.js';
import { generateBtcAnalysis } from '../services/btc.js';
import { buildDailyReport } from '../services/finance.js';
import { formatBillReminderMessage } from '../services/bills.js';
import {
  fetchSpotPrices,
  formatFiredReminder,
  formatTriggeredPriceAlert,
  isPriceAlertTriggered,
} from '../services/alerts.js';
import {
  createThreadsClientFromConfig,
  runAutoLinkInsightsTick,
  runScheduledThreadsCuratorTick,
} from '../services/threads.js';

interface SchedulerDependencies {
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

  const sendAndRecord = async (
    chatId: string,
    message: string
  ): Promise<string | undefined> => {
    const sent = await gowa.sendMessage({ phone: chatId, message });
    saveMessage(db, {
      chat_id: chatId,
      wa_message_id: sent.messageId ?? null,
      role: 'assistant',
      sender_name: 'Assistant',
      content: message,
      is_broadcast: true,
    });
    return sent.messageId;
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
              const dueBills = getPendingBillsDue(db, chatId, today);
              if (dueBills.length === 0) continue;

              const message = formatBillReminderMessage(dueBills, today);
              const sentId = await sendAndRecord(chatId, message);
              if (sentId) {
                for (const bill of dueBills) {
                  recordMessageAction(db, {
                    chat_id: chatId,
                    bot_wa_id: sentId,
                    entity_type: 'bill_reminder',
                    entity_id: bill.id,
                  });
                }
              }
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

  // 4. Unified minute tick: dynamic user reminders + scheduled outbound messages
  let minuteTickRunning = false;
  tasks.push(
    cron.schedule(
      '* * * * *',
      () => {
        if (minuteTickRunning) return;
        minuteTickRunning = true;
        void (async () => {
          try {
            const nowUtcIso = new Date().toISOString();

            const due = getDueReminders(db, nowUtcIso);
            if (due.length > 0) {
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
                  const sentId = await sendAndRecord(reminder.chat_id, message);
                  if (sentId) {
                    recordMessageAction(db, {
                      chat_id: reminder.chat_id,
                      bot_wa_id: sentId,
                      entity_type: 'fired_reminder',
                      entity_id: reminder.id,
                      meta: reminder.message,
                    });
                  }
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
            }

            const dueOutbound = getDueScheduledMessages(db, nowUtcIso);
            if (dueOutbound.length > 0) {
              console.log(
                `[scheduler:outbound] Sending ${dueOutbound.length} due scheduled message(s)`
              );
              for (const item of dueOutbound) {
                try {
                  await gowa.sendMessage({
                    phone: item.target_jid,
                    message: item.message,
                  });
                  markScheduledMessageSent(db, item.id);
                  const preview =
                    item.message.length > 80
                      ? `${item.message.slice(0, 80)}...`
                      : item.message;
                  await sendAndRecord(
                    item.requester_chat_id,
                    `📨 *Pesan Terjadwal Terkirim* (#${item.id})\n• Tujuan: *${item.target_label}*\n• Isi: _"${preview}"_`
                  );
                } catch (err) {
                  console.error(
                    `[scheduler:outbound] Failed sending scheduled message #${item.id}:`,
                    err
                  );
                }
              }
            }
          } finally {
            minuteTickRunning = false;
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

  // 6. Threads Hybrid Auto-Link Affiliate Watcher (every 15 minutes; zero network calls if idle)
  const threadsClient = createThreadsClientFromConfig(config);
  let threadsAutoLinkRunning = false;
  tasks.push(
    cron.schedule(
      '*/15 * * * *',
      () => {
        if (threadsAutoLinkRunning) return;
        threadsAutoLinkRunning = true;
        void (async () => {
          try {
            const res = await runAutoLinkInsightsTick({
              db,
              gowa,
              threads: threadsClient,
              maxWaitMinutes: config.threadsAutoLinkMaxWaitMinutes ?? 30,
            });
            if (res.autoLinked > 0) {
              console.log(
                `[scheduler:threads] Auto-linked ${res.autoLinked}/${res.checked} published post(s)`
              );
            }
          } finally {
            threadsAutoLinkRunning = false;
          }
        })();
      },
      cronOpts
    )
  );

  // 7. Multi-Slot Threads Shopee Autopilot (runs at each hour in THREADS_SCHEDULE_HOURS, default 8,13,20)
  const scheduleHours = new Set(config.threadsScheduleHours ?? [8, 13, 20]);
  let lastRunSlotKey = '';
  tasks.push(
    cron.schedule(
      '0 * * * *',
      () => {
        const hour = getCurrentHour(config.timezone);
        if (!scheduleHours.has(hour)) return;
        const slotKey = `${getTodayDate(config.timezone)}:${hour}`;
        if (lastRunSlotKey === slotKey) return;
        lastRunSlotKey = slotKey;

        void (async () => {
          const count = await runScheduledThreadsCuratorTick({
            db,
            gowa,
            ai,
            threads: threadsClient,
            model: config.geminiModel,
            timeZone: config.timezone,
            autoLinkMinViews: config.threadsAutoLinkMinViews ?? 50,
            maxWaitMinutes: config.threadsAutoLinkMaxWaitMinutes ?? 30,
          });
          if (count > 0) {
            console.log(
              `[scheduler:threads] Processed ${count} scheduled autopilot/review slot(s) (${slotKey})`
            );
          }
        })();
      },
      cronOpts
    )
  );

  // 8. Daily SQLite cleanup at 03:00
  tasks.push(
    cron.schedule(
      '0 3 * * *',
      () => {
        try {
          const res = pruneOldData(db);
          const deletedGroupLogs = pruneOldGroupLogs(db);
          const deletedActions = pruneOldMessageActions(db);
          const deletedPolls = pruneOldPolls(db);
          const deletedScheduled = pruneOldScheduledMessages(db);
          const deletedThreads = pruneOldThreadPosts(db);
          console.log(
            `[scheduler:cleanup] Pruned webhooks=${res.deletedWebhooks} messages=${res.deletedMessages} groupLogs=${deletedGroupLogs} actions=${deletedActions} polls=${deletedPolls} scheduled=${deletedScheduled} rejectedThreads=${deletedThreads}`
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
