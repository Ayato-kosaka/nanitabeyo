import { Injectable } from '@nestjs/common';
import type { RestaurantReportField } from '@shared/v1/constants/restaurantReports';
import { AuditService, type Tx } from '../../../core/business';
import { LedgerWriter } from '../../../core/ledger';
import { closeReportItem } from './report-inbox';

/** 運営の承認が必要な変更（store_change_requests.kind）。ここに無い項目は、店舗の回答だけで完了する */
const CHANGE_OF_FIELD: Partial<
  Record<RestaurantReportField, 'name' | 'closure'>
> = { name: 'name', closed: 'closure' };
export const changeKindOf = (field: string) =>
  CHANGE_OF_FIELD[field as RestaurantReportField];

/**
 * 報告の正しい店名。お客様が書いていない報告では、認めた店舗が入力した店名（store_answer_value）。
 * proposed_value は、お客様が入力した値だけを持つ。店舗の店名を入れると、運営者が替わった後に、お客様の入力と区別できない
 */
type NamedReport = {
  proposed_value: string | null;
  store_answer_value: string | null;
};
export const correctNameOf = (report: NamedReport) =>
  report.proposed_value ?? report.store_answer_value;
export const nameEnteredByStore = (
  { proposed_value }: Pick<NamedReport, 'proposed_value'>,
  name: string | null,
) => (proposed_value === null ? { store_answer_value: name } : {});

type Asker = { storeId: string; organizationId: string; personId: string };

/**
 * #2377 店舗が認めた店名・閉店の誤り報告と、変更の申請の対応（番号 22）。
 *
 * 【設計】
 * - 報告は、同じ項目の申請を運営が承認または却下した時点で完了する。別の項目の申請では完了しない。
 * - 店名は、申請の店名と、報告の店名（correctNameOf）が同じ場合だけ完了とする。違う店名の報告が残っていれば、次の申請を作る。
 * - 未処理の申請は、店舗と項目ごとに 1 件。すでにある場合は作らず、その申請の処理の後に、残った報告から作る。
 */
@Injectable()
export class ReportedChangesService {
  constructor(
    private readonly audit: AuditService,
    private readonly ledger: LedgerWriter,
  ) {}

  /** 店舗の鍵を取った後に呼ぶ。name は、店名の申請だけに使う */
  async request(
    tx: Tx,
    { storeId, organizationId, personId }: Asker,
    restaurantId: string,
    kind: 'name' | 'closure',
    name: string | null,
  ): Promise<void> {
    const restaurant = await tx.restaurants.findUniqueOrThrow({
      where: { id: restaurantId },
      select: { name: true },
    });
    const isName = kind === 'name';
    const created = await tx.store_change_requests.createManyAndReturn({
      data: {
        store_id: storeId,
        kind,
        before: isName ? { name: restaurant.name } : {},
        // 最終営業日は、報告に無いため入れない
        after: isName ? { name } : {},
        reason: 'お客様の報告を店舗が認めた',
        requested_by: personId,
      },
      skipDuplicates: true,
      select: { id: true },
    });
    for (const { id } of created)
      await this.audit.record(tx, {
        organizationId,
        storeId,
        action: 'store.change_requested',
        targetType: 'store_change_request',
        targetId: id,
        detail: { kind },
      });
  }

  /**
   * 申請の承認または却下に合わせて、報告を完了にする。店舗の鍵を取った後に呼び、確定した後に、返した番号を `announce` に渡す。
   * 閉店を承認した場合は、同じ店舗マスターの、ほかの利用者の未回答の報告も完了にする（契約の前に届いた報告を含む）。
   * 対応した担当者（resolved_by）は、申請を処理した運営の担当者とする
   */
  async settle(
    tx: Tx,
    asker: Asker,
    restaurantId: string | null,
    change: { kind: string; after: unknown },
    { isApproved, operatorId }: { isApproved: boolean; operatorId: string },
  ): Promise<number | null> {
    const { kind } = change;
    if (!restaurantId || (kind !== 'name' && kind !== 'closure')) return null;
    const { name } = change.after as { name?: string };
    const now = new Date();
    const settled = await tx.restaurant_reports.updateManyAndReturn({
      where: {
        restaurant_id: restaurantId,
        status: 'pending',
        ...(kind === 'name'
          ? {
              field: 'name',
              OR: [
                { proposed_value: name },
                { proposed_value: null, store_answer_value: name },
              ],
            }
          : { field: 'closed' }),
        ...(kind === 'closure' && isApproved
          ? {}
          : { store_id: asker.storeId, store_answer: 'accepted' }),
      },
      data: {
        status: isApproved ? 'actioned' : 'rejected',
        resolved_at: now,
        resolved_by: operatorId,
        updated_at: now,
        lock_no: { increment: 1 },
      },
      select: { id: true, store_id: true, store_answer: true },
    });
    if (kind === 'name') {
      const next = await tx.restaurant_reports.findFirst({
        where: {
          store_id: asker.storeId,
          field: 'name',
          status: 'pending',
          store_answer: 'accepted',
          OR: [
            { proposed_value: { not: null } },
            { store_answer_value: { not: null } },
          ],
        },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        select: {
          proposed_value: true,
          store_answer_value: true,
          store_answered_by: true,
        },
      });
      if (next)
        await this.request(
          tx,
          { ...asker, personId: next.store_answered_by ?? asker.personId },
          restaurantId,
          'name',
          correctNameOf(next),
        );
    }
    let seq: number | null = null;
    for (const report of settled)
      if (report.store_id === asker.storeId && !report.store_answer)
        seq = (await this.closeInboxItem(tx, asker.storeId, report.id)) ?? seq;
    return seq;
  }

  /** 完了した報告を、店舗の受付箱でも対応済みにする */
  closeInboxItem(
    tx: Tx,
    storeId: string,
    reportId: string,
  ): Promise<number | null> {
    return closeReportItem(tx, this.ledger, storeId, reportId);
  }
}
