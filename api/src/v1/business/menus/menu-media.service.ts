import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { MenuMediaInput } from '@shared/contracts/menus';
import type {
  menuVideoInput,
  MenuVideoProblem,
  MenuVideoUpload,
  UploadedMenuPhoto,
} from '@shared/contracts/storeMedia';
import {
  MAX_MENU_VIDEOS,
  MENU_VIDEO,
  type MenuMedia,
  type VideoStatus,
} from '@shared/domain/menu';
import type { Focal } from '@shared/domain/storeImage';
import type { Request } from 'express';
import type { z } from 'zod';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { CloudTasksService } from '../../../core/cloud-tasks/cloud-tasks.service';
import { env } from '../../../core/config/env';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { StorageService } from '../../../core/storage/storage.service';
import { TranscoderService } from '../../../core/transcoder/transcoder.service';
import { dishMediaResizeOf } from '../../dish-media/dish-media-resize';
import {
  buildCdnUrlFromPath,
  buildDishMediaImageUrl,
  buildDishMediaThumbnailUrl,
} from '../../dish-media/dish-media-thumbnail';
import { dishMediaTranscodeOf } from '../../dish-media/dish-media-transcode';
import { DishesRepository } from '../../dishes/dishes.repository';
import { ImageIntake } from '../media/image-intake';
import { linkedRestaurant, personOf } from '../media/photos.service';
import { readVideoDurationMs } from './menu-video-file';

/** 店舗が登録した写真・動画だけ。関連付けた投稿は content/item-posts.service.ts が扱う */
export const STORE_MEDIA = {
  where: {
    kind: { in: ['photo', 'video'] },
    dish_media: { is: { deleted_at: null } },
  },
  orderBy: [
    { sort_order: 'asc' },
    { created_at: 'asc' },
    { dish_media_id: 'asc' },
  ],
  select: {
    dish_media: {
      select: {
        id: true,
        dish_id: true,
        media_type: true,
        media_path: true,
        media_processing_status: true,
        thumbnail_path: true,
        thumbnail_processing_status: true,
        video_duration_ms: true,
      },
    },
  },
} satisfies Prisma.restaurant_menu_items$restaurant_menu_item_mediaArgs;
type MediaLink = Prisma.restaurant_menu_item_mediaGetPayload<{
  select: (typeof STORE_MEDIA)['select'];
}>;
type Media = MediaLink['dish_media'];
/** startsTranscode: この保存で動画の変換を始める */
type Written = Media & { startsTranscode: boolean };
/** 検査を通った動画。保存先のパス → 長さ（ミリ秒） */
export type CheckedVideos = ReadonlyMap<string, number>;

/** `media` を省略すると、写真・動画は変えずに、料理の種類の変更だけを反映する */
type Target = { itemId: string; media?: readonly MenuMediaInput[] };

