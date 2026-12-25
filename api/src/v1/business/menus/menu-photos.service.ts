import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { MenuPhotoInput } from '@shared/contracts/menus';
import type { UploadedMenuPhoto } from '@shared/contracts/storeMedia';
import type { MenuPhoto } from '@shared/domain/menu';
import type { Focal } from '@shared/domain/storeImage';
import type { Request } from 'express';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { CloudTasksService } from '../../../core/cloud-tasks/cloud-tasks.service';
import { env } from '../../../core/config/env';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { StorageService } from '../../../core/storage/storage.service';
import { dishMediaResizeOf } from '../../dish-media/dish-media-resize';
import {
  buildCdnUrlFromPath,
  buildDishMediaImageUrl,
  buildDishMediaThumbnailUrl,
} from '../../dish-media/dish-media-thumbnail';
import { DishesRepository } from '../../dishes/dishes.repository';
import { ImageIntake } from '../media/image-intake';
import { linkedRestaurant, personOf } from '../media/photos.service';

/** 店舗が登録した写真だけ。同じ品目に関連付けた SNS の投稿は、動画として別に扱う */
export const STORE_PHOTOS = {
  where: {
    dish_media: { is: { owner_store_id: { not: null }, deleted_at: null } },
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
        media_path: true,
        media_processing_status: true,
        thumbnail_path: true,
        thumbnail_processing_status: true,
      },
    },
  },
} satisfies Prisma.restaurant_menu_items$restaurant_menu_item_mediaArgs;
type PhotoLink = Prisma.restaurant_menu_item_mediaGetPayload<{
  select: (typeof STORE_PHOTOS)['select'];
}>;
type Photo = PhotoLink['dish_media'];

/** `photos` を省くと、写真は変えずに、料理カテゴリーの変更だけを写真へ反映する */
type Target = { itemId: string; photos?: readonly MenuPhotoInput[] };

/**
 * #2247 品目の写真。
 *
 * 【設計】
 * - 写真は一般向けの投稿と同じ `dish_media` に入れる。品目との対応は `restaurant_menu_item_media` が持つ。
 * - `dish_media.dish_id` は «店舗 × 品目の料理カテゴリー» の料理。品目のカテゴリーを変えたら、写真も移す。
 * - 投稿者のいる投稿と区別するため、`user_id` は入れずに `owner_store_id` を入れる。
 * - 一般向けに出る条件は `usable-dish-media-filter.ts` にある（ここでは出し分けない）。
 */
@Injectable()
export class MenuPhotosService {
  constructor(
    private readonly intake: ImageIntake,
    private readonly storage: StorageService,
    private readonly dishes: DishesRepository,
    private readonly cloudTasks: CloudTasksService,
    private readonly logger: AppLoggerService,
  ) {}

  /** 切り抜いて置く。品目の保存に使うまで、どこにも表示されない */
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

  toMenuPhotos(links: readonly PhotoLink[]): MenuPhoto[] {
    return links.flatMap(({ dish_media: photo }) => {
      const thumbnailUrl = buildDishMediaThumbnailUrl(this.storage, photo);
      if (!photo.media_path || !thumbnailUrl) return [];
      const imageUrl = buildDishMediaImageUrl(this.storage, {
        ...photo,
        media_path: photo.media_path,
      });
      return { id: photo.id, thumbnailUrl, imageUrl };
    });
  }

