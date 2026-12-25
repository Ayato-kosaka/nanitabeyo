import {
  type AuditService,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import type { StoreLinkResult } from '../../dish-media/menu-item-links';

type Changed = Exclude<StoreLinkResult, { problem: unknown }>;

export const categoryMismatch = (itemIds: readonly string[]) =>
  unprocessable('CATEGORY_MISMATCH', undefined, { itemIds });

/** 関連付けできなかった理由を、店舗向けのエラーへ変える */
export function assertLinked(result: StoreLinkResult): Changed {
  if (!('problem' in result)) return result;
  const { problem, itemIds } = result;
  if (problem === 'category_mismatch') throw categoryMismatch(itemIds);
  if (problem === 'by_author')
    throw conflict('LINKED_BY_AUTHOR', undefined, { itemIds });
  throw notFound('NOT_FOUND');
}

/** 店舗による関連付けの操作者は restaurant_menu_item_media.linked_by、取り消しの操作者は操作の履歴に残る */
export async function recordLinks(
  audit: AuditService,
  tx: Tx,
  store: StoreContext,
  dishMediaId: string,
  { linked, unlinked }: Changed,
): Promise<void> {
  const record = (action: string, targetId: string) =>
    audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'menu_item',
      targetId,
      detail: { dishMediaId },
    });
  for (const id of linked) await record('menu_item.post_linked', id);
  for (const id of unlinked) await record('menu_item.post_unlinked', id);
}
