import type { RestaurantReportField } from '@shared/v1/constants/restaurantReports';
import type { Tx } from '../../../core/business';
import { uuidFrom } from '../../../core/business/content-hash';
import type { LedgerWriter } from '../../../core/ledger';

/** 受付箱を変えた店舗と、その番号。確定した後に、`LedgerWriter.announce` に渡す */
export type InboxChange = { storeId: string; seq: number };

/**
 * 店舗情報の誤り報告の、受付箱の項目の ID。
 *
 * 【設計】項目の ID は、すべての店舗で一意である。報告を最初に受けた店舗の項目は、報告と同じ ID とする。
 * 運営者の交代で引き継いだ店舗の項目は、店舗と報告から決まる ID とする。前の店舗の項目が、対応済みの記録として残るため
 */
const itemIdsOf = (storeId: string, reportId: string) => [
  reportId,
  uuidFrom('store_report', storeId, reportId),
];

/** 新しく届いた報告を、受付箱に加える。確定した後に、返した番号を `announce` に渡す */
export const addReportItem = (
  tx: Tx,
  ledger: LedgerWriter,
  storeId: string,
  report: { id: string; field: string },
  id = report.id,
): Promise<number> =>
  ledger.addInboxItem(tx, storeId, {
    id,
    kind: 'correction',
    payload: {
      code: 'store_report',
      field: report.field as RestaurantReportField,
    },
  });

/** 報告を、受付箱で対応済みにする。項目が無ければ null を返す */
export async function closeReportItem(
  tx: Tx,
  ledger: LedgerWriter,
  storeId: string,
  reportId: string,
): Promise<number | null> {
  for (const id of itemIdsOf(storeId, reportId)) {
    const seq = await ledger.changeInboxItem(tx, storeId, id, () => ({
      status: 'done',
      handledMs: Date.now(),
    }));
    if (seq !== null) return seq;
  }
  return null;
}

/** 運営者の交代で引き継いだ報告を、新しい店舗の受付箱に加える。以前に担当していた場合は、その項目を未対応に戻す */
export async function takeOverReportItem(
  tx: Tx,
  ledger: LedgerWriter,
  storeId: string,
  report: { id: string; field: string },
): Promise<number> {
  const ids = itemIdsOf(storeId, report.id);
  for (const id of ids) {
    const seq = await ledger.changeInboxItem(tx, storeId, id, () => ({
      status: 'open',
      handledBy: null,
      handledName: null,
      handledMs: null,
    }));
    if (seq !== null) return seq;
  }
  return addReportItem(tx, ledger, storeId, report, ids[1]);
}
