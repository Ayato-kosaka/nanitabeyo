import { type GuestLinkKind, isLinkCode } from '@shared/domain/guestLink';
import type { Tx } from './business-transaction';
import { guestLinkCode, hashSecret } from './secrets';

/**
 * #2267 通知に記載する短い URL のコードを登録して返す。何度呼び出しても同じコードになる。
 * 別の対象とコードが一致した場合は null（他のお客様の予約が開くことを防ぐ。呼び出す側は長い形を使う）
 */
export async function issueGuestLink(
  tx: Tx,
  storeId: string,
  kind: GuestLinkKind,
  targetId: string,
): Promise<string | null> {
  const code = guestLinkCode(kind, targetId);
  const code_hash = hashSecret(code);
  const { count } = await tx.guest_links.createMany({
    data: { code_hash, store_id: storeId, kind, target_id: targetId },
    skipDuplicates: true,
  });
  if (count === 1) return code;
  const existing = await tx.guest_links.findUnique({
    where: { code_hash },
    select: { target_id: true },
  });
  return existing?.target_id === targetId ? code : null;
}

type LinkWhere<C extends string> = { id?: { in: string[] } } & {
  [K in C]: string | { not: null };
};
/**
 * URL の値から、対象の行を探す条件を作る。短い形は対応表から、長い形は行のハッシュから探す。
 *
 * 【設計】短い形でも、長い形のハッシュ（column）が残っていることを条件にする。顧客の情報の削除と店舗の退会は、
 * その列を NULL にして URL を無効にするため、短い URL も同時に無効になる
 */
export async function whereOfGuestLink<C extends string>(
  tx: Tx,
  token: string,
  column: C,
): Promise<LinkWhere<C>> {
  if (!isLinkCode(token)) {
    return { [column]: hashSecret(token) } as LinkWhere<C>;
  }
  const link = await tx.guest_links.findUnique({
    where: { code_hash: hashSecret(token) },
    select: { target_id: true },
  });
  return {
    id: { in: link ? [link.target_id] : [] },
    [column]: { not: null },
  } as LinkWhere<C>;
}