  /**
   * 品目の写真を、送られてきた並びにそろえる。品目の列を書いた後、同じトランザクションの中で呼ぶ。
   * 返した写真は、コミットの後に `resize` へ渡す。
   */
  async sync(
    tx: Tx,
    store: StoreContext,
    actor: ActorContext,
    targets: readonly Target[],
  ): Promise<Photo[]> {
    if (targets.length === 0) return [];
    // 同じ写真を複数の品目が使う。付け外しが同時に来ても、使用中の写真を削除しない
    await lockPhotos(tx, store.storeId);
    const rows = await tx.restaurant_menu_items.findMany({
      where: { id: { in: targets.map((target) => target.itemId) } },
      select: {
        id: true,
        restaurant_id: true,
        dish_category_id: true,
        restaurant_menu_item_media: STORE_PHOTOS,
      },
    });
    const wantedOf = new Map(targets.map((row) => [row.itemId, row.photos]));
    const removed = new Set<string>();
    const written: Photo[] = [];
    for (const row of rows) {
      const current = row.restaurant_menu_item_media.map(
        (link) => link.dish_media,
      );
      const wanted = wantedOf.get(row.id) ?? current;
      if (wanted.length === 0 && current.length === 0) continue;
      if (wanted.length > 0 && !row.dish_category_id)
        throw unprocessable('DISH_CATEGORY_REQUIRED', undefined, {
          itemIds: [row.id],
        });
      const photos: Photo[] = [];
      if (wanted.length > 0 && row.dish_category_id) {
        const dish = await this.dishes.createOrGetDishForCategory(tx, {
          restaurant_id: row.restaurant_id,
          category_id: row.dish_category_id,
        });
        for (const photo of wanted)
          photos.push(await this.place(tx, store, row.id, dish.id, photo));
      }
      const ids = [...new Set(photos.map((photo) => photo.id))];
      const isSame = ids.join() === current.map((photo) => photo.id).join();
      if (!isSame) {
        const dropped = current.filter((photo) => !ids.includes(photo.id));
        dropped.forEach((photo) => removed.add(photo.id));
        await this.link(tx, row.id, ids, dropped, personOf(actor));
      }
      written.push(...photos);
    }
    await this.removeUnused(tx, [...removed]);
    return written;
  }

