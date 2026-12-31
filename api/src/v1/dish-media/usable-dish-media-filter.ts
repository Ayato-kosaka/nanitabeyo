// api/src/v1/dish-media/usable-dish-media-filter.ts
//
// #1798 「使える dish_media」の判定を 1 箇所へ引き出す。
//
// 【なぜ切り出すか】
// `findDishMediaIds`（店提案）と `findDishMediaByRestaurant`（店舗詳細）が
// 同じ判定をそれぞれ生 SQL へ書いていた結果、後者だけ `playback_status` の
// 除外が追随せず既にずれていた（#1798）。以後は判定をここへ 1 本化し、
// 両方の生 SQL がこの `Prisma.sql` フラグメントを埋め込む形にする。
// 片方だけへコピペし直すと usable-dish-media-filter.spec.ts が落ちる。
//
// 【埋め込み先の前提】
// dish_media は必ずエイリアス `dm` を使うこと（`dm.deleted_at` / `dm.user_id` /
// `dm.media_processing_status` / `dm.id` を参照する）。
//
// 【条件それぞれの理由】
// - `dm.deleted_at IS NULL`
//   #1513 論理削除済みの投稿はどの経路にも出さない
// - 投稿者が退会していない
//   #1511 投稿・レビューには専用の削除カラムを持たせておらず、作者の
//   `users.deleted_at` を辿って判定する（アカウント削除は users 行を残したまま
//   `deleted_at` を立てる設計のため）
// - `dm.media_processing_status = 'completed'`
//   #1257 実体（GCS original）が届いていない行を「原本到達の代理指標」で除外する。
//   processing のまま固着した行と failed 行は原因が違うだけでどちらも公開してはいけない
// - 埋め込みが再生不能と分かっていない
//   #1641 権利ブロックや埋め込み非許可の YouTube 動画など、開いても再生できないと
//   分かっている埋め込みは出さない。**`unknown`（判定できなかった）は弾かない**
//   （provider が仕様を変えた日に取り込み済みの投稿が一斉に消えるのを避けるため）。
//   等値/不等値比較で書くと、取り込み以外の投稿（dmee 行を持たない）が NULL 比較で
//   全部落ちるため、必ず NOT EXISTS で書く
// - 店舗が登録した写真・動画は、いま提供している料理のものだけ
//   #2247 掲載中か・売り切れかの判定は store-media.ts が持つ。提案と一覧では、売り切れの料理も除く
//   （いま提供していない料理を提案しないため）
// - 店舗が追加した SNS の投稿は、その店舗のページと、付いている料理が掲載中の間だけ
//   #2377 判定は store-media.ts（IS_SHOWN_IF_ADDED_DM）が持つ。提案と一覧の両方で同じ条件を使う
//
// 【2 つに分ける理由】
// #2246 店舗詳細の «この店の料理» は、売り切れの料理も «売り切れ» と付けて表示する。店舗の素材の条件だけが
// 異なるため、共通の条件（VISIBLE_DISH_MEDIA_CONDITIONS）に、提案・一覧だけが売り切れの除外を足す。

import { Prisma } from '../../../../shared/prisma/client';
import {
  IS_LISTED_OR_POST_OF_DM,
  IS_SHOWN_IF_ADDED_DM,
  ORDERABLE_MENU_ITEM_OF_DM,
} from './store-media';

const PLAYABLE_CONDITIONS = Prisma.sql`
  AND dm.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM users u
    WHERE u.id = dm.user_id
      AND u.deleted_at IS NOT NULL
  )
  AND dm.media_processing_status = 'completed'
  AND NOT EXISTS (
    SELECT 1 FROM dish_media_external_embeddings dmee
    WHERE dmee.dish_media_id = dm.id
      AND dmee.playback_status = 'not_playable'
  )
  AND ${IS_SHOWN_IF_ADDED_DM}`;

/** 一般向けに表示できる素材。売り切れの料理の写真・動画も含む */
export const VISIBLE_DISH_MEDIA_CONDITIONS = Prisma.sql`${PLAYABLE_CONDITIONS}
  AND ${IS_LISTED_OR_POST_OF_DM}`;

export const USABLE_DISH_MEDIA_CONDITIONS = Prisma.sql`${PLAYABLE_CONDITIONS}
  AND (dm.owner_store_id IS NULL OR EXISTS (SELECT 1 ${ORDERABLE_MENU_ITEM_OF_DM}))
`;