const VIDEO_EXTENSIONS = { 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
/** 動画の送信に使う URL の有効期間。500MB を低速の回線で送る場合を含める */
const VIDEO_UPLOAD_SECONDS = 60 * 60;

/**
 * #2247 / #2246 料理の写真と動画。
 *
 * 【設計】
 * - 写真・動画は一般向けの投稿と同じ `dish_media` に置く。料理との対応は `restaurant_menu_item_media` が持つ。
 * - `dish_media.dish_id` は «店舗 × 料理の種類»。料理の種類を変更すると、写真・動画も移す。
 * - 投稿者のいる投稿と区別するため、`user_id` は入れずに `owner_store_id` を入れる。
 * - 動画は、端末が保存先へ直接送信する。容量・形式・長さは、料理を保存する前にサーバーがファイルを読んで確かめる。
 *   変換は利用者の投稿と同じ処理（core/transcoder）で行い、完了するまで一般向けに表示しない。
 * - 一般向けに表示する条件は `usable-dish-media-filter.ts` にある（ここでは判定しない）。
 */
@Injectable()
export class MenuMediaService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly intake: ImageIntake,
    private readonly storage: StorageService,
    private readonly dishes: DishesRepository,
    private readonly cloudTasks: CloudTasksService,
    private readonly transcoder: TranscoderService,
    private readonly logger: AppLoggerService,
  ) {}

  /** 切り抜いて保存する。料理の保存に使うまで、どこにも表示しない */
  async upload(
    store: StoreContext,
    focal: Focal,
    request: Request,
  ): Promise<UploadedMenuPhoto> {
    linkedRestaurant(store);
    const { webp, ...rest } = await this.intake.takePortrait(request, focal);
    const uploadPath = `${uploadDirectory(store.storeId)}${randomUUID()}.webp`;
    await this.storage.uploadFileAtPath({
      buffer: webp,
      mimeType: 'image/webp',
      fullPath: uploadPath,
    });
    return {
      uploadPath,
      previewUrl: this.storage.generateCdnSignedURL(
        buildCdnUrlFromPath(uploadPath),
      ),
      ...rest,
    };
  }

  /** 動画の送信先を発行する */
  async prepareVideo(
    store: StoreContext,
    { contentType }: z.output<typeof menuVideoInput>,
  ): Promise<MenuVideoUpload> {
    linkedRestaurant(store);
    const videoPath = `${uploadDirectory(store.storeId)}${randomUUID()}.${VIDEO_EXTENSIONS[contentType]}`;
    const { putUrl, expiresAt } = await this.storage.generateSignedPutUrl(
      videoPath,
      contentType,
      VIDEO_UPLOAD_SECONDS,
    );
    return {
      videoPath,
      uploadUrl: putUrl,
      expiresMs: new Date(expiresAt).getTime(),
    };
  }

  /** 送信された動画を確かめる。保存先の読み取りを伴うため、トランザクションの前に呼ぶ */
  async checkVideos(
    store: StoreContext,
    media: readonly MenuMediaInput[],
  ): Promise<CheckedVideos> {
    const paths = new Set(
      media.flatMap((one) => ('videoPath' in one ? one.videoPath : [])),
    );
    const checked = new Map<string, number>();
    for (const path of paths)
      checked.set(path, await this.checkVideo(store.storeId, path));
    return checked;
  }

  private async checkVideo(storeId: string, path: string): Promise<number> {
    if (!isOwnUpload(storeId, path, 'mp4|mov')) throw invalidVideo('not_found');
    const file = await this.storage.describeFile(path);
    if (!file) throw invalidVideo('not_found');
    const reject = async (reason: MenuVideoProblem) => {
      await this.storage.deleteFileIfExists(path);
      return invalidVideo(reason);
    };
    if (file.byteSize > MENU_VIDEO.maxBytes) throw await reject('too_large');
    const durationMs = await readVideoDurationMs(
      (start, length) => this.storage.readRange(path, start, length),
      file.byteSize,
    );
    if (durationMs === null) throw await reject('unsupported');
    if (durationMs > MENU_VIDEO.maxDurationMs) throw await reject('too_long');
    return durationMs;
  }

  toMenuMedia(links: readonly MediaLink[]): MenuMedia[] {
    return links.flatMap(({ dish_media: media }): MenuMedia[] => {
      const thumbnailUrl = buildDishMediaThumbnailUrl(this.storage, media);
      if (!media.media_path || !thumbnailUrl) return [];
      if (media.media_type === 'video')
        return [
          {
            id: media.id,
            kind: 'video',
            thumbnailUrl,
            imageUrl: this.storage.generateCdnSignedURL(
              buildCdnUrlFromPath(media.thumbnail_path),
            ),
            video: {
              status: media.media_processing_status as VideoStatus,
              durationMs: media.video_duration_ms,
            },
          },
        ];
      const imageUrl = buildDishMediaImageUrl(this.storage, {
        ...media,
        media_path: media.media_path,
      });
      return [
        { id: media.id, kind: 'photo', thumbnailUrl, imageUrl, video: null },
      ];
    });
  }

  /**
   * 料理の写真・動画を、送られてきた並びにそろえる。料理の列を書いた後、同じトランザクションの中で呼ぶ。
   * 戻り値は、コミットの後に `process` へ渡す。
   */
  async sync(
    tx: Tx,
    store: StoreContext,
    actor: ActorContext,
    targets: readonly Target[],
    videos: CheckedVideos,
  ): Promise<Written[]> {
    if (targets.length === 0) return [];
    // 同じ写真を複数の料理が使う。登録と取り外しが同時に行われても、使用中の写真を削除しない
    await lockMedia(tx, store.storeId);
    const rows = await tx.restaurant_menu_items.findMany({
      where: { id: { in: targets.map((target) => target.itemId) } },
      select: {
        id: true,
        restaurant_id: true,
        dish_category_id: true,
        restaurant_menu_item_media: STORE_MEDIA,
      },
    });
    const wantedOf = new Map(targets.map((row) => [row.itemId, row.media]));
    const removed = new Set<string>();
    const written: Written[] = [];
    for (const row of rows) {
      const current = row.restaurant_menu_item_media.map(
        (link) => link.dish_media,
      );
      const wanted: readonly MenuMediaInput[] =
        wantedOf.get(row.id) ?? current.map(({ id }) => ({ id }));
      if (wanted.length === 0 && current.length === 0) continue;
      if (wanted.length > 0 && !row.dish_category_id)
        throw unprocessable('DISH_CATEGORY_REQUIRED', undefined, {
          itemIds: [row.id],
        });
      const media: Written[] = [];
      if (wanted.length > 0 && row.dish_category_id) {
        const dish = await this.dishes.createOrGetDishForCategory(tx, {
          restaurant_id: row.restaurant_id,
          category_id: row.dish_category_id,
        });
        for (const one of wanted)
          media.push(await this.place(tx, store, row.id, dish.id, one, videos));
      }
      const ids = [...new Set(media.map((one) => one.id))];
      const videoIds = new Set(
        media.flatMap((one) => (one.media_type === 'video' ? one.id : [])),
      );
      if (videoIds.size > MAX_MENU_VIDEOS) throw invalidVideo('too_many');
      const isSame = ids.join() === current.map((one) => one.id).join();
      if (!isSame) {
        const dropped = current.filter((one) => !ids.includes(one.id));
        dropped.forEach((one) => removed.add(one.id));
        await this.link(tx, row.id, ids, dropped, personOf(actor));
      }
      written.push(...media);
    }
    await this.removeUnused(tx, [...removed]);
    return written;
  }

  /**
   * 縮小と動画の変換を始める。完了するまで、一般向けの店舗提案には表示しない。
   * 開始できない場合も料理の保存は完了しているため、記録だけを残す
   */
  async process(written: readonly Written[]): Promise<void> {
    const waiting = written.filter(
      (media) =>
        media.thumbnail_processing_status !== 'completed' ||
        (media.media_type === 'image' &&
          media.media_processing_status !== 'completed'),
    );
    const results = await Promise.allSettled(
      waiting.flatMap(({ id, media_type, media_path, thumbnail_path }) => [
        ...(media_type === 'image'
          ? [
              this.cloudTasks.enqueueResizeImage(
                dishMediaResizeOf(id, 'media_path', media_path as string),
              ),
            ]
          : []),
        this.cloudTasks.enqueueResizeImage(
          dishMediaResizeOf(id, 'thumbnail_path', thumbnail_path),
        ),
      ]),
    );
    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length > 0)
      this.logger.error('MenuPhotoResizeNotQueued', 'process', {
        dishMediaIds: waiting.map((media) => media.id),
        failedCount: failed.length,
      });
    await Promise.all(
      written
        .filter((media) => media.startsTranscode)
        .map((media) => this.transcode(media)),
    );
  }

  /** 開始できなかった動画は failed とし、店舗が画面で登録し直せるようにする */
  private async transcode({ id, media_path }: Media): Promise<void> {
    try {
      await this.transcoder.createTranscodeJob(
        dishMediaTranscodeOf(id, media_path as string),
      );
    } catch (error) {
      this.logger.error('MenuVideoTranscodeNotStarted', 'transcode', {
        dishMediaId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      await this.transaction.db.dish_media.updateMany({
        where: { id, media_processing_status: 'processing' },
        data: {
          media_processing_status: 'failed',
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
      });
    }
  }

  /** 送られてきた 1 点を、この料理の種類（dish）の素材にする */
  private async place(
    tx: Tx,
    store: StoreContext,
    itemId: string,
    dishId: string,
    input: MenuMediaInput,
    videos: CheckedVideos,
  ): Promise<Written> {
    const { select } = STORE_MEDIA.select.dish_media;
    let chosen: Media | null = null;
    let path: string | null | undefined;
    if ('id' in input) {
      chosen = await this.findChosen(tx, store.storeId, input.id);
      path = chosen?.media_path;
    } else if (isOwnUpload(store.storeId, input.uploadPath, 'webp')) {
      path = 'videoPath' in input ? input.videoPath : input.uploadPath;
    } else {
      throw unprocessable('IMAGE_UNREADABLE', 'photo does not belong to store');
    }
    if (!path || (await this.isStopped(tx, store.storeId, path)))
      throw notFound('NOT_FOUND');
    if (chosen?.dish_id === dishId)
      return { ...chosen, startsTranscode: false };
    // 再送や、別の料理から移した場合に、同じ素材を 2 件にしない
    const copies = await tx.dish_media.findMany({
      where: {
        owner_store_id: store.storeId,
        deleted_at: null,
        media_path: path,
      },
      orderBy: { created_at: 'asc' },
      select,
    });
    const same = copies.find((media) => media.dish_id === dishId);
    if (same) return this.retry(tx, same, 'videoPath' in input);
    for (const { id } of copies) {
      if (await this.isBoundToDish(tx, id, itemId)) continue;
      const moved = await tx.dish_media.update({
        where: { id },
        data: {
          dish_id: dishId,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select,
      });
      return { ...moved, startsTranscode: false };
    }
    const isVideo = 'videoPath' in input || chosen?.media_type === 'video';
    const durationMs =
      'videoPath' in input
        ? videos.get(input.videoPath)
        : chosen?.video_duration_ms;
    if ('videoPath' in input && durationMs === undefined)
      throw invalidVideo('not_found');
    const created = await tx.dish_media.create({
      data: {
        dish_id: dishId,
        owner_store_id: store.storeId,
        media_type: isVideo ? 'video' : 'image',
        media_path: path,
        media_processing_status: 'processing',
        thumbnail_path:
          'uploadPath' in input
            ? input.uploadPath
            : (chosen?.thumbnail_path ?? path),
        thumbnail_processing_status: 'processing',
        video_duration_ms: durationMs ?? null,
      },
      select,
    });
    return { ...created, startsTranscode: isVideo };
  }

  /** 変換に失敗した動画を同じファイルで登録し直した場合だけ、変換をやり直す */
  private async retry(
    tx: Tx,
    media: Media,
    isUploaded: boolean,
  ): Promise<Written> {
    if (!isUploaded || media.media_processing_status !== 'failed')
      return { ...media, startsTranscode: false };
    const restarted = await tx.dish_media.update({
      where: { id: media.id },
      data: {
        media_processing_status: 'processing',
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
      select: STORE_MEDIA.select.dish_media.select,
    });
    return { ...restarted, startsTranscode: true };
  }

  /**
   * 運営が掲載を停止した素材か。停止した行は、料理との対応が残ったまま削除されている（`stopStoreMedia`）。
   *
   * 【設計】行の ID ではなくファイル（`media_path`）で判定する。ID だけで判定すると、送信済みのファイルの
   * 再送や、別の料理に登録した複製から、停止した素材を再び掲載できる。
   */
  private async isStopped(
    tx: Tx,
    storeId: string,
    path: string,
  ): Promise<boolean> {
    const stopped = await tx.dish_media.findFirst({
      where: {
        owner_store_id: storeId,
        media_path: path,
        deleted_at: { not: null },
        restaurant_menu_item_media: { some: {} },
      },
      select: { id: true },
    });
    return stopped !== null;
  }

  /** 店舗が選んだ登録済みの素材。料理から外した直後に «元に戻す» を押したときは、削除も取り消す */
  private async findChosen(
    tx: Tx,
    storeId: string,
    id: string,
  ): Promise<Media | null> {
    const { select } = STORE_MEDIA.select.dish_media;
    const where = { id, owner_store_id: storeId };
    await tx.dish_media.updateMany({
      where: {
        ...where,
        deleted_at: { not: null },
        restaurant_menu_item_media: { none: {} },
      },
      data: {
        deleted_at: null,
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
    });
    return tx.dish_media.findFirst({
      where: { ...where, deleted_at: null },
      select,
    });
  }

  /** ほかの料理が使用しているか、利用者がこの素材から記録を付けた場合は、別の料理の種類へ移せない */
  private async isBoundToDish(
    tx: Tx,
    mediaId: string,
    itemId: string,
  ): Promise<boolean> {
    const [{ is_bound }] = await tx.$queryRaw<{ is_bound: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM restaurant_menu_item_media
          WHERE dish_media_id = ${mediaId}::uuid AND menu_item_id <> ${itemId}::uuid)
        OR EXISTS (SELECT 1 FROM dish_reviews WHERE created_dish_media_id = ${mediaId}::uuid) AS is_bound`;
    return is_bound;
  }

  private async link(
    tx: Tx,
    itemId: string,
    ids: readonly string[],
    dropped: readonly Media[],
    personId: string,
  ): Promise<void> {
    await tx.restaurant_menu_item_media.deleteMany({
      where: {
        menu_item_id: itemId,
        dish_media_id: { in: dropped.map((media) => media.id) },
      },
    });
    await tx.$executeRaw`
      INSERT INTO restaurant_menu_item_media (menu_item_id, dish_media_id, kind, sort_order, linked_by)
      SELECT ${itemId}::uuid, media.id, CASE media.media_type WHEN 'video' THEN 'video' ELSE 'photo' END,
        wanted.position - 1, ${personId}::uuid
      FROM unnest(${[...ids]}::uuid[]) WITH ORDINALITY AS wanted(id, position)
      JOIN dish_media media ON media.id = wanted.id
      ON CONFLICT (menu_item_id, dish_media_id) DO UPDATE SET sort_order = EXCLUDED.sort_order`;
  }

  /** どの料理からも外れた素材。保存・いいねをした利用者には «削除された投稿» と表示する */
  private async removeUnused(tx: Tx, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await tx.dish_media.updateMany({
      where: {
        id: { in: [...ids] },
        owner_store_id: { not: null },
        deleted_at: null,
        restaurant_menu_item_media: { none: {} },
      },
      data: {
        deleted_at: new Date(),
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
    });
  }
}

/** 同じ店舗の写真・動画への変更を、1 件ずつ順に行う */
const lockMedia = (tx: Tx, storeId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`menu-media:${storeId}`}, 0))`;

/**
 * 運営による掲載の停止。登録した店舗の ID を返し、すでに掲載していなければ null を返す。
 *
 * 【設計】同じ写真・動画を別の料理にも登録していると、行は料理の種類ごとに分かれる。1 行だけを停止すると残りが
 * 表示され続けるため、同じファイルの行をすべて停止する。料理との対応は残し、停止の記録として使う（`isStopped`）。
 */
export async function stopStoreMedia(
  tx: Tx,
  id: string,
): Promise<string | null> {
  const media = await tx.dish_media.findFirst({
    where: { id, owner_store_id: { not: null }, deleted_at: null },
    select: { owner_store_id: true, media_path: true },
  });
  if (!media?.owner_store_id) return null;
  await lockMedia(tx, media.owner_store_id);
  const { count } = await tx.dish_media.updateMany({
    where: { ...media, deleted_at: null },
    data: {
      deleted_at: new Date(),
      updated_at: new Date(),
      lock_no: { increment: 1 },
    },
  });
  return count > 0 ? media.owner_store_id : null;
}

const uploadDirectory = (storeId: string) =>
  `${env.API_NODE_ENV}/store-uploads/${storeId}/`;
const isOwnUpload = (
  storeId: string,
  path: string,
  extension: 'webp' | 'mp4|mov',
) =>
  path.startsWith(uploadDirectory(storeId)) &&
  new RegExp(`^[0-9a-f-]{36}\\.(${extension})$`).test(
    path.slice(uploadDirectory(storeId).length),
  );
const invalidVideo = (reason: MenuVideoProblem) =>
  unprocessable('MENU_VIDEO_INVALID', reason, { reason });
