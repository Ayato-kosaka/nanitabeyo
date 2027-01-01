import { Injectable } from '@nestjs/common';
import {
  type CreatedPhoto,
  MAX_PHOTOS,
  type PhotoKind,
  type PhotoList,
  type StorePhoto,
  type updatePhotoInput,
} from '@shared/contracts/storeMedia';
import {
  CENTER,
  type Focal,
  parseStoreImagePath,
  withFocal,
} from '@shared/domain/storeImage';
import type { z } from 'zod';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import type { TakenImage } from './image-intake';
import { isStoppedPhoto, lockPhotos } from './photo-stops';
import { StoreImageFiles, toStoreImage } from './store-image-files';

type PhotoRow = {
  id: string;
  kind: string;
  image_path: string;
  width: number | null;
  height: number | null;
  caption: string | null;
  sort_order: number;
  is_published: boolean;
  created_at: Date;
};

/** #2197 店の写真 */
@Injectable()
export class PhotosService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
    private readonly files: StoreImageFiles,
  ) {}

  async list(store: StoreContext): Promise<PhotoList> {
    const rows = await this.transaction.db.restaurant_photos.findMany({
      where: { owner_store_id: store.storeId },
      orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }, { id: 'asc' }],
    });
    return {
      photos: rows.flatMap(toPhoto),
      canPublish: store.isVerified,
      isLinked: store.restaurantId !== null,
    };
  }

  /** 送り直し（同じ id）は 2 枚にしない */
  async create(
    store: StoreContext,
    actor: ActorContext,
    input: { id: string; kind: PhotoKind },
    taken: TakenImage,
  ): Promise<CreatedPhoto> {
    const restaurantId = linkedRestaurant(store);
    const row = await this.transaction.run(async (tx) => {
      await lockPhotos(tx, store.storeId);
      const { _count, _max } = await tx.restaurant_photos.aggregate({
        where: { owner_store_id: store.storeId },
        _count: true,
        _max: { sort_order: true },
      });
      if (_count >= MAX_PHOTOS)
        throw unprocessable('TOO_MANY_ROWS', 'too many photos', {
          max: MAX_PHOTOS,
        });
      await tx.restaurant_photos.createMany({
        data: {
          id: input.id,
          restaurant_id: restaurantId,
          owner_store_id: store.storeId,
          kind: input.kind,
          image_path: taken.path,
          width: taken.width,
          height: taken.height,
          sort_order: (_max.sort_order ?? -1) + 1,
          is_published: true,
          uploaded_by: personOf(actor),
        },
        skipDuplicates: true,
      });
      return this.find(tx, store.storeId, input.id);
    });
    if (row.image_path !== taken.path) await this.removeFiles(taken.path);
    return { photo: toPhoto(row)[0], warnings: taken.warnings };
  }

  async update(
    store: StoreContext,
    photoId: string,
    input: z.output<typeof updatePhotoInput>,
  ): Promise<StorePhoto> {
    const row = await this.transaction.run(async (tx) => {
      await lockPhotos(tx, store.storeId);
      const before = await this.find(tx, store.storeId, photoId);
      if (input.isPublished)
        await assertNotStopped(tx, store.storeId, before.image_path);
      return tx.restaurant_photos.update({
        where: { id: photoId },
        data: {
          // 代表の 1 枚の種類は «代表にする» の操作だけが決める
          ...(before.kind === 'cover' ? {} : { kind: input.kind }),
          caption: input.caption,
          is_published: input.isPublished,
          ...(input.focal
            ? { image_path: withFocal(before.image_path, input.focal) }
            : {}),
        },
      });
    });
    return toPhoto(row)[0];
  }

  /** 代表の 1 枚を選ぶ。前の代表は外れる（元の写真はどちらも残る） */
  async setCover(
    store: StoreContext,
    actor: ActorContext,
    input: { photoId: string; focal?: Focal },
  ): Promise<StorePhoto> {
    const row = await this.transaction.run(async (tx) => {
      await lockPhotos(tx, store.storeId);
      const source = await this.find(tx, store.storeId, input.photoId);
      await assertNotStopped(tx, store.storeId, source.image_path);
      await tx.restaurant_photos.deleteMany({
        where: { owner_store_id: store.storeId, kind: 'cover' },
      });
      const created = await tx.restaurant_photos.create({
        data: {
          restaurant_id: linkedRestaurant(store),
          owner_store_id: store.storeId,
          kind: 'cover',
          image_path: withFocal(source.image_path, input.focal ?? CENTER),
          width: source.width,
          height: source.height,
          caption: source.caption,
          sort_order: -1,
          is_published: true,
          uploaded_by: personOf(actor),
        },
      });
      await this.record(tx, store, 'photo.cover_changed', created.id);
      return created;
    });
    return toPhoto(row)[0];
  }

  async remove(store: StoreContext, photoId: string): Promise<void> {
    const path = await this.transaction.run(async (tx) => {
      await lockPhotos(tx, store.storeId);
      const row = await this.find(tx, store.storeId, photoId);
      await tx.restaurant_photos.delete({ where: { id: photoId } });
      await this.record(tx, store, 'photo.deleted', photoId);
      return row.image_path;
    });
    await this.removeFiles(path);
  }

  async reorder(store: StoreContext, ids: readonly string[]): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockPhotos(tx, store.storeId);
      await tx.$executeRaw`
        UPDATE restaurant_photos SET sort_order = wanted.position - 1
        FROM unnest(${[...ids]}::uuid[]) WITH ORDINALITY AS wanted(id, position)
        WHERE restaurant_photos.id = wanted.id
          AND restaurant_photos.owner_store_id = ${store.storeId}::uuid
          AND restaurant_photos.kind <> 'cover'`;
    });
  }

  private async find(
    tx: Tx,
    storeId: string,
    photoId: string,
  ): Promise<PhotoRow> {
    const row = await tx.restaurant_photos.findFirst({
      where: { id: photoId, owner_store_id: storeId },
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }

  /** 同じ画像を、代表の 1 枚・コース・お知らせがまだ使っていれば残す */
  private async removeFiles(path: string): Promise<void> {
    const parsed = parseStoreImagePath(path);
    if (!parsed) return;
    const { directory, storeId } = parsed;
    const [{ is_used }] = await this.transaction.db.$queryRaw<
      { is_used: boolean }[]
    >`
      SELECT EXISTS (SELECT 1 FROM restaurant_photos
          WHERE owner_store_id = ${storeId}::uuid AND starts_with(image_path, ${directory}))
        OR EXISTS (SELECT 1 FROM restaurant_news
          WHERE owner_store_id = ${storeId}::uuid AND starts_with(image_path, ${directory}))
        OR EXISTS (SELECT 1 FROM booking.courses, unnest(image_paths) AS used(path)
          WHERE store_id = ${storeId}::uuid AND starts_with(used.path, ${directory})) AS is_used`;
    if (!is_used) await this.files.remove(directory);
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    targetId: string,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'photo',
      targetId,
    });
}

