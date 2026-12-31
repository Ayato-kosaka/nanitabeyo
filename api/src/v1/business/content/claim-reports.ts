import type { Tx } from '../../../core/business';

/**
 * #2377 未処理の誤り報告を、現在の運営者の担当にし、前の運営者の回答を消して未回答に戻す。
 * 運営者の交代と、店舗が報告の一覧を開いたときに呼ぶ。
 *
 * 【設計】契約の前に届いた報告（担当が空欄）と、交代と同時に届いて前の運営者の担当になった報告も、一覧を開いた時点で
 * 受け取る。当社が対応中の報告（チケットの番号がある）は対象にしない
 */
export async function claimReports(
  tx: Tx,
  restaurantId: string,
  storeId: string,
): Promise<void> {
  await tx.restaurant_reports.updateMany({
    where: {
      restaurant_id: restaurantId,
      OR: [{ store_id: null }, { store_id: { not: storeId } }],
      status: 'pending',
      github_issue_number: null,
    },
    data: {
      store_id: storeId,
      store_answer: null,
      store_answered_at: null,
      store_answered_by: null,
      // 前の運営者が入力した店名（reported-changes.service.ts の correctNameOf）
      resolution_note: null,
      updated_at: new Date(),
      lock_no: { increment: 1 },
    },
  });
}
