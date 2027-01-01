import { parseStoreImagePath } from '@shared/domain/storeImage';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import { findStoppedFiles } from '../../dish-media/store-media-writes';

/**
 * #2380 運営による、店舗の写真（restaurant_photos）の掲載の停止。
 *
 * 【設計】
 * - 停止は、料理の写真・動画と同じ表（restaurant_media_stops）に、店舗とファイルの場所で記録する。写真の行の公開の設定だけで
 *   止めると、店舗が公開の設定を変更するか、メイン写真に設定することで、表示に戻せるため。
 * - `image_path` の末尾は表示範囲の中心であり、変更しても同じファイルを指す。記録と照合には、末尾を除いた場所を使う。
 */

/** 並び順・«メイン写真は 1 枚»・停止の照合を、同時に来た 2 つの操作で崩さない */
export const lockPhotos = (tx: Tx, storeId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`photos:${storeId}`}, 0))`;

const fileOf = (path: string) => parseStoreImagePath(path)?.directory ?? path;
/** `fileOf` と同じ値（SQL の式） */
export const photoFileSql = (path: Prisma.Sql) =>
  Prisma.sql`regexp_replace(${path}, '/x[0-9]+y[0-9]+$', '')`;
/** 店舗の写真の停止か。料理の写真・動画とは、ファイルの保存先が異なる。`stop` は restaurant_media_stops */
export const IS_STOP_OF_STORE_PHOTO = Prisma.sql`COALESCE(stop.media_path LIKE '%/store-media/%', false)`;

/** 運営が掲載を停止した写真か。lockPhotos の後に呼ぶ */
export const isStoppedPhoto = async (
  tx: Tx,
  storeId: string,
  path: string,
): Promise<boolean> =>
  (await findStoppedFiles(tx, storeId, [fileOf(path)])).size > 0;

/**
 * 掲載を停止して、店舗の ID を返す。すでに公開していなければ null を返す。
 * メイン写真は、元の写真と同じファイルを指す別の行である。片方だけを停止すると、もう片方が表示され続けるため、両方を停止する。
 * メイン写真の設定は解除する。残すと、店舗の画面では設定済み、一般向けの画面では先頭の写真が表示される状態になる
 */
export async function stopStorePhoto(
  tx: Tx,
  id: string,
  by: { personId: string; reason: string },
): Promise<string | null> {
  const found = await tx.restaurant_photos.findUnique({
    where: { id },
    select: { owner_store_id: true },
  });
  if (!found) return null;
  const storeId = found.owner_store_id;
  await lockPhotos(tx, storeId);
  const photo = await tx.restaurant_photos.findFirst({
    where: { id, is_published: true },
    select: { restaurant_id: true, image_path: true },
  });
  if (!photo) return null;
  const file = fileOf(photo.image_path);
  await tx.$executeRaw`
    INSERT INTO restaurant_media_stops (restaurant_id, owner_store_id, media_path, reason, stopped_by)
    VALUES (${photo.restaurant_id}::uuid, ${storeId}::uuid, ${file}, ${by.reason}, ${by.personId}::uuid)
    ON CONFLICT DO NOTHING`;
  await tx.$executeRaw`
    DELETE FROM restaurant_photos cover
    WHERE cover.owner_store_id = ${storeId}::uuid AND cover.kind = 'cover'
      AND ${photoFileSql(Prisma.sql`cover.image_path`)} = ${file}
      AND EXISTS (SELECT 1 FROM restaurant_photos original
        WHERE original.owner_store_id = cover.owner_store_id AND original.kind <> 'cover'
          AND ${photoFileSql(Prisma.sql`original.image_path`)} = ${file})`;
  await tx.$executeRaw`
    UPDATE restaurant_photos SET is_published = false
    WHERE owner_store_id = ${storeId}::uuid AND ${photoFileSql(Prisma.sql`image_path`)} = ${file}`;
  return storeId;
}
