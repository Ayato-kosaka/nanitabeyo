// api/src/v1/notifications/notifications.repository.ts
//
// 🎯 目的
//   • 通知関連の Prisma アクセスを集約
//   • キーセットページング、未読数カウント、カーソル更新を提供
//

import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../../shared/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AppLoggerService } from '../../core/logger/logger.service';
import type {
  NotificationBooking,
  NotificationReviewComment,
} from '@shared/v1/res';
import { COMMENT_NOTICE } from '@shared/domain/reviewComment';
import { toInstant } from '@shared/domain/serviceDate';
import { PrismaNotifications } from '../../../../shared/converters/convert_notifications';
import { STORE_NAME, storeNameOf } from '../business/stores/store-name';
import { isStoreMedia } from '../dish-media/store-media';
import { findNotifiedComments } from '../review-comments/comment-recipients';
import { UserBlocks } from '../user-blocks/user-blocks.service';

@Injectable()
export class NotificationsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLoggerService,
    private readonly blocks: UserBlocks,
  ) {}

  /**
   * #2402 ブロックのために、受信者に表示しない通知の ID。一覧・未読の件数・プッシュ通知のすべてで使う。
   *
   * 【設計】
   * - 相手の全員が、ブロックの関係にある人の通知を表示しない。相手のいない通知（予約・店舗の返信など）は除かない。
   * - 対象のレビューか、レビューの写真が、ブロックの関係にある人のものである通知も表示しない。写真の場所に
   *   「削除されました」と表示すると、相手が居ることが分かるため、項目ごと除く。店舗の返信は、レビューを表示していれば残す。
   * - 通知の行は変えない。ブロックを取り消すと、元のとおりに表示する。
   */
  async findHiddenNotificationIds(
    recipientId: string,
    /** 1 件だけを調べるときの通知の ID */
    only?: string,
  ): Promise<string[]> {
    const blockedIds = [...(await this.blocks.of(recipientId))];
    if (blockedIds.length === 0) return [];
    const isBlocked = (author: Prisma.Sql) =>
      Prisma.sql`${author} = ANY(${blockedIds}::uuid[])`;
    const rows = await this.prisma.prisma.$queryRaw<{ id: string }[]>`
      SELECT notice.id FROM notification_recipients recipient
      JOIN notifications notice ON notice.id = recipient.notification_id
      LEFT JOIN dish_review_comments comment
        ON notice.target_table = ${COMMENT_NOTICE} AND comment.id = notice.target_id
      LEFT JOIN dish_reviews review
        ON review.id = CASE notice.target_table WHEN 'dish_reviews' THEN notice.target_id ELSE comment.dish_review_id END
      LEFT JOIN dish_media dm ON dm.id = review.created_dish_media_id
      WHERE recipient.recipient_id = ${recipientId}::uuid
        ${only ? Prisma.sql`AND notice.id = ${only}::uuid` : Prisma.empty}
        AND (${isBlocked(Prisma.sql`review.user_id`)}
          OR (notice.actor_ids <> '{}' AND (notice.actor_ids <@ ${blockedIds}::uuid[]
            OR (${isBlocked(Prisma.sql`dm.user_id`)} AND NOT (${isStoreMedia()})))))`;
    return rows.map(({ id }) => id);
  }

  private async whereShownTo(
    recipientId: string,
  ): Promise<Prisma.notification_recipientsWhereInput> {
    const hidden = await this.findHiddenNotificationIds(recipientId);
    return hidden.length === 0 ? {} : { notification_id: { notIn: hidden } };
  }

  /**
   * 通知一覧を取得（キーセットページング）
   * @param recipientId 受信者ID
   * @param cursor ページングカーソル（形式: {thread_updated_at}_{notificationId}）
   * @param limit 取得件数
   * #479 【設計】limit+1 方式でページ終端を正確に判定
   */
  async findNotificationsByRecipient(
    recipientId: string,
    cursor: string | null,
    limit: number,
  ): Promise<{
    items: { notifications: PrismaNotifications }[];
    nextCursor: string | null;
  }> {
    let afterThreadUpdatedAt: Date | null = null;
    let afterId: string | null = null;

    if (cursor) {
      const parts = cursor.split('_');
      if (parts.length !== 2) {
        throw new Error(
          'Invalid cursor format. Expected: {thread_updated_at}_{notificationId}',
        );
      }
      afterThreadUpdatedAt = new Date(parts[0]);
      if (isNaN(afterThreadUpdatedAt.getTime())) {
        throw new Error('Invalid date in cursor');
      }
      afterId = parts[1];
    }

    const where: Prisma.notification_recipientsWhereInput = {
      recipient_id: recipientId,
      ...(await this.whereShownTo(recipientId)),
    };

    // #通知機能 【設計】キーセットページング: (thread_updated_at, notification_id) < (afterThreadUpdatedAt, afterId)
    // スキーマ変更後のフィールドのため型アサーションを使用
    if (afterThreadUpdatedAt && afterId) {
      where.OR = [
        { thread_updated_at: { lt: afterThreadUpdatedAt } } as any,
        {
          thread_updated_at: afterThreadUpdatedAt,
          notification_id: { lt: afterId },
        } as any,
      ];
    }

    // #479 【設計】limit+1 件取得して次ページ存在を判定
    const results = await this.prisma.prisma.notification_recipients.findMany({
      where,
      // #通知機能 【設計】thread_updated_at DESC で最新の更新が先頭に来る
      // スキーマ変更後のフィールドのため型アサーションを使用
      orderBy: [
        { thread_updated_at: 'desc' } as any,
        { notification_id: 'desc' },
      ],
      take: limit + 1,
      include: {
        notifications: true,
      },
    });

    // #479 【設計】limit+1 件取得できた場合のみ nextCursor を返す
    const hasMore = results.length > limit;
    const items = hasMore ? results.slice(0, limit) : results;
    const last = items[items.length - 1];
    const nextCursor =
      hasMore && last
        ? `${(last as any).thread_updated_at?.toISOString() ?? last.created_at.toISOString()}_${last.notification_id}`
        : null;

    // #2402 まとめ表示の人数と名前からも、ブロックの関係にある人を除く
    const blocked = new Set(await this.blocks.of(recipientId));
    return {
      items: items.map((item) => ({
        ...item,
        notifications: {
          ...item.notifications,
          actor_ids: item.notifications.actor_ids.filter(
            (id) => !blocked.has(id),
          ),
        },
      })),
      nextCursor,
    };
  }

  /**
   * 未読数を取得
   * @param recipientId 受信者ID
   * @returns 未読数
   */
  async getUnreadCount(recipientId: string): Promise<number> {
    // user_notification_cursors から last_read_at を取得
    const cursor =
      await this.prisma.prisma.user_notification_cursors.findUnique({
        where: { user_id: recipientId },
      });

    const lastReadAt = cursor?.last_read_at ?? new Date(0); // epoch

    // #通知機能 【設計】thread_updated_at と last_read_at を比較して未読数を算出
    // スキーマ変更後のフィールドのため型アサーションを使用
    const count = await this.prisma.prisma.notification_recipients.count({
      where: {
        recipient_id: recipientId,
        thread_updated_at: { gt: lastReadAt },
        ...(await this.whereShownTo(recipientId)),
      } as any,
    });

    return count;
  }

  /**
   * 一括既読（カーソル更新）
   * @param userId ユーザーID
   */
  async markAllAsRead(userId: string): Promise<Date> {
    const now = new Date();

    await this.prisma.prisma.user_notification_cursors.upsert({
      where: { user_id: userId },
      update: { last_read_at: now },
      create: {
        user_id: userId,
        last_read_at: now,
      },
    });

    return now;
  }

  /**
   * #1506 GRP-04: 投票通知の enrichment 用に、対象セッションの shareToken をまとめて引く。
   * @param sessionIds dish_category_group_vote_sessions.id の配列
   */
  async findGroupVoteSessionsByIds(
    sessionIds: string[],
  ): Promise<{ id: string; share_token: string }[]> {
    if (sessionIds.length === 0) return [];

    return this.prisma.prisma.dish_category_group_vote_sessions.findMany({
      where: { id: { in: sessionIds } },
      select: { id: true, share_token: true },
    });
  }

  /**
   * #2194 予約・空席待ちの通知に添える中身。
   *
   * 【設計】業務用のスキーマは、該当する通知があるときだけ読む。店の機能を入れていない DB でも、
   * これまでの通知の一覧を返せるようにするため。
   */
  async findBookingTargets(
    recipientId: string,
    ids: { reservations: string[]; waitlist: string[] },
  ): Promise<Map<string, NotificationBooking>> {
    const db = this.prisma.prisma;
    const stores = {
      select: {
        display_name: true,
        timezone: true,
        restaurant_id: true,
        restaurants: { select: { name: true } },
      },
    } as const;
    const [reservations, waits] = await Promise.all([
      ids.reservations.length === 0
        ? []
        : db.reservations.findMany({
            where: {
              id: { in: ids.reservations },
              created_by_id: recipientId,
              status: { not: 'deleted' },
            },
            select: {
              id: true,
              start_at: true,
              party_size: true,
              stores_reservations_store_idTostores: stores,
            },
          }),
      ids.waitlist.length === 0
        ? []
        : db.waitlist.findMany({
            where: { id: { in: ids.waitlist } },
            select: {
              id: true,
              service_date: true,
              desired_from: true,
              party_size: true,
              offer_expires_at: true,
              stores,
            },
          }),
    ]);
    const ofStore = (store: (typeof waits)[number]['stores']) => ({
      storeName: store.restaurants?.name ?? store.display_name ?? '',
      restaurantId: store.restaurant_id,
      timeZone: store.timezone,
    });
    return new Map<string, NotificationBooking>([
      ...reservations.map(
        (row) =>
          [
            row.id,
            {
              ...ofStore(row.stores_reservations_store_idTostores),
              startMs: row.start_at.getTime(),
              partySize: row.party_size,
            },
          ] as const,
      ),
      ...waits.map(
        (row) =>
          [
            row.id,
            {
              ...ofStore(row.stores),
              startMs: waitingFromMs(row, row.stores.timezone),
              partySize: row.party_size,
              deadlineMs: row.offer_expires_at?.getTime() ?? null,
            },
          ] as const,
      ),
    ]);
  }

  /** #2377 コメントと返信の通知に添える中身。鍵はコメントの ID。読む人に表示していないコメントは含まない */
  async findCommentTargets(
    recipientId: string,
    commentIds: string[],
  ): Promise<
    Map<
      string,
      { mediaId: string | null; reviewComment: NotificationReviewComment }
    >
  > {
    const db = this.prisma.prisma;
    const comments = await findNotifiedComments(db, recipientId, commentIds);
    const storeIds = comments.flatMap(({ ownerStoreId }) => ownerStoreId ?? []);
    const stores =
      storeIds.length === 0
        ? []
        : await db.stores.findMany({
            where: { id: { in: storeIds } },
            select: { id: true, ...STORE_NAME },
          });
    const names = new Map(
      stores.map((store) => [store.id, storeNameOf(store)] as const),
    );
    return new Map(
      comments.map(({ id, reviewId, mediaId, ownerStoreId }) => [
        id,
        {
          mediaId,
          reviewComment: {
            dishReviewId: reviewId,
            storeName: names.get(ownerStoreId ?? '') ?? null,
          },
        },
      ]),
    );
  }

  /**
   * #2194 出来事 1 件につき 1 行の通知を作る。相手（actor）はいない。同じ鍵の 2 回目は、前の行の ID を返す。
   */
  async createNotice(
    recipientId: string,
    notice: Pick<
      PrismaNotifications,
      'action_type' | 'target_table' | 'target_id' | 'idempotency_key'
    >,
  ): Promise<string> {
    return this.prisma.withTransaction(async (tx) => {
      await tx.notifications.createMany({
        data: { ...notice, actor_ids: [] },
        skipDuplicates: true,
      });
      const { id } = await tx.notifications.findUniqueOrThrow({
        where: { idempotency_key: notice.idempotency_key },
        select: { id: true },
      });
      await tx.notification_recipients.createMany({
        data: {
          notification_id: id,
          recipient_id: recipientId,
          thread_updated_at: new Date(),
        },
        skipDuplicates: true,
      });
      return id;
    });
  }

  /** #2194 相手のいない通知のプッシュを送る権利を、1 回だけ取る（理由は claimPushDelivery と同じ） */
  async claimNoticePush(
    notificationId: string,
    recipientId: string,
  ): Promise<boolean> {
    const { count } =
      await this.prisma.prisma.notification_recipients.updateMany({
        where: {
          notification_id: notificationId,
          recipient_id: recipientId,
          last_pushed_at: null,
        },
        data: { last_pushed_at: new Date() },
      });
    return count === 1;
  }

  /**
   * デバイストークンを登録/更新
   * @param userId ユーザーID
   * @param expoPushToken Expo Push Token
   */
  async upsertDeviceToken(
    userId: string,
    expoPushToken: string,
  ): Promise<void> {
    await this.prisma.prisma.user_device_tokens.upsert({
      where: {
        user_id_expo_push_token: {
          user_id: userId,
          expo_push_token: expoPushToken,
        },
      },
      update: {
        updated_at: new Date(),
      },
      create: {
        user_id: userId,
        expo_push_token: expoPushToken,
        updated_at: new Date(),
      },
    });
  }

  /**
   * ユーザーの全デバイストークンを取得
   * @param userId ユーザーID
   */
  async findDeviceTokensByUser(userId: string): Promise<string[]> {
    const tokens = await this.prisma.prisma.user_device_tokens.findMany({
      where: { user_id: userId },
      select: { expo_push_token: true },
    });

    return tokens.map((t) => t.expo_push_token);
  }

  /**
   * 失効したデバイストークンを削除
   * @param userId ユーザーID
   * @param expoPushTokens 削除するトークンの配列
   */
  async deleteInvalidTokens(
    userId: string,
    expoPushTokens: string[],
  ): Promise<void> {
    if (expoPushTokens.length === 0) return;

    await this.prisma.prisma.user_device_tokens.deleteMany({
      where: {
        user_id: userId,
        expo_push_token: { in: expoPushTokens },
      },
    });
  }

  /**
   * 通知とrecipientを作成（upsert with aggregation）
   * @param tx トランザクションクライアント
   * @param notification 通知ペイロード
   * @param recipientIds 受信者IDの配列
   * @param actorId アクターID
   * @returns 通知ID（新規作成時）または null（既存通知更新時）
   */
  async upsertNotification(
    tx: Prisma.TransactionClient,
    notification: Omit<
      PrismaNotifications,
      'id' | 'created_at' | 'updated_at' | 'actor_ids'
    >,
    recipientIds: string[],
    actorId: string,
  ): Promise<{ notificationId: string; isNew: boolean }> {
    const { idempotency_key, target_table } = notification;

    // 同時に作られた場合は、先の処理の確定を待って 0 件になる。一意制約の違反にすると、
    // 以後の文がすべて失敗し、集約もできない（PostgreSQL はトランザクション全体を中断する）
    const { count } = await tx.notifications.createMany({
      data: { ...notification, actor_ids: [actorId] },
      skipDuplicates: true,
    });
    // 同じ通知への集約を 1 件ずつ順に行う。鍵を取らないと、同時に反応した人が actor_ids から失われる
    const [{ id, actor_ids }] = await tx.$queryRaw<
      { id: string; actor_ids: string[] }[]
    >`
      SELECT id, actor_ids FROM notifications WHERE idempotency_key = ${idempotency_key} FOR UPDATE`;
    const now = new Date();
    if (count > 0) {
      await tx.notification_recipients.createMany({
        data: recipientIds.map((recipientId) => ({
          notification_id: id,
          recipient_id: recipientId,
          thread_updated_at: now,
        })),
        skipDuplicates: true,
      });
      return { notificationId: id, isNew: true };
    }
    // #2377 コメントの通知は、コメント 1 件につき 1 件で、集約する相手がいない。既にある通知への 2 回目は、必ず
    // 送信し直しか再配送である。日時を更新すると、既読の通知が未読に戻る。
    // いいねなどの通知は、再配送と、取り消した後の新しい反応を区別できないため、日時を更新する
    if (target_table === COMMENT_NOTICE)
      return { notificationId: id, isNew: false };

    // #通知機能 【設計】既存通知の場合、actor_ids を更新
    // 1. actorId が既に存在する場合は先頭に移動
    // 2. 存在しない場合は先頭に追加
    // 3. 配列の長さを3に制限
    await tx.notifications.update({
      where: { id },
      data: {
        actor_ids: [
          actorId,
          ...actor_ids.filter((known) => known !== actorId),
        ].slice(0, 3),
        updated_at: now,
      },
    });
    await tx.notification_recipients.updateMany({
      where: { notification_id: id },
      data: { thread_updated_at: now },
    });
    return { notificationId: id, isNew: false };
  }

  /**
   * #1599 **この受取人へ «この actor 分の Push» を送る権利を 1 回だけ取る。**
   *
   * Cloud Tasks は at-least-once 配送で、**ハンドラが成功したのに応答が届かなかった
   * 場合も再実行される**。`upsertNotification` は `idempotency_key` で冪等なので
   * «通知行» は二重にならないが、その後の `sendPushNotification` は無条件に走るため、
   * **同じ Push がユーザーへ 2 回届く**。行の冪等性と配信の冪等性は別の話である。
   *
   * ## なぜ「新規作成のときだけ送る」では駄目なのか
   * `upsertNotification` の戻り値 `isNew` で分岐すると、**同じ投稿への 2 人目以降の
   * いいね通知が丸ごと消える**。`idempotency_key` は
   * (action_type, target_table, target_id) 単位で共有され、2 人目は
   * «既存通知の actor_ids を更新» する経路（isNew: false）に入るためである。
   * 区別すべきは «再配送» と «正当な追加イベント» であって、«新規» と «既存» ではない。
   *
   * ## なぜ既存の列では判別できないのか
   * - `actor_ids` … 先頭 3 件までの MRU リスト。同じ actor の再配送では中身が変わらず、
   *   上限 3 に張り付くと 4 人目以降は件数も変わらない
   * - `thread_updated_at` … 再配送でも毎回 `now()` で更新されるので時刻比較も使えない
   *
   * したがって «誰の分まで送ったか» を持つ列（`last_pushed_actor_id`）を足した
   * （`20260826T0400_add_notification_recipients_last_pushed.sql`）。
   *
   * ## 「送ってから記録する」ではなく「記録できたら送る」
   * 1 文の条件付き UPDATE なので、再配送が同時に 2 本届いても片方しか通らない。
   * 逆順（送ってから記録）にすると、記録の前に落ちた場合にもう一度送ってしまう。
   *
   * ⚠️ Prisma の `updateMany` では書けない。`last_pushed_actor_id` は NULL 許容で、
   * **まだ一度も送っていない行（NULL）も «この actor とは違う» として拾う**必要がある。
   * SQL の `<>` は NULL を落とす（`NULL <> x` は NULL = 偽扱い）ので、
   * それだと **1 回目の Push が誰にも届かない**。`IS DISTINCT FROM` でなければならない。
   * PostgreSQL 16 で ①NULL→A=1 ②Aの再配送=0 ③B=1 ④Bの再配送=0、および
   * `<>` では NULL 行が 0 件・`IS DISTINCT FROM` では 1 件になることを実測して確認した。
   *
   * ## 残る穴（承知のうえ）
   * 持っているのは «最後の 1 件» なので、**A → B → A の再配送**という順に届くと
   * A の分がもう一度送られる（最後が B になっているため）。守りたいのは
   * «同じタスクの直後の再配送» であり、その間に別の actor のジョブが完了する必要がある
   * この順序は稀である。ここを塞ぐには actor ごとに 1 行持つ（＝別テーブル）ことになり、
   * 得られるものに対して重い。migration のヘッダにも同じ判断を書いてある。
   *
   * @returns true = 自分が取れた（送ってよい）/ false = 既にこの actor 分は送信済み
   */
  async claimPushDelivery(
    notificationId: string,
    recipientId: string,
    actorId: string,
  ): Promise<boolean> {
    // withTransaction を通すのは search_path（DB_SCHEMA）を確実に効かせるため。
    // 素の $executeRaw は接続既定のスキーマ解決に依存する
    const updated = await this.prisma.withTransaction(
      (tx) =>
        tx.$executeRaw`
        UPDATE notification_recipients
           SET last_pushed_actor_id = ${actorId}::uuid,
               last_pushed_at       = now()
         WHERE notification_id = ${notificationId}::uuid
           AND recipient_id    = ${recipientId}::uuid
           AND last_pushed_actor_id IS DISTINCT FROM ${actorId}::uuid
      `,
    );

    if (updated === 0) {
      this.logger.log('PushDeliveryAlreadyClaimed', 'claimPushDelivery', {
        notificationId,
        recipientId,
        actorId,
      });
      return false;
    }

    return true;
  }

  /* ------------------------------------------------------------------ */
  /*        #1510 SET-02 通知カテゴリ別の受信設定                        */
  /* ------------------------------------------------------------------ */

  /**
   * ユーザーの受信設定を全件取得（#1510）
   *
   * **行が無いカテゴリは返らない。** 「未設定 = 既定値」の解決は Service 側で行う。
   * ここで既定値を埋めてしまうと「保存済みか未設定か」の情報が失われ、
   * 将来 既定値を変えたときに保存済みの値と区別できなくなる。
   */
  async findNotificationPreferences(
    userId: string,
  ): Promise<{ category: string; enabled: boolean }[]> {
    return this.prisma.prisma.user_notification_preferences.findMany({
      where: { user_id: userId },
      select: { category: true, enabled: true },
    });
  }

  /**
   * 単一カテゴリの受信設定を取得（#1510）
   *
   * @returns 保存済みなら `enabled` の値、**未設定なら `null`**（既定値の解決は呼び出し側）
   */
  async findNotificationPreference(
    userId: string,
    category: string,
  ): Promise<boolean | null> {
    const row =
      await this.prisma.prisma.user_notification_preferences.findUnique({
        where: {
          user_id_category: { user_id: userId, category },
        },
        select: { enabled: true },
      });

    return row?.enabled ?? null;
  }

  /**
   * 受信設定を upsert（#1510）
   *
   * 既定値と同じ値でも行を作る。「明示的にその値を選んだ」ことを残しておくと、
   * 将来カテゴリの既定値を変更したときに、選択済みのユーザーを巻き込まずに済む。
   */
  async upsertNotificationPreference(
    userId: string,
    category: string,
    enabled: boolean,
  ): Promise<void> {
    await this.prisma.prisma.user_notification_preferences.upsert({
      where: {
        user_id_category: { user_id: userId, category },
      },
      create: { user_id: userId, category, enabled },
      update: { enabled, updated_at: new Date() },
    });

    this.logger.debug(
      'NotificationPreferenceUpserted',
      'upsertNotificationPreference',
      { userId, category, enabled },
    );
  }
}

/** 空席待ちの日。時間帯を決めていない待ちは、その営業日の正午として扱う（日付だけを見せる） */
export const waitingFromMs = (
  row: { service_date: Date; desired_from: Date | null },
  timeZone: string,
): number =>
  row.desired_from?.getTime() ??
  toInstant(
    row.service_date.toISOString().slice(0, 10),
    12 * 60,
    timeZone,
  ).getTime();