/** 運営が掲載を停止した写真は、停止が解除されるまで公開できない。新しく送信した写真は、別のファイルになるため照合しない */
async function assertNotStopped(
  tx: Tx,
  storeId: string,
  path: string,
): Promise<void> {
  if (await isStoppedPhoto(tx, storeId, path))
    throw unprocessable('PHOTO_STOPPED');
}

/** 写真とメニューは店舗マスターの行に付く。まだ結び付いていない店は持てない */
export function linkedRestaurant(
  store: Pick<StoreContext, 'restaurantId'>,
): string {
  if (!store.restaurantId) throw conflict('STORE_NOT_LINKED');
  return store.restaurantId;
}

/** «だれが» の列に入れる ID。ログインした人か、共用端末で PIN を入れた人 */
export function personOf(actor: ActorContext): string {
  if ('userId' in actor && actor.userId) return actor.userId;
  if (actor.kind === 'staff') return actor.staffId;
  throw new Error(`PERSON_REQUIRED: ${actor.kind}`);
}

const toPhoto = (row: PhotoRow): StorePhoto[] => {
  const image = toStoreImage(row.image_path);
  if (!image) return [];
  return [
    {
      id: row.id,
      kind: row.kind as PhotoKind,
      image,
      width: row.width,
      height: row.height,
      caption: row.caption,
      isPublished: row.is_published,
      sortOrder: row.sort_order,
      createdMs: row.created_at.getTime(),
    },
  ];
};
