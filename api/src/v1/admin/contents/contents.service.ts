import { Injectable } from '@nestjs/common';
import type { Page, pageInput } from '@shared/contracts/common';
import type {
  contentReportDecisionInput,
  OpsContent,
  OpsContentKind,
  OpsContentReport,
  OpsContentStop,
  opsContentInput,
  opsQueueInput,
  OpsResolved,
  OpsStoreReport,
  storeReportDecisionInput,
} from '@shared/contracts/ops';
import type {
  ContentReportReasonCode,
  ContentReportTargetType,
} from '@shared/v1/constants/contentReports';
import type { RestaurantReportField } from '@shared/v1/constants/restaurantReports';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  findOwnerIds,
  notFound,
  publishAlert,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { LedgerWriter, OutboxDispatcher } from '../../../core/ledger';
import { StorageService } from '../../../core/storage/storage.service';
import { buildCdnUrlFromPath } from '../../dish-media/dish-media-thumbnail';
import {
  LISTED_MENU_ITEM_OF_DM,
  PUBLISHED_MENU_ITEM_OF_DM,
} from '../../dish-media/store-media';
import {
  deleteMediaStop,
  findMediaStop,
  IS_COVER_OF_STOPPED_VIDEO,
  isStoppedPostSql,
  stopStoreMedia,
} from '../../dish-media/store-media-writes';
import { findOperatorReports } from '../../business/content/operator-reports';
import {
  changeKindOf,
  ReportedChangesService,
} from '../../business/content/reported-changes.service';
import {
  DRAFT_POSTS_OF_CLOSED_OPERATORS,
  lockRelatedPosts,
  publishDraftPosts,
  stopPostOfStore,
} from '../../business/content/store-posts';
import {
  afterCursor,
  VideosService,
  writeCursor,
} from '../../business/content/videos.service';
import {
  IS_STOP_OF_STORE_PHOTO,
  photoFileSql,
  stopStorePhoto,
} from '../../business/media/photo-stops';
import { personOf } from '../../business/media/photos.service';
import { toStoreImage } from '../../business/media/store-image-files';
import { lockStores } from '../../business/stores/store-lock';
import { STORE_NAME, storeNameOf } from '../../business/stores/store-name';
import { isNotClosed } from '../../restaurants/store-overrides';
import { findOperatorNames } from '../operator-names';

type ContentRow = {
  kind: OpsContentKind;
  id: string;
  store_id: string;
  store_name: string;
  title: string | null;
  body: string | null;
  image_path: string | null;
  url: string | null;
  at: Date;
};

/** 写真・動画の画像の保存先。SNS の投稿のサムネイルの複製も、ここにある */
const MEDIA_IMAGE_DM = Prisma.sql`
  CASE WHEN dm.media_type = 'video' OR dm.owner_store_id IS NULL THEN NULLIF(dm.thumbnail_path, '') ELSE dm.media_path END`;
/**
 * 店舗が掲載しているもの。お客様に表示していない下書きと、練習用の店舗は含めない。
 * 解約中の店舗は、再開すると表示に戻るものを含める（契約の状態にかかわらず停止できるようにするため）
 */
