import { TableRow } from '../utils/devDB.types';
import { Prisma } from '../prisma';


export type PrismaRestaurants = Omit<Prisma.RestaurantsGroupByOutputType, '_count' | '_avg' | '_sum' | '_min' | '_max'>;

// #2375 `closed_at` と `locked_columns` は、開発用の DB にだけある（migration 20261224T0050）。
// Prisma 側は `@ignore` で型に出していないため、通信用の型からも外す。両方の環境に適用して `@ignore` を外すと、
// convertSupabaseToPrisma_Restaurants が型エラーになるので、そのときに両方向の関数へ列を加える。
export type SupabaseRestaurants = Omit<TableRow<'restaurants'>, 'closed_at' | 'locked_columns'>;

/**
 * #1779 `image_url` / `plus_code` / `address_components` は **2026-09-24 に dev から
 * 実際に削除した**（migration `20260924T0100_drop_google_derived_columns.sql`）。
 *
 * ⚠️ もう «渡されなくてもよい列» ではなく **存在しない列**である。
 *    `DROPPED_COLUMNS` を `keyof` の制約として使う形は、列が消えた瞬間に
 *    `TS2344` で落ちる（実際に落ちた: run 35990341765）。型から名前ごと消すのが正しい。
 */

/**
 * Supabase 型 → Prisma 型 に変換
 * @param supabase 通信用の Supabase 型オブジェクト
 * @returns アプリ内部用の Prisma 型オブジェクト
 */
export function convertSupabaseToPrisma_Restaurants(
  supabase: SupabaseRestaurants,
): PrismaRestaurants {
  return {
    id: supabase.id,
    google_place_id: supabase.google_place_id,
    name: supabase.name,
    name_language_code: supabase.name_language_code,
    latitude: supabase.latitude,
    longitude: supabase.longitude,

    image_path: supabase.image_path,
    // #843 その行を誰が作ったか（user / owner / pipeline / manual）。
    // 9_1 の同期はこの値が 'pipeline' の行だけを上書きする。
    created_by_source: supabase.created_by_source,
    // #1681 表示用の1行住所と ISO-3166-1 alpha-2。どちらもオープンデータ由来で、
    // 係争地域など国が引けない店があるため NULL 許容。
    address: supabase.address,
    country_code: supabase.country_code,
    // #1671 州・県の識別子。ISO 3166-2 «風» だが ISO そのものではない
    // （値は country_code + '-' + Google の administrative_area_level_1.shortText）。
    subterritory_code: supabase.subterritory_code,
    created_at: new Date(supabase.created_at),
    // #843 店提案 catalog との名寄せ監査用の metadata（migration 20260823T0000）
    source_seed_id: supabase.source_seed_id,
    source_names: supabase.source_names,
    source_row_hash: supabase.source_row_hash,
    synced_at: supabase.synced_at !== null ? new Date(supabase.synced_at) : null,
  };
}

/**
 * Prisma 型 → Supabase 型 に変換
 * @param prisma アプリ内部で操作される Prisma 型オブジェクト
 * @returns API 通信用の Supabase 型オブジェクト
 */
export function convertPrismaToSupabase_Restaurants(prisma: PrismaRestaurants): SupabaseRestaurants {
  return {
    id: prisma.id,
    google_place_id: prisma.google_place_id,
    name: prisma.name,
    name_language_code: prisma.name_language_code,
    latitude: prisma.latitude,
    longitude: prisma.longitude,
    location: null,
    image_path: prisma.image_path,
    created_by_source: prisma.created_by_source,
    address: prisma.address,
    country_code: prisma.country_code,
    subterritory_code: prisma.subterritory_code,
    created_at: prisma.created_at?.toISOString() ?? null,
    source_seed_id: prisma.source_seed_id,
    source_names: prisma.source_names,
    source_row_hash: prisma.source_row_hash,
    synced_at: prisma.synced_at?.toISOString() ?? null,
  };
}
