import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  REWARD_NOTICE,
  type RewardNoticeData,
  type RewardNoticeKind,
  rewardNoticeText,
} from '@shared/domain/ads/notice';
import { noticeLanguageOf } from '@shared/domain/guestNotice';
import { BusinessTransaction, type Tx } from '../../../core/business';
import {
  enqueueOutbox,
  OutboxDispatcher,
  OutboxRegistry,
} from '../../../core/ledger';
import { NotificationsRepository } from '../../notifications/notifications.repository';
import { NotificationsService } from '../../notifications/notifications.service';

const TOPIC = 'ads.reward_notice';
type Payload = {
  kind: RewardNoticeKind;
  userId: string;
  /** 確定なら募集、取り消しなら除外した成果、振込なら振込の明細。同じ対象には 1 回だけ通知する */
  targetId: string;
};

/**
 * #2280 投稿者への、報酬の確定と振込の通知（プッシュ通知と «お知らせ» の一覧）。
 *
 * 【設計】精算・振込と同じトランザクションで送信待ちに積み、確定した後に送る。
 * 通知の表と配信は、既存のもの（v1/notifications）を使う（v1/guest-notices と同じ）。
 */
@Injectable()
export class RewardNoticesService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly outbox: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
    private readonly notices: NotificationsRepository,
    private readonly modules: ModuleRef,
  ) {}

  onModuleInit(): void {
    this.outbox.handle(TOPIC, ({ payload }) =>
      this.deliver(payload as Payload),
    );
  }

  async queue(
    tx: Tx,
    storeId: string,
    payloads: readonly Payload[],
  ): Promise<void> {
    if (payloads.length === 0) return;
    await enqueueOutbox(
      tx,
      storeId,
      payloads.map((payload) => ({ topic: TOPIC, payload })),
    );
  }

  /** 積んだ通知を送り始める。トランザクションが確定した後に呼ぶ */
  send(): void {
    this.dispatcher.kick();
  }

  private async deliver({ kind, userId, targetId }: Payload): Promise<void> {
    const user = await this.transaction.db.users.findUnique({
      where: { id: userId },
      select: { preferred_locale: true, deleted_at: true },
    });
    if (!user || user.deleted_at) return;
    const notificationId = await this.notices.createNotice(userId, {
      action_type: kind,
      target_table: REWARD_NOTICE,
      target_id: targetId,
      idempotency_key: `${REWARD_NOTICE}:${kind}:${targetId}:${userId}`,
    });
    if (!(await this.notices.claimNoticePush(notificationId, userId))) return;
    // リクエストごとに作られる部品なので、送るときに取り出す（理由は guest-notices.service.ts と同じ）
    const push = await this.modules.resolve(NotificationsService, undefined, {
      strict: false,
    });
    const language = noticeLanguageOf(user.preferred_locale);
    const data: RewardNoticeData = { type: 'rewards', kind };
    await push.sendPushNotification(userId, {
      title: rewardNoticeText('title', language),
      body: rewardNoticeText(kind, language),
      data,
      sound: 'default',
    });
  }
}