const PUBLISHED = Prisma.sql`
  SELECT 'menu_photo' AS kind, dm.id, dm.owner_store_id,
    COALESCE((SELECT rmi.name ${LISTED_MENU_ITEM_OF_DM} LIMIT 1), (SELECT rmi.name ${PUBLISHED_MENU_ITEM_OF_DM} LIMIT 1)) AS title,
    NULL AS body, ${MEDIA_IMAGE_DM} AS image_path, NULL AS url, dm.created_at AS at
  FROM dish_media dm WHERE dm.owner_store_id IS NOT NULL AND dm.deleted_at IS NULL AND (
    EXISTS (SELECT 1 ${LISTED_MENU_ITEM_OF_DM})
    OR (EXISTS (SELECT 1 FROM business.stores store WHERE store.id = dm.owner_store_id AND store.status = 'closed')
      AND EXISTS (SELECT 1 ${PUBLISHED_MENU_ITEM_OF_DM})))
  UNION ALL
  SELECT 'post', dm.id, dm.added_by_store_id, category.labels ->> 'ja', NULL, ${MEDIA_IMAGE_DM}, dmee.canonical_url, dm.created_at
  FROM dish_media dm JOIN dishes dish ON dish.id = dm.dish_id
  LEFT JOIN dish_categories category ON category.id = dish.category_id
  JOIN dish_media_external_embeddings dmee ON dmee.dish_media_id = dm.id
  WHERE dm.deleted_at IS NULL AND (
    EXISTS (SELECT 1 FROM restaurant_profiles page WHERE page.restaurant_id = dish.restaurant_id
      AND page.owner_store_id = dm.added_by_store_id AND page.is_published)
    /* 解約の前に停止し、解約の間に停止を解除した投稿。下書きには無く、再開すると表示に戻る */
    OR EXISTS (SELECT 1 FROM business.stores store WHERE store.id = dm.added_by_store_id
      AND store.restaurant_id = dish.restaurant_id AND store.status = 'closed'))
  UNION ALL
  SELECT 'post', id, store_id, title, NULL, image_path, url, created_at FROM (
    /* 同じ投稿を複数の料理に登録していると、行が分かれる。停止は投稿の単位で行うため、1 件にまとめる */
    SELECT DISTINCT ON (store.id, dmee.provider, dmee.external_content_id) dm.id, store.id AS store_id,
      category.labels ->> 'ja' AS title, ${MEDIA_IMAGE_DM} AS image_path, dmee.canonical_url AS url, dm.created_at
    FROM (SELECT store.id, store.restaurant_id, post FROM business.stores store ${DRAFT_POSTS_OF_CLOSED_OPERATORS}) store
    JOIN dish_media_external_embeddings dmee ON dmee.provider = store.post ->> 'provider'
      AND dmee.external_content_id = store.post ->> 'id'
    JOIN dishes dish ON dish.id = dmee.dish_id AND dish.restaurant_id = store.restaurant_id
    JOIN dish_media dm ON dm.id = dmee.dish_media_id
    LEFT JOIN dish_categories category ON category.id = dish.category_id
    WHERE NOT ${isStoppedPostSql(
      Prisma.sql`store.restaurant_id`,
      Prisma.sql`dmee.provider`,
      Prisma.sql`dmee.external_content_id`,
    )}
      /* 閉店だけの店舗では、追加した投稿の表示が続いている。上の «post» に含まれる */
      AND NOT EXISTS (SELECT 1 FROM dish_media_external_embeddings same JOIN dish_media shown ON shown.id = same.dish_media_id
        WHERE same.provider = dmee.provider AND same.external_content_id = dmee.external_content_id
          AND shown.added_by_store_id = store.id AND shown.deleted_at IS NULL)
    ORDER BY store.id, dmee.provider, dmee.external_content_id, dm.created_at, dm.id) closed_post
  UNION ALL
  SELECT 'photo', id, owner_store_id, caption, NULL, image_path, NULL, created_at
  FROM restaurant_photos WHERE is_published
  UNION ALL
  SELECT 'news', id, owner_store_id, title, body, image_path, NULL, updated_at
  FROM restaurant_news WHERE is_published AND ends_at > now()
  UNION ALL
  SELECT 'reply', id, owner_store_id, NULL, body, NULL, NULL, updated_at
  FROM dish_review_comments WHERE owner_store_id IS NOT NULL AND deleted_at IS NULL`;

