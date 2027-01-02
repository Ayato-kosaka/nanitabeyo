import { env } from '../../core/config/env';
import { buildTranscodedPath } from '../../core/storage/storage.utils';
import type { TranscoderService } from '../../core/transcoder/transcoder.service';

/**
 * 投稿の動画の変換（HLS）。利用者の投稿と、店舗が料理に登録した動画（menu-media.service.ts）で共通。
 * 完了すると、内部の webhook（internal/transcoder）が `record_id` の行を completed にする。
 */
export const dishMediaTranscodeOf = (
  recordId: string,
  originalPath: string,
): Parameters<TranscoderService['createTranscodeJob']>[0] => {
  const playlist = buildTranscodedPath({
    table: 'dish_media',
    column: 'media_path',
    recordId,
    originalPath,
  });
  return {
    inputUri: `gs://${env.GCS_BUCKET_NAME}/${originalPath}`,
    // 出力先はフォルダで指定する
    outputUri: `gs://${env.GCS_BUCKET_NAME}/${playlist.replace(/\/master\.m3u8$/, '/')}`,
    labels: {
      table_name: 'dish_media',
      column_name: 'media_path',
      record_id: recordId,
    },
  };
};