  /** 縮小が終わるまで、一般向けの店舗提案には出ない。積めなくても保存は成功しているため、記録だけを残す */
  async resize(photos: readonly Photo[]): Promise<void> {
    const waiting = photos.filter(
      (photo) =>
        photo.media_processing_status !== 'completed' ||
        photo.thumbnail_processing_status !== 'completed',
    );
    const results = await Promise.allSettled(
      waiting.flatMap(({ id, media_path, thumbnail_path }) => [
        this.cloudTasks.enqueueResizeImage(
          dishMediaResizeOf(id, 'media_path', media_path as string),
        ),
        this.cloudTasks.enqueueResizeImage(
          dishMediaResizeOf(id, 'thumbnail_path', thumbnail_path),
        ),
      ]),
    );
    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length > 0)
      this.logger.error('MenuPhotoResizeNotQueued', 'resize', {
        dishMediaIds: waiting.map((photo) => photo.id),
        failedCount: failed.length,
      });
  }

  /** 送られてきた 1 枚を、この品目の料理（dish）の写真にする */
  private async place(
    tx: Tx,
    store: StoreContext,
    itemId: string,
    dishId: string,
    input: MenuPhotoInput,
  ): Promise<Photo> {
    const { select } = STORE_PHOTOS.select.dish_media;
    let chosen: Photo | null = null;
    let path: string | null | undefined;
    if ('id' in input) {
      chosen = await this.findChosen(tx, store.storeId, input.id);
      path = chosen?.media_path;
    } else if (isOwnUpload(store.storeId, input.uploadPath)) {
      path = input.uploadPath;
    } else {
      throw unprocessable('IMAGE_UNREADABLE', 'photo does not belong to store');
    }
    if (!path || (await this.isStopped(tx, store.storeId, path)))
      throw notFound('NOT_FOUND');
    if (chosen?.dish_id === dishId) return chosen;
    // 送り直しや、別の料理から戻したときに、同じ写真を 2 枚にしない
    const copies = await tx.dish_media.findMany({
      where: {
        owner_store_id: store.storeId,
        deleted_at: null,
        media_path: path,
      },
      orderBy: { created_at: 'asc' },
      select,
    });
    const same = copies.find((photo) => photo.dish_id === dishId);
    if (same) return same;
    for (const { id } of copies) {
      if (await this.isBoundToDish(tx, id, itemId)) continue;
      return tx.dish_media.update({
        where: { id },
        data: {
          dish_id: dishId,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select,
      });
    }
    return tx.dish_media.create({
      data: {
        dish_id: dishId,
        owner_store_id: store.storeId,
        media_type: 'image',
        media_path: path,
        media_processing_status: 'processing',
        thumbnail_path: path,
        thumbnail_processing_status: 'processing',
      },
      select,
    });
  }

  /**
   * 運営が掲載を停止した画像か。停止した行は、品目との対応が残ったまま削除されている（`stopMenuPhoto`）。
   *
   * 【設計】行の ID ではなく画像（`media_path`）で判定する。ID だけで判定すると、送信済みの画像の
   * 送り直しや、別の料理に登録した複製から、停止した画像を再び掲載できる。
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

  /** 店舗が選んだ登録済みの写真。品目から外した直後に «元に戻す» を押したときは、削除も取り消す */
  private async findChosen(
    tx: Tx,
    storeId: string,
    id: string,
  ): Promise<Photo | null> {
    const { select } = STORE_PHOTOS.select.dish_media;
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

  /** ほかの品目が使っているか、利用者がこの写真から記録を付けた写真は、別の料理へ動かせない */
  private async isBoundToDish(
    tx: Tx,
    photoId: string,
    itemId: string,
  ): Promise<boolean> {
    const [{ is_bound }] = await tx.$queryRaw<{ is_bound: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM restaurant_menu_item_media
          WHERE dish_media_id = ${photoId}::uuid AND menu_item_id <> ${itemId}::uuid)
        OR EXISTS (SELECT 1 FROM dish_reviews WHERE created_dish_media_id = ${photoId}::uuid) AS is_bound`;
    return is_bound;
  }

  private async link(
    tx: Tx,
    itemId: string,
    ids: readonly string[],
    dropped: readonly Photo[],
    personId: string,
  ): Promise<void> {
    await tx.restaurant_menu_item_media.deleteMany({
      where: {
        menu_item_id: itemId,
        dish_media_id: { in: dropped.map((photo) => photo.id) },
      },
    });
    await tx.$executeRaw`
      INSERT INTO restaurant_menu_item_media (menu_item_id, dish_media_id, sort_order, linked_by)
      SELECT ${itemId}::uuid, wanted.id, wanted.position - 1, ${personId}::uuid
      FROM unnest(${[...ids]}::uuid[]) WITH ORDINALITY AS wanted(id, position)
      ON CONFLICT (menu_item_id, dish_media_id) DO UPDATE SET sort_order = EXCLUDED.sort_order`;
  }

  /** どの品目からも外れた写真。保存・いいねをした利用者には «削除された投稿» と表示する */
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

/** 同じ店舗の写真への変更を、1 つずつ順に行う */
const lockPhotos = (tx: Tx, storeId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`menu-photos:${storeId}`}, 0))`;

/**
 * 運営による掲載の停止。登録した店舗の ID を返し、すでに掲載していなければ null を返す。
 *
 * 【設計】同じ画像を別の料理にも登録していると、行は料理ごとに分かれる。1 行だけを停止すると残りが
 * 表示され続けるため、同じ画像の行をすべて停止する。品目との対応は残し、停止の記録として使う（`isStopped`）。
 */
export async function stopMenuPhoto(
  tx: Tx,
  id: string,
): Promise<string | null> {
  const photo = await tx.dish_media.findFirst({
    where: { id, owner_store_id: { not: null }, deleted_at: null },
    select: { owner_store_id: true, media_path: true },
  });
  if (!photo?.owner_store_id) return null;
  await lockPhotos(tx, photo.owner_store_id);
  const { count } = await tx.dish_media.updateMany({
    where: { ...photo, deleted_at: null },
    data: {
      deleted_at: new Date(),
      updated_at: new Date(),
      lock_no: { increment: 1 },
    },
  });
  return count > 0 ? photo.owner_store_id : null;
}

const uploadDirectory = (storeId: string) =>
  `${env.API_NODE_ENV}/store-uploads/${storeId}/`;
const isOwnUpload = (storeId: string, path: string) =>
  path.startsWith(uploadDirectory(storeId)) &&
  /^[0-9a-f-]{36}\.webp$/.test(path.slice(uploadDirectory(storeId).length));
