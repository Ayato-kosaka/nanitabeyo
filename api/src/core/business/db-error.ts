import { BusinessException, conflict, notFound } from './business-error';

type DbError = { sqlState: string; constraint: string | null };

/**
 * DB の例外から SQLSTATE と制約名を取り出す。
 *
 * ⚠️ driver adapter 経由では入れ物が 3 通りある。
 * - ORM の呼び出し: `PrismaClientKnownRequestError`（P2002 など。制約名は `meta` の奥）
 * - 生 SQL: `P2010`。元の例外は `meta.driverAdapterError`
 * - COMMIT・除外制約: `DriverAdapterError` がそのまま飛んでくる
 */
export function readDbError(error: unknown): DbError | null {
  const e = error as {
    code?: unknown;
    cause?: unknown;
    meta?: { driverAdapterError?: { cause?: unknown }; code?: unknown };
  } | null;
  const cause = (e?.meta?.driverAdapterError?.cause ?? e?.cause) as
    | {
        originalCode?: unknown;
        code?: unknown;
        originalMessage?: unknown;
        constraint?: { index?: unknown; fields?: unknown } | null;
      }
    | undefined;
  const sqlState =
    cause?.originalCode ??
    cause?.code ??
    (
      { P2002: '23505', P2003: '23503', P2034: '40001' } as Record<
        string,
        string
      >
    )[String(e?.code)];
  if (typeof sqlState !== 'string' || !/^[0-9A-Z]{5}$/.test(sqlState))
    return null;
  const named = /constraint "([a-z0-9_]+)"/.exec(
    String(cause?.originalMessage ?? ''),
  );
  const index = cause?.constraint?.index;
  return {
    sqlState,
    constraint: named?.[1] ?? (typeof index === 'string' ? index : null),
  };
}

type ConflictCode = Parameters<typeof conflict>[0];
/** 制約の名前 → 画面が出し分ける code。無いものは汎用の CONFLICT */
const CONSTRAINT_CODES: Readonly<Record<string, ConflictCode>> = {
  ex_booking_reservation_tables_overlap: 'TABLE_OVERLAP',
  ex_ads_campaigns_overlap: 'CAMPAIGN_OVERLAPS',
  uq_business_stores_slug: 'SLUG_TAKEN',
  uq_business_stores_verified_restaurant: 'STORE_ALREADY_VERIFIED',
  uq_booking_tables_name: 'TABLE_NAME_TAKEN',
  uq_booking_seat_types_name: 'SEAT_TYPE_NAME_TAKEN',
  uq_restaurant_menu_sections_name: 'SECTION_NAME_TAKEN',
};

/** DB の例外のうち、利用者の操作で起きうるものを意味のある code に変える。ほかは null（= 500 のまま） */
export function toBusinessException(error: unknown): BusinessException | null {
  const db = readDbError(error);
  if (!db) return null;
  const code = db.constraint ? CONSTRAINT_CODES[db.constraint] : undefined;
  switch (db.sqlState) {
    case '23P01':
      return conflict(code ?? 'TIME_OVERLAP', 'overlapping range');
    case '23505':
      return conflict(code ?? 'ALREADY_EXISTS', 'duplicate');
    // 直列化の失敗・行き詰まり・ロック待ちの時間切れ。同じ要求をもう一度送れば通る
    case '40001':
    case '40P01':
    case '55P03':
      return conflict('TRY_AGAIN', 'concurrent update');
    // 参照先が無い（ほかの人が消した・別の店の ID を渡した）
    case '23503':
      return notFound('REFERENCE_NOT_FOUND', 'referenced row is missing');
    default:
      return null;
  }
}
