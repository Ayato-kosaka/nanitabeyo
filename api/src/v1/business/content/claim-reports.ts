import type { Tx } from '../../../core/business';
import type { LedgerWriter } from '../../../core/ledger';
import {
  closeReportItem,
  type InboxChange,
  takeOverReportItem,
} from './report-inbox';

/**
 * #2377 未処理の誤り報告を、現在の運営者の担当にし、前の運営者の回答を消して未回答に戻す。
 * 運営者の交代と、店舗が報告の一覧を開いたときに呼ぶ。確定した後に、返した店舗と番号を `announce` に渡す。
 *
 * 【設計】
 * - 契約の前に届いた報告（担当が空欄）と、交代と同時に届いて前の運営者の担当になった報告も、一覧を開いた時点で
 *   受け取る。当社が対応中の報告（チケットの番号がある）は対象にしない。
 * - 前の運営者から引き継いだ報告は、前の店舗の受付箱では対応済みにし、新しい店舗の受付箱に加える。前の店舗は、
 *   回答できない報告を受付箱から消せず、新しい店舗は、報告が残っていることに気づけないため。
 */
export async function claimReports(
  tx: Tx,
  ledger: LedgerWriter,
  restaurantId: string,
  storeId: string,
): Promise<InboxChange[]> {
  const claimed = await tx.$queryRaw<
    { id: string; field: string; from_store_id: string | null }[]
  >`
    WITH taken AS (
      SELECT id, store_id FROM restaurant_reports
      WHERE restaurant_id = ${restaurantId}::uuid AND store_id IS DISTINCT FROM ${storeId}::uuid
        AND status = 'pending' AND github_issue_number IS NULL
      ORDER BY id FOR UPDATE
    )
    UPDATE restaurant_reports report SET store_id = ${storeId}::uuid, store_answer = NULL, store_answer_value = NULL,
      store_answered_at = NULL, store_answered_by = NULL, updated_at = now(), lock_no = report.lock_no + 1
    FROM taken WHERE report.id = taken.id
    RETURNING report.id, report.field, taken.store_id AS from_store_id`;
  const latest = new Map<string, number>();
  for (const { from_store_id: fromStoreId, ...report } of claimed) {
    if (!fromStoreId) continue;
    const closed = await closeReportItem(tx, ledger, fromStoreId, report.id);
    if (closed !== null) latest.set(fromStoreId, closed);
    latest.set(storeId, await takeOverReportItem(tx, ledger, storeId, report));
  }
  return [...latest].map(([id, seq]) => ({ storeId: id, seq }));
}