/** 停止した写真・動画・投稿の行。同じものを複数の料理に登録していた場合は、最初の 1 行とする。`stop` は restaurant_media_stops */
const STOPPED_MEDIA = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT ${MEDIA_IMAGE_DM} AS image_path, dmee.canonical_url AS url, category.labels ->> 'ja' AS title, dm.created_at
    FROM dish_media dm JOIN dishes dish ON dish.id = dm.dish_id
    LEFT JOIN dish_categories category ON category.id = dish.category_id
    LEFT JOIN dish_media_external_embeddings dmee ON dmee.dish_media_id = dm.id
    WHERE dish.restaurant_id = stop.restaurant_id AND (
      (dm.owner_store_id = stop.owner_store_id AND dm.media_path = stop.media_path)
      OR (dmee.provider = stop.provider AND dmee.external_content_id = stop.external_content_id))
    UNION ALL
    SELECT photo.image_path, NULL, photo.caption, photo.created_at FROM restaurant_photos photo
    WHERE photo.owner_store_id = stop.owner_store_id AND ${photoFileSql(Prisma.sql`photo.image_path`)} = stop.media_path
    ORDER BY created_at LIMIT 1
  ) media ON true`;
const STOPPED_KIND = Prisma.sql`
  CASE WHEN stop.owner_store_id IS NULL THEN 'post' WHEN ${IS_STOP_OF_STORE_PHOTO} THEN 'photo' ELSE 'menu_photo' END`;
/** 店舗が送信できる動画の形式（menu-media.service.ts の isOwnUpload） */
const VIDEO_FILE = /\.(mp4|mov)$/;

/** 店舗への通知に書く対象。返信は題名が無いため、本文の先頭とする */
const subjectOf = (
  row:
    | { title: string | null; url: string | null; body?: string | null }
    | undefined,
): string | null =>
  [row?.title ?? row?.body?.slice(0, SUBJECT_LENGTH), row?.url]
    .filter(Boolean)
    .join(' ') || null;
const SUBJECT_LENGTH = 60;

/**
 * #2194 掲載内容の審査。店舗が公開した内容と、口コミ・投稿・店舗情報への報告。
 *
 * 【設計】
 * - 店舗の掲載は、公開の前に止めない（公開後に確認する）。止めたときは、理由を必ず店舗のオーナーへ知らせる。
 * - 利用者の口コミ・投稿は、ここから削除しない。削除は取り消せず、通報だけを根拠に消すと、低い評価を
 *   消すための通報が増える。運営は「掲載を継続する」か「責任者に確認を依頼する」までを決める。
 * - 口コミへのコメントと店舗の返信は、通報を確認した上で、ここから削除できる（論理削除）。
 */
@Injectable()
export class ContentsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly videos: VideosService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly reported: ReportedChangesService,
    private readonly ledger: LedgerWriter,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  async published(
    input: z.output<typeof opsContentInput>,
  ): Promise<Page<OpsContent>> {
    const rows = await this.transaction.db.$queryRaw<ContentRow[]>`
      SELECT content.kind, content.id, content.owner_store_id AS store_id, content.title, content.body,
        content.image_path, content.url, content.at, COALESCE(store.display_name, restaurant.name, '') AS store_name
      FROM (${PUBLISHED}) content
      JOIN business.stores store ON store.id = content.owner_store_id
      LEFT JOIN restaurants restaurant ON restaurant.id = store.restaurant_id
      WHERE store.verification_status = 'verified'
        ${input.kind ? Prisma.sql`AND content.kind = ${input.kind}` : Prisma.empty}
        ${afterCursor(input.cursor, Prisma.sql`content.at`, Prisma.sql`content.id`)}
      ORDER BY date_trunc('milliseconds', content.at) DESC, content.id DESC LIMIT ${input.limit + 1}`;
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        kind: row.kind,
        id: row.id,
        storeId: row.store_id,
        storeName: row.store_name,
        title: row.title,
        body: row.body,
        imageUrl: this.imageUrlOf(row),
        url: row.url,
        publishedMs: row.at.getTime(),
      })),
      nextCursor:
        rows.length > input.limit && last
          ? writeCursor(last.at, last.id)
          : null,
    };
  }

  async unpublish(
    kind: OpsContentKind,
    id: string,
    actor: ActorContext,
    reason: string,
  ): Promise<void> {
    await this.transaction.run((tx) =>
      this.stop(tx, kind, id, { personId: personOf(actor), reason }),
    );
  }

  /** 公開を止めて、理由を店舗のオーナーへ知らせる */
  private async stop(
    tx: Tx,
    kind: OpsContentKind,
    id: string,
    by: { personId: string; reason: string },
  ): Promise<void> {
    const { reason } = by;
    // 停止すると料理との対応が外れるため、料理名は先に読む
    const [content] = await tx.$queryRaw<
      Pick<ContentRow, 'title' | 'body' | 'url'>[]
    >`
      SELECT title, body, url FROM (${PUBLISHED}) content
      WHERE kind = ${kind} AND id = ${id}::uuid LIMIT 1`;
    const storeId = await this.hide(tx, kind, id, by);
    const store = await tx.stores.findUniqueOrThrow({
      where: { id: storeId },
      select: { organization_id: true },
    });
    const change = {
      organizationId: store.organization_id,
      storeId,
    };
    await this.audit.record(tx, {
      ...change,
      action: 'content.unpublished',
      targetType: kind,
      targetId: id,
      detail: { reason },
    });
    await publishAlert(tx, {
      ...change,
      event: 'store.review',
      memberIds: await findOwnerIds(tx, store.organization_id),
      params: {
        action: 'content.unpublished',
        contentKind: kind,
        subject: subjectOf(content),
        body: reason,
      },
      key: `${kind}:${id}:${Date.now()}`,
    });
  }

  /** 停止中の料理の写真・動画、店舗の写真、SNS の投稿 */
  async stops({
    cursor,
    limit,
  }: z.output<typeof pageInput>): Promise<Page<OpsContentStop>> {
    const rows = await this.transaction.db.$queryRaw<
      {
        id: string;
        kind: OpsContentStop['kind'];
        store_name: string;
        title: string | null;
        image_path: string | null;
        media_path: string | null;
        url: string | null;
        reason: string | null;
        stopped_at: Date;
        stopped_by: string | null;
      }[]
    >`
      SELECT stop.id, ${STOPPED_KIND} AS kind, COALESCE(store.display_name, restaurant.name) AS store_name,
        media.title, media.image_path, stop.media_path, media.url, stop.reason, stop.stopped_at, stop.stopped_by
      FROM restaurant_media_stops stop
      JOIN restaurants restaurant ON restaurant.id = stop.restaurant_id
      LEFT JOIN business.stores store ON store.id = stop.owner_store_id
      ${STOPPED_MEDIA}
      WHERE NOT ${IS_COVER_OF_STOPPED_VIDEO}
        AND NOT (${IS_STOP_OF_STORE_PHOTO} AND media.image_path IS NULL)
        ${afterCursor(cursor, Prisma.sql`stop.stopped_at`, Prisma.sql`stop.id`)}
      ORDER BY date_trunc('milliseconds', stop.stopped_at) DESC, stop.id DESC LIMIT ${limit + 1}`;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const names = await findOperatorNames(
      this.transaction.db,
      page.map((row) => row.stopped_by),
    );
    return {
      items: page.map((row) => {
        const isVideo = VIDEO_FILE.test(row.media_path ?? '');
        // 料理の写真の行が無い場合も、停止したファイルは記録から特定できる
        const image_path = row.image_path ?? (isVideo ? null : row.media_path);
        const imageUrl = this.imageUrlOf({ kind: row.kind, image_path });
        return {
          id: row.id,
          kind: row.kind,
          storeName: row.store_name,
          title: row.title,
          imageUrl,
          url: row.url,
          fileUrl:
            row.kind === 'menu_photo'
              ? this.imageUrlOf({ kind: row.kind, image_path: row.media_path })
              : row.kind === 'photo'
                ? imageUrl
                : null,
          isVideo,
          reason: row.reason,
          stoppedMs: row.stopped_at.getTime(),
          stoppedByName: names.get(row.stopped_by ?? '') ?? null,
        };
      }),
      nextCursor:
        rows.length > limit && last
          ? writeCursor(last.stopped_at, last.id)
          : null,
    };
  }

  /**
   * 掲載の停止を解除する。SNS の投稿は、停止の間に店舗の下書きに残っていた分も登録する。
   * 鍵の順序は «店舗 → 投稿» のため、投稿の鍵より先に、店舗マスターの現在の運営者の鍵を取る
   */
  async liftStop(id: string, actor: ActorContext): Promise<void> {
    await this.transaction.run(async (tx) => {
      const stop = await findMediaStop(tx, id);
      if (!stop) throw notFound('NOT_FOUND');
      const { restaurantId, ownerStoreId, externalContentId } = stop;
      const findOperator = () =>
        tx.stores.findFirst({
          where: {
            restaurant_id: restaurantId,
            verification_status: 'verified',
          },
          select: { id: true, organization_id: true, status: true },
        });
      const known = ownerStoreId ?? (await findOperator())?.id;
      if (known) await lockStores(tx, [known]);
      if (externalContentId)
        await lockRelatedPosts(tx, restaurantId, {
          draftsOf: known,
          ids: [externalContentId],
        });
      const [stopped] = await tx.$queryRaw<
        {
          kind: OpsContentStop['kind'];
          title: string | null;
          url: string | null;
          reason: string | null;
        }[]
      >`
        SELECT ${STOPPED_KIND} AS kind, media.title, media.url, stop.reason
        FROM restaurant_media_stops stop ${STOPPED_MEDIA}
        WHERE stop.id = ${id}::uuid`;
      if (!(await deleteMediaStop(tx, stop)))
        throw conflict('EDITED_BY_OTHERS');
      // 鍵を待つ間に、解約または運営者の交代が完了した場合は、下書きを登録しない（再開・認証のときに登録する）
      const operator = await findOperator();
      if (
        externalContentId &&
        operator &&
        operator.id === known &&
        operator.status !== 'closed'
      )
        await publishDraftPosts(
          tx,
          { storeId: operator.id, restaurantId, isOperator: true },
          personOf(actor),
        );
      const store = known
        ? await tx.stores.findUnique({
            where: { id: known },
            select: { organization_id: true },
          })
        : null;
      if (!known || !store) return;
      const contentKind = stopped.kind;
      const change = {
        organizationId: store.organization_id,
        storeId: known,
      };
      await this.audit.record(tx, {
        ...change,
        action: 'content.stop_lifted',
        targetType: contentKind,
        targetId: id,
      });
      await publishAlert(tx, {
        ...change,
        event: 'store.review',
        memberIds: await findOwnerIds(tx, store.organization_id),
        params: {
          action: 'content.stop_lifted',
          contentKind,
          subject: subjectOf(stopped),
          body: stopped.reason,
        },
        key: `stop_lifted:${id}`,
      });
    });
    // 下書きから登録した投稿の、サムネイルを取得する
    this.dispatcher.kick();
  }

  /** 料理の写真・動画と、SNS の投稿の画像は、一般向けの投稿と同じ保存先に、ほかの画像は店舗の画像の保存先にある */
  private imageUrlOf({
    kind,
    image_path: path,
  }: Pick<ContentRow, 'kind' | 'image_path'>): string | null {
    if (kind !== 'menu_photo' && kind !== 'post')
      return toStoreImage(path)?.fullUrl ?? null;
    return path && this.storage.generateCdnSignedURL(buildCdnUrlFromPath(path));
  }

  /** 公開を止めて、掲載していた店舗の ID を返す。すでに止まっているものは、ほかの担当者が先に対応している */
  private async hide(
    tx: Tx,
    kind: OpsContentKind,
    id: string,
    by: { personId: string; reason: string },
  ): Promise<string> {
    // 写真・動画と投稿は、料理からも外れる。保存した利用者には «削除された投稿» と表示する
    if (kind === 'post') {
      const storeId = await stopPostOfStore(tx, id, by);
      if (!storeId) throw conflict('EDITED_BY_OTHERS');
      return storeId;
    }
    if (kind === 'menu_photo') {
      const isListed = await tx.dish_media.count({
        where: { id, deleted_at: null, owner_store_id: { not: null } },
      });
      const stopped = isListed ? await stopStoreMedia(tx, id, by) : null;
      if (!stopped?.storeId) throw conflict('EDITED_BY_OTHERS');
      return stopped.storeId;
    }
    if (kind === 'photo') {
      const storeId = await stopStorePhoto(tx, id, by);
      if (!storeId) throw conflict('EDITED_BY_OTHERS');
      return storeId;
    }
    const [row] =
      kind === 'news'
        ? await tx.$queryRaw<{ store_id: string }[]>`
          UPDATE restaurant_news SET is_published = false, updated_at = now(), lock_no = lock_no + 1
          WHERE id = ${id}::uuid AND is_published RETURNING owner_store_id AS store_id`
        : await tx.$queryRaw<{ store_id: string }[]>`
          UPDATE dish_review_comments SET deleted_at = now(), updated_at = now(), lock_no = lock_no + 1
          WHERE id = ${id}::uuid AND owner_store_id IS NOT NULL AND deleted_at IS NULL
          RETURNING owner_store_id AS store_id`;
    if (!row) throw conflict('EDITED_BY_OTHERS');
    return row.store_id;
  }

  // ---- 店舗情報の誤りの報告 ----

  async storeReports({
    status,
    limit,
  }: z.output<typeof opsQueueInput>): Promise<OpsStoreReport[]> {
    const isPending = status === 'pending';
    const { db } = this.transaction;
    const waiting = isPending ? await findOperatorReports(db, limit) : [];
    const reasons = new Map(waiting.map(({ id, reason }) => [id, reason]));
    const rows = await db.restaurant_reports.findMany({
      where: isPending
        ? { id: { in: [...reasons.keys()] } }
        : { status: { not: 'pending' } },
      orderBy: isPending
        ? [{ created_at: 'asc' }, { id: 'asc' }]
        : { resolved_at: { sort: 'desc', nulls: 'last' } },
      take: limit,
      include: { restaurants: { select: { name: true } } },
    });
    const stores = await db.stores.findMany({
      where: { id: { in: rows.flatMap((row) => row.store_id ?? []) } },
      select: { id: true, ...STORE_NAME },
    });
    const names = new Map(
      stores.map((store) => [store.id, storeNameOf(store)]),
    );
    const requests = await db.store_change_requests.findMany({
      where: { store_id: { in: [...names.keys()] }, status: 'pending' },
      select: { store_id: true, kind: true },
    });
    const requested = new Set(
      requests.map((row) => `${row.store_id} ${row.kind}`),
    );
    const related = await db.$queryRaw<
      {
        id: string;
        previous_status: OpsStoreReport['previousStatus'];
        is_shown_closed: boolean;
      }[]
    >`
      SELECT report.id, NOT (${isNotClosed}) AS is_shown_closed,
        (SELECT before.status FROM restaurant_reports before
          WHERE before.restaurant_id = report.restaurant_id AND before.field = report.field
            AND before.reporter_user_id = report.reporter_user_id AND before.created_at < report.created_at
            AND before.status <> 'pending'
          ORDER BY before.created_at DESC LIMIT 1) AS previous_status
      FROM restaurant_reports report JOIN restaurants r ON r.id = report.restaurant_id
      WHERE report.id = ANY(${rows.map((row) => row.id)}::uuid[])`;
    const relatedTo = new Map(related.map((row) => [row.id, row]));
    const operators = await findOperatorNames(
      db,
      rows.map((row) => row.resolved_by),
    );
    return rows.map((row) => ({
      id: row.id,
      reason: reasons.get(row.id) ?? null,
      storeName: names.get(row.store_id ?? '') ?? row.restaurants.name,
      restaurantId: row.restaurant_id,
      field: row.field as RestaurantReportField,
      currentValue: row.field === 'name' ? row.restaurants.name : null,
      proposedValue: row.proposed_value,
      storeAnswer: row.store_answer as OpsStoreReport['storeAnswer'],
      storeAnswerValue: row.store_answer_value,
      createdMs: row.created_at.getTime(),
      storeAnsweredMs: row.store_answered_at?.getTime() ?? null,
      status: row.status as OpsStoreReport['status'],
      isRequested:
        row.store_answer === 'accepted' &&
        requested.has(`${row.store_id} ${changeKindOf(row.field)}`),
      previousStatus: relatedTo.get(row.id)?.previous_status ?? null,
      isShownClosed: relatedTo.get(row.id)?.is_shown_closed ?? false,
      note: row.resolution_note,
      ...toResolved(row, operators),
    }));
  }

  /**
   * 店舗が認めた店名・閉店は、変更の申請の承認・却下で完了する。申請が残っている間は、ここから完了にできない。
   * 申請を店舗が取り下げた後は、ここから完了にする
   */
  async decideStoreReport(
    id: string,
    actor: ActorContext,
    { decision, note }: z.output<typeof storeReportDecisionInput>,
  ): Promise<void> {
    const { storeId, seq } = await this.transaction.run(async (tx) => {
      const found = await tx.restaurant_reports.findUnique({
        where: { id },
        select: { store_id: true },
      });
      if (!found) throw notFound('NOT_FOUND');
      const storeId = found.store_id;
      if (storeId) await lockStores(tx, [storeId]);
      // 鍵を待つ間に、店舗が回答した場合がある
      const report = await tx.restaurant_reports.findUniqueOrThrow({
        where: { id },
        select: { field: true, store_answer: true },
      });
      const kind =
        report.store_answer === 'accepted'
          ? changeKindOf(report.field)
          : undefined;
      if (storeId && kind) {
        const requests = await tx.store_change_requests.count({
          where: { store_id: storeId, kind, status: 'pending' },
        });
        if (requests > 0) throw conflict('CHANGE_REQUEST_PENDING');
      }
      const { count } = await tx.restaurant_reports.updateMany({
        where: { id, store_id: storeId, status: 'pending' },
        data: {
          status: decision,
          resolution_note: note ?? null,
          resolved_at: new Date(),
          resolved_by: personOf(actor),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
      });
      if (count === 0) throw conflict('EDITED_BY_OTHERS');
      if (!storeId) return { storeId, seq: null };
      return {
        storeId,
        seq: await this.reported.closeInboxItem(tx, storeId, id),
      };
    });
    if (storeId && seq !== null) this.ledger.announce(storeId, seq);
  }

  // ---- 口コミ・投稿・コメントへの通報 ----

  async contentReports({
    status,
    limit,
  }: z.output<typeof opsQueueInput>): Promise<OpsContentReport[]> {
    const isPending = status === 'pending';
    const rows = await this.transaction.db.$queryRaw<
      {
        id: string;
        target_type: ContentReportTargetType;
        reason_code: string;
        reason_text: string | null;
        status: string;
        resolution_note: string | null;
        created_at: Date;
        restaurant_name: string | null;
        is_from_store: boolean;
        comment: string | null;
        rating: number | null;
        media_id: string | null;
        is_removed: boolean;
        is_store_reply: boolean;
        resolved_at: Date | null;
        resolved_by: string | null;
      }[]
    >`
      SELECT report.id, report.target_type, report.reason_code, report.reason_text, report.status,
        report.resolution_note, report.created_at, restaurant.name AS restaurant_name,
        EXISTS (SELECT 1 FROM business.audit_logs log
          WHERE log.store_id IN (SELECT id FROM business.stores WHERE restaurant_id = dish.restaurant_id)
            AND log.action = 'voice.flagged' AND log.target_id = report.target_id::text
            AND log.actor_id IN (SELECT id FROM business.members WHERE user_id = report.reporter_user_id)) AS is_from_store,
        COALESCE(reply.body, review.comment) AS comment,
        CASE WHEN reply.id IS NULL THEN review.rating::int END AS rating,
        COALESCE(review.created_dish_media_id, media.id) AS media_id,
        COALESCE(review.id, media.id) IS NULL
          OR COALESCE(reply.deleted_at, review.deleted_at, media.deleted_at) IS NOT NULL AS is_removed,
        reply.owner_store_id IS NOT NULL AS is_store_reply, report.resolved_at, report.resolved_by
      FROM content_reports report
      LEFT JOIN dish_review_comments reply ON report.target_type = 'dish_review_comments' AND reply.id = report.target_id
      LEFT JOIN dish_reviews review ON review.id = reply.dish_review_id
        OR (report.target_type = 'dish_reviews' AND review.id = report.target_id)
      LEFT JOIN dish_media media ON report.target_type = 'dish_media' AND media.id = report.target_id
      LEFT JOIN dishes dish ON dish.id = COALESCE(review.dish_id, media.dish_id)
      LEFT JOIN restaurants restaurant ON restaurant.id = dish.restaurant_id
      WHERE report.status IN (${Prisma.join(isPending ? ['pending', 'reviewing'] : ['actioned', 'rejected'])})
      ORDER BY ${
        isPending
          ? Prisma.sql`report.created_at ASC`
          : Prisma.sql`report.resolved_at DESC NULLS LAST`
      }, report.id LIMIT ${limit}`;
    const posts = await this.videos.posts(
      rows.flatMap((row) => row.media_id ?? []),
    );
    const operators = await findOperatorNames(
      this.transaction.db,
      rows.map((row) => row.resolved_by),
    );
    return rows.map((row) => {
      const post = row.media_id ? posts.get(row.media_id) : undefined;
      return {
        id: row.id,
        kind: REPORTED_KIND[row.target_type],
        restaurantName: row.restaurant_name,
        isFromStore: row.is_from_store,
        reason: row.reason_code as ContentReportReasonCode,
        detail: row.reason_text,
        comment: row.comment || null,
        rating: row.rating,
        thumbnailUrl: post?.thumbnailUrl ?? null,
        url: post?.url ?? null,
        isRemoved: row.is_removed,
        isStoreReply: row.is_store_reply,
        createdMs: row.created_at.getTime(),
        status: row.status as OpsContentReport['status'],
        note: row.resolution_note,
        ...toResolved(row, operators),
      };
    });
  }

  async decideContentReport(
    id: string,
    actor: ActorContext,
    { decision, status, note }: z.output<typeof contentReportDecisionInput>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const report = await tx.content_reports.findUnique({ where: { id } });
      if (!report) throw notFound('NOT_FOUND');
      if (decision === 'remove') {
        if (report.target_type !== 'dish_review_comments')
          throw unprocessable('CONTENT_NOT_REMOVABLE');
        await this.removeComment(tx, report.target_id, actor, note ?? '');
      }
      const isDecided = decision !== 'escalate';
      const { count } = await tx.content_reports.updateMany({
        // 確認の依頼は 1 回だけとする
        where: {
          id,
          AND: [{ status }, isDecided ? {} : { status: 'pending' }],
        },
        data: {
          status: REPORT_STATUS_AFTER[decision],
          // 確認を依頼したときのメモは、責任者に渡した経緯である。後の対応で上書きしない
          resolution_note:
            [report.resolution_note, note].filter(Boolean).join('\n') || null,
          resolved_at: isDecided ? new Date() : null,
          resolved_by: isDecided ? personOf(actor) : null,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
      });
      if (count === 0) throw conflict('EDITED_BY_OTHERS');
    });
  }

  /** 書いた人が先に削除している場合もある。その場合も、通報は対応済みにする */
  private async removeComment(
    tx: Tx,
    id: string,
    actor: ActorContext,
    reason: string,
  ): Promise<void> {
    const comment = await tx.dish_review_comments.findUnique({
      where: { id },
      select: { owner_store_id: true, deleted_at: true },
    });
    if (!comment || comment.deleted_at) return;
    if (comment.owner_store_id)
      return this.stop(tx, 'reply', id, { personId: personOf(actor), reason });
    const now = new Date();
    await tx.dish_review_comments.updateMany({
      where: { id, deleted_at: null },
      data: { deleted_at: now, updated_at: now, lock_no: { increment: 1 } },
    });
  }
}

/** 店舗の回答だけで完了した報告には、完了の日時だけがある。運営の対応として示さない */
const toResolved = (
  row: { resolved_at: Date | null; resolved_by: string | null },
  operators: ReadonlyMap<string, string>,
): OpsResolved => ({
  resolvedMs: row.resolved_by ? (row.resolved_at?.getTime() ?? null) : null,
  resolvedByName: operators.get(row.resolved_by ?? '') ?? null,
});

const REPORTED_KIND = {
  dish_reviews: 'review',
  dish_media: 'post',
  dish_review_comments: 'comment',
} as const satisfies Record<ContentReportTargetType, OpsContentReport['kind']>;

const REPORT_STATUS_AFTER = {
  keep: 'rejected',
  escalate: 'reviewing',
  remove: 'actioned',
} as const;
