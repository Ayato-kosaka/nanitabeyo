import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { isAlertEvent } from '@shared/domain/alerts';
import { BusinessTransaction } from '../../../core/business';
import type { DeliveryReport } from '../messaging/delivery/delivery-report';
import { DeliveryResultsService } from '../messaging/delivery/delivery-results.service';
import { MessageRefused, MessageSender } from '../messaging/message-sender';
import { AlertComposer, type AlertPayload } from './alert-composer';

const BATCH = 50;
/** 送信中に落ちたとき、この時間のあとにもう一度送る */
const LEASE_MINUTES = 2;
const KEEP_DAYS = 180;
const GIVE_UP_MS = 60 * 60_000;

type Row = {
  id: string;
  organization_id: string;
  store_id: string | null;
  event: string;
  member_id: string | null;
  recipient_id: string | null;
  payload: AlertPayload;
  created_at: Date;
  send_after: Date;
};

/** #2194 積んである通知のメールを送る。同じ 1 通を 2 台が同時に送らない */
@Injectable()
export class AlertDeliveryService implements OnModuleInit {
  private readonly logger = new Logger(AlertDeliveryService.name);

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly composer: AlertComposer,
    private readonly sender: MessageSender,
    private readonly results: DeliveryResultsService,
  ) {}

  onModuleInit(): void {
    this.results.listen((report) => this.noteResult(report));
  }

  async drain(now = new Date()): Promise<{ sent: number; failed: number }> {
    const total = { sent: 0, failed: 0 };
    for (;;) {
      const rows = await this.claim(now);
      for (const row of rows) {
        const result = await this.deliver(row, now);
        if (result) total[result]++;
      }
      if (rows.length < BATCH) return total;
    }
  }

  private claim(now: Date): Promise<Row[]> {
    return this.transaction.db.$queryRaw<Row[]>`
      WITH due AS (
        SELECT q.id, q.send_after FROM business.alert_deliveries q
        WHERE q.status = 'queued' AND q.channel = 'email' AND q.send_after <= ${now}
        ORDER BY q.send_after, q.id
        LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
      )
      UPDATE business.alert_deliveries t
      SET send_after = ${now}::timestamptz + make_interval(mins => ${LEASE_MINUTES}::int)
      FROM due WHERE t.id = due.id
      RETURNING t.id, t.organization_id, t.store_id, t.event, t.member_id, t.recipient_id, t.payload, t.created_at,
        due.send_after`;
  }

  private async deliver(
    row: Row,
    now: Date,
  ): Promise<'sent' | 'failed' | null> {
    const to = await this.addressOf(row);
    if (!to || !isAlertEvent(row.event)) {
      await this.finish(row.id, 'skipped', 'no_recipient');
      return null;
    }
    try {
      const mail = await this.composer.compose({
        event: row.event,
        storeId: row.store_id,
        payload: row.payload,
      });
      if (!mail) {
        await this.finish(row.id, 'skipped', 'too_late');
        return null;
      }
      await this.sender.send({
        id: row.id,
        storeId: row.store_id ?? row.organization_id,
        channel: 'email',
        to,
        fromName: 'なに食べよ',
        replyTo: null,
        ...mail,
        isDemo: await this.isDemo(row.store_id),
      });
      await this.finish(row.id, 'sent', null);
      return 'sent';
    } catch (error) {
      if (error instanceof MessageRefused) {
        await this.finish(row.id, 'failed', error.reason);
        await this.stopRecipient(row.recipient_id, error.reason);
        return 'failed';
      }
      // 宛先・文面はログに出さない
      this.logger.warn(
        `ALERT_SEND_FAILED ${row.id} ${row.event} ${error instanceof Error ? error.name : 'unknown'}`,
      );
      if (now.getTime() - row.created_at.getTime() < GIVE_UP_MS) return null;
      await this.finish(row.id, 'failed', 'provider_down');
      return 'failed';
    }
  }

  private async isDemo(storeId: string | null): Promise<boolean> {
    if (!storeId) return false;
    const store = await this.transaction.db.stores.findUnique({
      where: { id: storeId },
      select: { is_demo: true },
    });
    return store?.is_demo ?? false;
  }

  /** #2267 送信サービスから届いた結果。不達のときは記録を «送信できなかった» に改め、宛先を停止する */
  private async noteResult(report: DeliveryReport): Promise<boolean> {
    const { db } = this.transaction;
    const row = await db.alert_deliveries.findFirst({
      where: { id: report.messageId, channel: report.channel },
      select: {
        id: true,
        organization_id: true,
        store_id: true,
        recipient_id: true,
      },
    });
    if (!row) return false;
    const isSame = (row.store_id ?? row.organization_id) === report.storeId;
    if (!isSame || !['bounced', 'failed'].includes(report.status)) return true;
    const reason = report.reason ?? 'provider_down';
    const { count } = await db.alert_deliveries.updateMany({
      where: { id: row.id, status: { in: ['queued', 'sent'] } },
      data: { status: 'failed', error_code: reason },
    });
    if (count === 1) await this.stopRecipient(row.recipient_id, reason);
    return true;
  }

  /** 送る直前に見る。積んだ後に、宛先を外した・会社から外れた人へ送らない */
  private async addressOf(row: Row): Promise<string | null> {
    const { db } = this.transaction;
    if (row.recipient_id) {
      const recipient = await db.alert_recipients.findFirst({
        where: {
          id: row.recipient_id,
          verified_at: { not: null },
          stopped_at: null,
        },
        include: { members: { select: { email: true, status: true } } },
      });
      if (!recipient) return null;
      if (!recipient.members) return recipient.email;
      return recipient.members.status === 'active'
        ? recipient.members.email
        : null;
    }
    if (!row.member_id) return null;
    const member = await db.members.findUnique({
      where: { id: row.member_id },
      select: { email: true },
    });
    return member?.email ?? null;
  }

  private async finish(
    id: string,
    status: 'sent' | 'failed' | 'skipped',
    errorCode: string | null,
  ): Promise<void> {
    await this.transaction.db.alert_deliveries.updateMany({
      where: { id, status: 'queued' },
      data: {
        status,
        error_code: errorCode,
        ...(status === 'sent' ? { sent_at: new Date() } : {}),
      },
    });
  }

  /** 古い通知を消す。会社の操作の履歴は別にあるので、通知を残し続けなくてよい */
  async purge(now = new Date()): Promise<{ deleted: number }> {
    const deleted = await this.transaction.db.$executeRaw`
      DELETE FROM business.alert_deliveries q WHERE q.id IN (
        SELECT old.id FROM business.alert_deliveries old
        WHERE old.created_at < ${new Date(now.getTime() - KEEP_DAYS * 86_400_000)}
        LIMIT 20000)`;
    return { deleted };
  }

  /** 届かないアドレスへ送り続けない。設定の画面に「送信できません」と出る */
  private async stopRecipient(id: string | null, reason: string) {
    if (!id || !['address_unknown', 'address_invalid'].includes(reason)) return;
    await this.transaction.db.alert_recipients.updateMany({
      where: { id, stopped_at: null, member_id: null },
      data: { stopped_at: new Date(), stop_reason: 'bounced' },
    });
  }
}
