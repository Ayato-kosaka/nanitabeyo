import { Injectable } from '@nestjs/common';
import type {
  AlertRecipientResult,
  AlertSettings,
} from '@shared/contracts/alerts';
import {
  type AlertEvent,
  ALERTS,
  type AlertRuleRow,
  DAILY_LIST_LEAD_MINUTES,
  ruleOf,
  sendsEmail,
  STORE_ALERT_EVENTS,
  unreachableAlerts,
} from '@shared/domain/alerts';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { MessageSender } from '../messaging/message-sender';
import { profileUserId } from '../stores/store-actor';
import { AlertRecipientsService } from './alert-recipients.service';

/** 開店の時刻がまだ決まっていない店舗の、毎朝の予約一覧の時刻 */
const FALLBACK_DAILY_MINUTE = 9 * 60;

/** #2194 店舗ごとの通知の設定。既定は shared/domain/alerts.ts、DB には店舗が変えた分だけ */
@Injectable()
export class AlertSettingsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly recipients: AlertRecipientsService,
    private readonly sender: MessageSender,
    private readonly audit: AuditService,
  ) {}

  async read(store: StoreContext): Promise<AlertSettings> {
    const { db } = this.transaction;
    const [rows, recipients, earliest] = await Promise.all([
      readRules(db, store.storeId),
      this.recipients.list(db, store),
      db.service_periods.aggregate({
        where: { store_id: store.storeId, is_active: true },
        _min: { start_minute: true },
      }),
    ]);
    return {
      isPractice: this.sender.practiceChannels.includes('email'),
      rules: STORE_ALERT_EVENTS.map((event) => {
        const rule = ruleOf(event);
        return {
          event,
          group: rule.group,
          isFixed: rule.email === 'always',
          sendsEmail: sendsEmail(event, rows),
          isTimed: rule.isTimed === true,
          sendAtMinute:
            rows.find((row) => row.event === event)?.sendAtMinute ?? null,
        };
      }),
      recipients,
      defaultDailyMinute: defaultDailyMinute(earliest._min.start_minute),
      unreachable: unreachableAlerts(
        recipients.filter((row) => !row.isStopped),
      ),
    };
  }

  async setRule(
    store: StoreContext,
    actor: ActorContext,
    event: AlertEvent,
    input: { sendsEmail: boolean; sendAtMinute: number | null },
  ): Promise<void> {
    const rule = ruleOf(event);
    if (ALERTS[event].to !== 'store' || rule.email === 'always') {
      throw unprocessable('ALERT_FIXED');
    }
    const data = {
      channels: input.sendsEmail ? ['email'] : [],
      send_at_minute: rule.isTimed ? input.sendAtMinute : null,
      updated_by: profileUserId(actor),
      updated_at: new Date(),
    };
    const key = { store_id: store.storeId, event };
    await this.transaction.run(async (tx) => {
      await tx.alert_rules.upsert({
        where: { store_id_event: key },
        create: { ...key, ...data },
        update: data,
        select: { event: true },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.alert_rule_changed',
        targetType: 'store',
        targetId: store.storeId,
        detail: { event, sendsEmail: input.sendsEmail },
      });
    });
  }

  async addRecipient(
    store: StoreContext,
    actor: ActorContext,
    input: { email: string; events: readonly AlertEvent[] },
  ): Promise<AlertRecipientResult> {
    const { id, mockCode } = await this.recipients.add(
      store,
      actor,
      input.email,
      input.events,
    );
    const recipient = (
      await this.recipients.list(this.transaction.db, store)
    ).find((row) => row.id === id);
    if (!recipient) throw new Error('ALERT_RECIPIENT_MISSING');
    return { recipient, mockCode };
  }
}

export const defaultDailyMinute = (earliest: number | null) =>
  earliest === null
    ? FALLBACK_DAILY_MINUTE
    : Math.max(0, earliest - DAILY_LIST_LEAD_MINUTES);

export async function readRules(
  tx: Tx,
  storeId: string,
): Promise<AlertRuleRow[]> {
  const rows = await tx.alert_rules.findMany({ where: { store_id: storeId } });
  return rows.map((row) => ({
    event: row.event,
    channels: row.channels,
    sendAtMinute: row.send_at_minute,
  }));
}
