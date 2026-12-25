import type { CloudTasksService } from '../../core/cloud-tasks/cloud-tasks.service';

/**
 * 投稿の写真の縮小。`media_path` は画面いっぱいの表示用、`thumbnail_path` は一覧用で、どちらも 9:16。
 * 店舗が品目に付けた写真（menu-photos.service.ts）も同じ大きさにする。
 *
 * 【設計】DishMediaService のメソッドにしない。あちらは要求ごとに作られる（CDN のクッキーを扱うため）ので、
 * 注入した側のモジュールまで要求ごとに作られ、onModuleInit で行う登録が動かなくなる。
 */
export const dishMediaResizeOf = (
  recordId: string,
  column: 'media_path' | 'thumbnail_path',
  originalPath: string,
): Parameters<CloudTasksService['enqueueResizeImage']>[0] => ({
  table: 'dish_media',
  column,
  recordId,
  size: column === 'media_path' ? 1024 : 256,
  aspectRatio: 9 / 16,
  originalPath,
});
