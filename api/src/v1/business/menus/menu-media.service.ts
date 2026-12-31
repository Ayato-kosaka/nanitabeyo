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
import {
  findStoppedFiles,
  isStoppedPost,
  removeUnusedMedia,
} from '../../dish-media/store-media-writes';
import { ImageIntake } from '../media/image-intake';
import { linkedRestaurant } from '../media/photos.service';
import type { LockedStore } from '../stores/store-lock';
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
        owner_store_id: true,
        added_by_store_id: true,
        deleted_at: true,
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
const MEDIA_ROW = STORE_MEDIA.select.dish_media.select;
/** どの料理からも外れた行。非表示になっていても、表示中の行と同じく使用してよい */
const UNLINKED = {
  restaurant_menu_item_media: { none: {} },
} satisfies Prisma.dish_mediaWhereInput;
/** 種類の変更で移す素材。投稿を含む */
const MOVED_LINK = {
  menu_item_id: true,
  kind: true,
  sort_order: true,
  linked_by: true,
  dish_media: {
    select: {
      ...MEDIA_ROW,
      render_type: true,
      dish_media_external_embeddings: {
        omit: { dish_media_id: true, dish_id: true },
      },
    },
  },
} satisfies Prisma.restaurant_menu_item_mediaSelect;
type MovedLink = Prisma.restaurant_menu_item_mediaGetPayload<{
  select: typeof MOVED_LINK;
}>;
type MediaLink = Prisma.restaurant_menu_item_mediaGetPayload<{
  select: (typeof STORE_MEDIA)['select'];
}>;
type Media = MediaLink['dish_media'];
/** startsTranscode: この保存で動画の変換を始める */
export type Written = Media & { startsTranscode: boolean };
/** 検査を通った動画。保存先のパス → 長さ（ミリ秒） */
export type CheckedVideos = ReadonlyMap<string, number>;

type Target = { itemId: string; media: readonly MenuMediaInput[] };
/** 種類を変更した料理。from は変更の前の `dishes` の ID で、種類が未設定だった場合は null */
export type MovedItem = { itemId: string; from: string | null; to: string };
/** 素材を置く先: この料理（itemId）が使う `dishes` の行 */
type Place = { storeId: string; itemId: string; dishId: string };

