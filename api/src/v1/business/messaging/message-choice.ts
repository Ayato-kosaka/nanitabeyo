import { readMerged } from '@shared/domain/ledger/merged';
import type { MessageKind } from '@shared/domain/messaging';
import { contentHash } from '../../../core/business/content-hash';
import type { Contents } from './message-composer';

/**
 * #2194 «いまの予約» と «最後に送った知らせ» から、次に何を送るかを決める。
 *
 * 【設計】操作 1 つにつき 1 通ではなく、客が知っている内容と食い違っているかで決める。続けて 3 回直しても
 * 届くのは最後の 1 通で、直して元に戻せば何も届かない。
 */
export type LastMessage = { kind: string; digest: string } | null;

/** 予約の動きとして数える知らせ（前日の確認は «内容を知らせた» ことに数えない） */
export const STATE_KINDS = [
  'requested',
  'confirmed',
  'changed',
  'cancelled',
  'request_declined',
] as const satisfies readonly MessageKind[];
export type StateKind = (typeof STATE_KINDS)[number];

/** 作ってすぐの取り消しは、店の押し間違い */
const MISTAKE_MS = 10 * 60_000;

/** 客が «変わった» と思う項目だけ。卓の番号や店のメモが変わっても知らせない */
export const digestOf = (row: Contents) =>
  contentHash([
    row.start_at.getTime(),
    row.party_size,
    row.courses.map((course) => [course.name, course.quantity]),
  ]).slice(0, 16);

/**
 * サイトから来た予約の連絡はサイトがする。店に直接来た客には送るものが無い。
 * 二重の予約を 1 件にまとめて片付けた予約も送らない（客には «残したほう» だけが見えればよい）。
 * ほかの予約台帳から取り込んだ予約は、確定の連絡が済んでいるため送らない（同じ内容が 2 回届く）
 */
export const isOurGuest = (row: Pick<Contents, 'source' | 'cancel_reason'>) =>
  !['site_controller', 'walk_in', 'import'].includes(row.source) &&
  readMerged(row.cancel_reason) === null;

/** お客様が店舗ページ・アプリ・AI サービスから、自分で入れた予約。電話と店頭で受けた予約は含まない */
export const isBookedOnline = ({ source }: Pick<Contents, 'source'>) =>
  ['store_page', 'store_site', 'ai_chat'].includes(source);

/** 予約の状態を伝える知らせ。送り直しでも使う */
export function stateKindOf(
  row: Contents,
  last: LastMessage,
): StateKind | null {
  switch (row.status) {
    case 'requested':
      return 'requested';
    case 'confirmed':
      return last?.kind === 'confirmed' || last?.kind === 'changed'
        ? 'changed'
        : 'confirmed';
    case 'cancelled':
      return row.confirmed_at === null ? 'request_declined' : 'cancelled';
    default:
      return null;
  }
}

export function nextKind(
  row: Contents,
  last: LastMessage,
  nowMs: number,
): StateKind | null {
  if (!isOurGuest(row) || row.start_at.getTime() <= nowMs) return null;
  const kind = stateKindOf(row, last);
  if (!kind) return null;
  if (kind === 'cancelled' || kind === 'request_declined') {
    if (last?.kind === 'cancelled' || last?.kind === 'request_declined') {
      return null;
    }
    const isMistake = !last && nowMs - row.created_at.getTime() < MISTAKE_MS;
    return isMistake ? null : kind;
  }
  const isKnown = last?.digest === digestOf(row);
  const isSameState =
    kind === 'changed' || (kind === 'requested' && last?.kind === 'requested');
  return isKnown && isSameState ? null : kind;
}
