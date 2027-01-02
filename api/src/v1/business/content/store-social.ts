import type { Tx } from '../../../core/business';
import {
  type DraftSocial,
  mergeDraftLinks,
  readDraftLinks,
  removeDraftLinks,
} from '../stores/draft-links';
import type { LockedStore } from '../stores/store-lock';

/**
 * #2377 店舗の SNS のアカウント。
 *
 * 【設計】
 * - 現在の運営者の SNS は、店舗マスターで共有する行（restaurant_links の source = 'owner'）に置く。運営者ではない店舗の
 *   SNS は、その店舗の下書き（`stores.draft_links` の social）に置き、認証・再開のときに共有の行へ登録する。
 * - 店舗が外した SNS は、行を消さずに非表示にする。消すと、公開データの同じ値が次の取り込みで戻る。
 * - どの関数も、店舗の鍵（lockActiveStore）を取った後に、同じトランザクションの中で呼ぶ。
 */

/** SNS ではない種類。営業情報として stores/store-publisher.ts が書く */
const CONTACT_KINDS = ['phone', 'website'];

export const isSameSocial = (a: DraftSocial, b: DraftSocial): boolean =>
  a.kind === b.kind && a.url === b.url;

/** 店舗の SNS。店舗が外したもの（hidden）を含む。運営者の場合は、公開データの SNS も含む */
export async function readSocial(
  tx: Tx,
  store: LockedStore,
): Promise<DraftSocial[]> {
  if (!store.isOperator || !store.restaurantId)
    return (await readDraftLinks(tx, store.storeId)).social ?? [];
  const rows = await tx.restaurant_links.findMany({
    where: {
      restaurant_id: store.restaurantId,
      kind: { notIn: CONTACT_KINDS },
    },
    orderBy: [{ created_at: 'asc' }, { kind: 'asc' }, { value: 'asc' }],
    select: { kind: true, value: true, hidden_at: true },
  });
  return rows.map(toDraft);
}

/** SNS を登録する。hidden を付けた場合は、店舗が外したものとして記録する */
export async function writeSocial(
  tx: Tx,
  store: LockedStore,
  account: DraftSocial,
): Promise<void> {
  if (store.isOperator && store.restaurantId)
    return writeLink(tx, store.restaurantId, account);
  const drafts = (await readDraftLinks(tx, store.storeId)).social ?? [];
  await mergeDraftLinks(tx, store.storeId, {
    social: replaced(drafts, [account]),
  });
}

/** 運営者ではなくなる店舗の SNS を、下書きに移す。共有の行は、呼び出し側（withdrawAll）が外す */
export async function draftSocial(
  tx: Tx,
  restaurantId: string,
  storeId: string,
): Promise<void> {
  const rows = await tx.restaurant_links.findMany({
    where: {
      restaurant_id: restaurantId,
      source: 'owner',
      kind: { notIn: CONTACT_KINDS },
    },
    orderBy: [{ created_at: 'asc' }, { kind: 'asc' }, { value: 'asc' }],
    select: { kind: true, value: true, hidden_at: true },
  });
  if (rows.length === 0) return;
  const drafts = (await readDraftLinks(tx, storeId)).social ?? [];
  await mergeDraftLinks(tx, storeId, {
    social: replaced(drafts, rows.map(toDraft)),
  });
}

/** 下書きの SNS を、共有の行に登録する。店舗が外したものは、非表示のまま登録する */
export async function publishDraftSocial(
  tx: Tx,
  restaurantId: string,
  storeId: string,
): Promise<void> {
  const { social } = await readDraftLinks(tx, storeId);
  if (!social) return;
  for (const account of social) await writeLink(tx, restaurantId, account);
  await removeDraftLinks(tx, storeId, ['social']);
}

async function writeLink(
  tx: Tx,
  restaurantId: string,
  { kind, url, hidden }: DraftSocial,
): Promise<void> {
  const now = new Date();
  const row = { source: 'owner', hidden_at: hidden ? now : null };
  await tx.restaurant_links.upsert({
    where: {
      restaurant_id_kind_value: {
        restaurant_id: restaurantId,
        kind,
        value: url,
      },
    },
    create: { restaurant_id: restaurantId, kind, value: url, ...row },
    update: { ...row, ...(hidden ? {} : { fetched_at: now }) },
    select: { restaurant_id: true },
  });
}

const replaced = (
  drafts: readonly DraftSocial[],
  accounts: readonly DraftSocial[],
): DraftSocial[] => [
  ...drafts.filter(
    (draft) => !accounts.some((account) => isSameSocial(account, draft)),
  ),
  ...accounts,
];

const toDraft = (row: {
  kind: string;
  value: string;
  hidden_at: Date | null;
}): DraftSocial => ({
  kind: row.kind,
  url: row.value,
  ...(row.hidden_at ? { hidden: true } : {}),
});