const VIDEO_EXTENSIONS = { 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
/** 動画の送信に使う URL の有効期間。500MB を低速の回線で送る場合を含める */
const VIDEO_UPLOAD_SECONDS = 60 * 60;

/**
 * #2247 / #2246 料理の写真と動画。
 *
 * 【設計】
 * - 写真・動画は一般向けの投稿と同じ `dish_media` に置く。料理との対応は `restaurant_menu_item_media` が持つ。
 * - `dish_media.dish_id` は «店舗 × 料理の種類» で、料理の `dish_id` と一致する素材だけを表示する。料理の種類を変更すると、
 *   店舗の写真・動画と、店舗が追加した SNS の投稿を、新しい種類へ移す（moveToDish）。利用者の投稿と口コミは、元の種類に残す。
 * - 鍵・運営による停止・使われなくなった素材の扱いは、dish-media/store-media-writes.ts の共通の処理を使う。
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
   * 種類を変更した料理の素材を、新しい種類へ移す。料理の列を書いた後、同じトランザクションの中で呼ぶ。
   * 店舗の鍵と、対象の投稿の鍵（lockPostsOfItems）を取った後に限る。keptPostCount は、元の種類に残した投稿の件数。
   *
   * 【設計】対象は、店舗の写真・動画と、店舗が追加した SNS の投稿。変更の前の種類が未設定の場合（種類を空欄にして保存し、
   * 後で別の種類を選択した場合）は、対応が残る素材のすべてを対象とする。
   * 店舗が選択した利用者の投稿は、移す先にも同じ投稿がある場合だけ、その投稿に付け替える。
   */
  async moveToDish(
    tx: Tx,
    store: LockedStore,
    items: readonly MovedItem[],
  ): Promise<{ written: Written[]; keptPostCount: number }> {
    if (items.length === 0) return { written: [], keptPostCount: 0 };
    const links = await tx.restaurant_menu_item_media.findMany({
      where: {
        menu_item_id: { in: items.map((item) => item.itemId) },
        dish_media: { is: { deleted_at: null } },
      },
      orderBy: STORE_MEDIA.orderBy,
      select: MOVED_LINK,
    });
    const linksOf = new Map<string, MovedLink[]>();
    for (const link of links)
      linksOf.set(link.menu_item_id, [
        ...(linksOf.get(link.menu_item_id) ?? []),
        link,
      ]);
    const written: Written[] = [];
    let keptPostCount = 0;
    // 使われなくなったかは、すべての料理を移した後に調べる。料理の列は先に全件を書き換えているため、途中で調べると、
    // まだ移していない料理の投稿を «どの料理にも付いていない» と数えて、非表示にする
    const left = new Set<string>();
    for (const { itemId, from, to } of items)
      for (const link of linksOf.get(itemId) ?? []) {
        const { id, dish_id } = link.dish_media;
        if (dish_id === to || (from !== null && dish_id !== from)) continue;
        const place = { storeId: store.storeId, itemId, dishId: to };
        // 先に移した料理が、同じ素材を移動・複製している場合があるため、読み直す
        const media = await tx.dish_media.findUniqueOrThrow({
          where: { id },
          select: MOVED_LINK.dish_media.select,
        });
        if (media.dish_id === to || media.deleted_at) continue;
        const placed = media.dish_media_external_embeddings
          ? await this.placePost(tx, store, place, {
              ...link,
              dish_media: media,
            })
          : media.owner_store_id === store.storeId &&
              media.media_path &&
              !(await isStopped(tx, store.storeId, [
                media.media_path,
                media.thumbnail_path,
              ]))
            ? await this.placeFile(tx, place, media.media_path, media)
            : null;
        if (placed === 'kept') keptPostCount += 1;
        if (!placed || placed === 'kept') continue;
        written.push(placed);
        if (placed.id === id) continue;
        await relink(tx, link, placed.id);
        left.add(id);
      }
    await removeUnusedMedia(tx, store.storeId, [...left]);
    return { written, keptPostCount };
  }

  /**
   * 料理の写真・動画を、送られてきた並びにそろえる。料理の列を書いた後（種類を変更した場合は moveToDish の後）、
   * 同じトランザクションの中で呼ぶ。店舗の鍵を取った後に限る。戻り値は、コミットの後に `process` へ渡す。
   */
  async sync(
    tx: Tx,
    store: LockedStore,
    personId: string,
    targets: readonly Target[],
    videos: CheckedVideos,
  ): Promise<Written[]> {
    if (targets.length === 0) return [];
    const rows = await tx.restaurant_menu_items.findMany({
      where: { id: { in: targets.map((target) => target.itemId) } },
      select: {
        id: true,
        dish_id: true,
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
      const wanted = wantedOf.get(row.id) ?? [];
      if (wanted.length === 0 && current.length === 0) continue;
      if (wanted.length > 0 && !row.dish_id)
        throw unprocessable('DISH_CATEGORY_REQUIRED', undefined, {
          itemIds: [row.id],
        });
      const media: Written[] = [];
      if (row.dish_id) {
        const place = {
          storeId: store.storeId,
          itemId: row.id,
          dishId: row.dish_id,
        };
        for (const one of wanted)
          media.push(await this.place(tx, place, one, videos));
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
        await this.link(tx, row.id, ids, dropped, personId);
      }
      written.push(...media);
    }
    await removeUnusedMedia(tx, store.storeId, [...removed]);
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
        // SNS の投稿にはファイルが無い。複製した行の縮小画像だけを作る
        ...(media_type === 'image' && media_path
          ? [
              this.cloudTasks.enqueueResizeImage(
                dishMediaResizeOf(id, 'media_path', media_path),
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

  /** 送られてきた 1 点を、この料理の種類（`dishes`）の素材にする */
  private async place(
    tx: Tx,
    place: Place,
    input: MenuMediaInput,
    videos: CheckedVideos,
  ): Promise<Written> {
    const { storeId, dishId } = place;
    let chosen: Media | null = null;
    let path: string | null | undefined;
    let cover: string | undefined;
    if ('id' in input) {
      // 料理から外した直後に «元に戻す» を押した場合は、削除した行を選ぶ
      chosen = await tx.dish_media.findFirst({
        where: {
          id: input.id,
          owner_store_id: storeId,
          OR: [{ deleted_at: null }, UNLINKED],
        },
        select: MEDIA_ROW,
      });
      path = chosen?.media_path;
      cover = chosen?.thumbnail_path;
    } else if (isOwnUpload(storeId, input.uploadPath, 'webp')) {
      path = 'videoPath' in input ? input.videoPath : input.uploadPath;
      cover = input.uploadPath;
    } else {
      throw unprocessable('IMAGE_UNREADABLE', 'photo does not belong to store');
    }
    if (!path || !cover) throw notFound('NOT_FOUND');
    if (await isStopped(tx, storeId, [path, cover]))
      throw notFound('NOT_FOUND');
    if (chosen?.dish_id === dishId && !chosen.deleted_at)
      return { ...chosen, startsTranscode: false };
    const placed = await this.placeFile(tx, place, path, chosen);
    if (placed)
      return placed.startsTranscode
        ? placed
        : this.retry(tx, placed, 'videoPath' in input);
    const durationMs =
      'videoPath' in input ? videos.get(input.videoPath) : undefined;
    if ('videoPath' in input && durationMs === undefined)
      throw invalidVideo('not_found');
    return this.createFile(tx, place, {
      media_type: 'videoPath' in input ? 'video' : 'image',
      media_path: path,
      thumbnail_path: cover,
      video_duration_ms: durationMs ?? null,
    });
  }

  /**
   * 登録済みのファイルを、この料理の種類の行にする。登録済みの行が無ければ null。
   * - 移す先に同じファイルの行があれば、それを使う（外して非表示にした行は、表示に戻す）。同じ素材を 2 件にしないため
   * - 運営が停止した表紙の行は使わない。停止していない表紙と一緒に送られた動画は、新しい行にする
   * - 同じ店舗のほかの料理か、口コミが使用中の行は残し、複製する
   * - そのほかは行を移す。いいねと保存を保つため
   */
  private async placeFile(
    tx: Tx,
    { storeId, itemId, dishId }: Place,
    path: string,
    /** 移す行。省略すると、同じファイルの行から選ぶ */
    chosen: Media | null,
  ): Promise<Written | null> {
    const found = await tx.dish_media.findMany({
      where: {
        owner_store_id: storeId,
        media_path: path,
        OR: [{ deleted_at: null }, UNLINKED],
      },
      orderBy: [
        { deleted_at: { sort: 'asc', nulls: 'first' } },
        { created_at: 'asc' },
      ],
      select: MEDIA_ROW,
    });
    const stopped = await findStoppedFiles(
      tx,
      storeId,
      found.map((media) => media.thumbnail_path),
    );
    const rows = found.filter((media) => !stopped.has(media.thumbnail_path));
    const same = rows.find((media) => media.dish_id === dishId);
    if (same) return this.show(tx, same, {});
    const sources = chosen ? [chosen] : rows;
    for (const media of sources)
      if (!(await isBoundToDish(tx, storeId, media.id, itemId)))
        return this.show(tx, media, { dish_id: dishId });
    if (sources.length === 0) return null;
    const [{ media_type, thumbnail_path, video_duration_ms }] = sources;
    return this.createFile(
      tx,
      { storeId, dishId },
      {
        media_type,
        media_path: path,
        thumbnail_path,
        video_duration_ms,
      },
    );
  }

  /** 料理の種類（dish_id）を変える、または、外して非表示にした行を表示に戻す */
  private async show(
    tx: Tx,
    media: Media,
    change: { dish_id?: string },
  ): Promise<Written> {
    if (!media.deleted_at && !change.dish_id)
      return { ...media, startsTranscode: false };
    const shown = await tx.dish_media.update({
      where: { id: media.id },
      data: {
        ...change,
        deleted_at: null,
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
      select: MEDIA_ROW,
    });
    return { ...shown, startsTranscode: false };
  }

  private async createFile(
    tx: Tx,
    { storeId, dishId }: Pick<Place, 'storeId' | 'dishId'>,
    file: {
      media_type: string;
      media_path: string;
      thumbnail_path: string;
      video_duration_ms: number | null;
    },
  ): Promise<Written> {
    const created = await tx.dish_media.create({
      data: {
        ...file,
        dish_id: dishId,
        owner_store_id: storeId,
        media_processing_status: 'processing',
        thumbnail_processing_status: 'processing',
      },
      select: MEDIA_ROW,
    });
    return { ...created, startsTranscode: file.media_type === 'video' };
  }

  /**
   * SNS の投稿を、この料理の種類の行にする。対象ではない投稿は null、元の種類に残した投稿は 'kept' を返す。
   * 規則は placeFile と同じ。移す先にある同じ投稿は、表示中の利用者の投稿か、この店舗が追加した投稿だけを使う
   */
  private async placePost(
    tx: Tx,
    { restaurantId }: LockedStore,
    { storeId, itemId, dishId }: Place,
    { kind, dish_media: media }: MovedLink,
  ): Promise<Written | 'kept' | null> {
    const post = media.dish_media_external_embeddings;
    if (!post || !restaurantId) return null;
    const isAddedByStore = media.added_by_store_id === storeId;
    const known = await tx.dish_media_external_embeddings.findUnique({
      where: {
        provider_external_content_id_dish_id: {
          provider: post.provider,
          external_content_id: post.external_content_id,
          dish_id: dishId,
        },
      },
      select: { dish_media_id: true },
    });
    const same =
      known &&
      (await tx.dish_media.findUniqueOrThrow({
        where: { id: known.dish_media_id },
        select: MEDIA_ROW,
      }));
    const isUsable =
      same &&
      (same.added_by_store_id === storeId ||
        (same.added_by_store_id === null && same.deleted_at === null));
    if (!isAddedByStore && !(kind === 'store_post' && isUsable)) return null;
    const key = {
      provider: post.provider,
      externalContentId: post.external_content_id,
    };
    if (await isStoppedPost(tx, restaurantId, key)) return null;
    if (isUsable) return this.show(tx, same, {});
    // 登録元の無い、非表示の同じ投稿がある。表示に戻す根拠が無いため、元の種類に残す
    if (same) return 'kept';
    if (!(await isBoundToDish(tx, storeId, media.id, itemId)))
      return this.show(tx, media, { dish_id: dishId });
    const copy = await tx.dish_media.create({
      data: {
        dish_id: dishId,
        added_by_store_id: storeId,
        media_type: media.media_type,
        media_path: media.media_path,
        media_processing_status: media.media_processing_status,
        thumbnail_path: media.thumbnail_path,
        // 縮小画像は行の ID ごとに作る
        thumbnail_processing_status: media.thumbnail_path
          ? 'processing'
          : 'completed',
        render_type: media.render_type,
        video_duration_ms: media.video_duration_ms,
      },
      select: MEDIA_ROW,
    });
    await tx.dish_media_external_embeddings.create({
      data: { ...post, dish_media_id: copy.id, dish_id: dishId },
      select: { dish_media_id: true },
    });
    return { ...copy, startsTranscode: false };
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
      select: MEDIA_ROW,
    });
    return { ...restarted, startsTranscode: true };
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
}

/** 同じ店舗のほかの料理が使用しているか、口コミが付いている場合は、行を別の料理の種類へ移せない */
async function isBoundToDish(
  tx: Tx,
  storeId: string,
  mediaId: string,
  itemId: string,
): Promise<boolean> {
  const [{ is_bound }] = await tx.$queryRaw<{ is_bound: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM restaurant_menu_item_media link
        JOIN restaurant_menu_items item ON item.id = link.menu_item_id AND item.owner_store_id = ${storeId}::uuid
        WHERE link.dish_media_id = ${mediaId}::uuid AND link.menu_item_id <> ${itemId}::uuid)
      OR EXISTS (SELECT 1 FROM dish_reviews review
        WHERE review.created_dish_media_id = ${mediaId}::uuid AND review.deleted_at IS NULL) AS is_bound`;
  return is_bound;
}

/** 料理との対応を、別の種類の行へ付け替える。並び順と、選択した人は変えない */
async function relink(
  tx: Tx,
  link: MovedLink,
  dishMediaId: string,
): Promise<void> {
  await tx.restaurant_menu_item_media.deleteMany({
    where: {
      menu_item_id: link.menu_item_id,
      dish_media_id: link.dish_media.id,
    },
  });
  // 投稿者が選択できる料理は、投稿 1 件に 1 つ。移す先の投稿に既にあれば、店舗が選択したものとして付ける
  await tx.$executeRaw`
    INSERT INTO restaurant_menu_item_media (menu_item_id, dish_media_id, kind, sort_order, linked_by)
    SELECT ${link.menu_item_id}::uuid, ${dishMediaId}::uuid,
      CASE WHEN ${link.kind} = 'author_post' AND EXISTS (SELECT 1 FROM restaurant_menu_item_media author
        WHERE author.dish_media_id = ${dishMediaId}::uuid AND author.kind = 'author_post')
        THEN 'store_post' ELSE ${link.kind} END,
      ${link.sort_order}::int, ${link.linked_by}::uuid
    ON CONFLICT (menu_item_id, dish_media_id) DO UPDATE SET sort_order = EXCLUDED.sort_order`;
}

/** 写真、または動画と表紙のどれかを、運営が停止しているか */
const isStopped = async (tx: Tx, storeId: string, files: readonly string[]) =>
  (await findStoppedFiles(tx, storeId, files)).size > 0;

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
