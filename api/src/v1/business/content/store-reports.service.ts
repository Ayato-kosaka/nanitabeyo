import { Injectable } from '@nestjs/common';
import {
  REPORT_ANSWER_DAYS,
  type ReportAnswer,
  type StoreReport,
  type StoreReportList,
} from '@shared/contracts/voices';
import type { RestaurantReportField } from '@shared/v1/constants/restaurantReports';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
} from '../../../core/business';
import { LedgerWriter } from '../../../core/ledger';
import { hasBusinessStores } from '../../restaurants/managed-store';
import { personOf } from '../media/photos.service';
import { lockActiveStore, lockOperator } from '../stores/store-lock';
import { claimReports } from './claim-reports';

const REPORT = {
  id: true,
  field: true,
  proposed_value: true,
  store_answer: true,
  store_answered_at: true,
  created_at: true,
  restaurants: { select: { name: true } },
} satisfies Prisma.restaurant_reportsSelect;
type Row = Prisma.restaurant_reportsGetPayload<{ select: typeof REPORT }>;

const MAX_REPORTS = 200;

/**
 * #2197 店舗情報の修正依頼（お客様の «この情報が違う»）を、先に店舗へ届ける。
 *
 * 【設計】
 * - 本人確認の済んだ店舗がある店の依頼は、公開の場所（GitHub）に出さない。`store_id` が入った行は
 *   scripts/restaurant-reports が起票の対象から外す。
 * - 受付箱の項目の ID は依頼の ID と同じにする。どちらの画面で対応しても、もう片方が片付く。
 * - 店舗の答えで終わりにはしない（`status` は変えない）。最後に決めるのは運営。
 */
@Injectable()
export class StoreReportsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerWriter,
    private readonly audit: AuditService,
  ) {}

  /** 届いた依頼を店舗に渡す。担当する店舗が無ければ何もしない（運営が見る） */
  async route(
    reportId: string,
    restaurantId: string,
    field: RestaurantReportField,
  ): Promise<void> {
    const routed = await this.transaction.run(async (tx) => {
      if (!(await hasBusinessStores(tx))) return null;
      const store = await tx.stores.findFirst({
        where: {
          restaurant_id: restaurantId,
          verification_status: 'verified',
          status: { not: 'closed' },
        },
        select: { id: true },
      });
      if (!store) return null;
      const seq = await this.ledger.addInboxItem(tx, store.id, {
        id: reportId,
        kind: 'correction',
        payload: { code: 'store_report', field },
      });
      await tx.restaurant_reports.update({
        where: { id: reportId },
        data: { store_id: store.id },
        select: { id: true },
      });
      return { storeId: store.id, seq };
    });
    if (routed) this.ledger.announce(routed.storeId, routed.seq);
  }

  async list(store: StoreContext): Promise<StoreReportList> {
    // 本人確認の前に届いた分、届いたときに渡せなかった分、運営者の交代と同時に届いた分を受け取る
    if (store.isVerified)
      await this.transaction.run(async (tx) => {
        const { isOperator, restaurantId } = await lockActiveStore(
          tx,
          store.storeId,
          { allowsClosed: true },
        );
        if (isOperator && restaurantId)
          await claimReports(tx, restaurantId, store.storeId);
      });
    const rows = await this.transaction.db.restaurant_reports.findMany({
      where: { store_id: store.storeId },
      orderBy: [
        { store_answered_at: { sort: 'desc', nulls: 'first' } },
        { created_at: 'asc' },
      ],
      take: MAX_REPORTS,
      select: REPORT,
    });
    return { reports: rows.map(toReport) };
  }

  async answer(
    store: StoreContext,
    actor: ActorContext,
    reportId: string,
    answer: ReportAnswer,
  ): Promise<StoreReport> {
    const { row, seq } = await this.transaction.run(async (tx) => {
      await lockOperator(tx, store.storeId, store.restaurantId);
      const seq = await this.ledger.changeInboxItem(
        tx,
        store.storeId,
        reportId,
        () => ({ status: 'done', handledMs: Date.now() }),
      );
      const { count } = await tx.restaurant_reports.updateMany({
        where: { id: reportId, store_id: store.storeId },
        data: {
          store_answer: answer,
          store_answered_by: personOf(actor),
          store_answered_at: new Date(),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
      });
      if (count === 0) throw notFound('NOT_FOUND');
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store_report.answered',
        targetType: 'store_report',
        targetId: reportId,
        detail: { answer },
      });
      const row = await tx.restaurant_reports.findUniqueOrThrow({
        where: { id: reportId },
        select: REPORT,
      });
      return { row, seq };
    });
    if (seq !== null) this.ledger.announce(store.storeId, seq);
    return toReport(row);
  }
}

const toReport = (row: Row): StoreReport => ({
  id: row.id,
  field: row.field as RestaurantReportField,
  proposedValue: row.proposed_value,
  currentValue: row.field === 'name' ? row.restaurants.name : null,
  answer: row.store_answer as ReportAnswer | null,
  answeredMs: row.store_answered_at?.getTime() ?? null,
  createdMs: row.created_at.getTime(),
  answerByMs: row.created_at.getTime() + REPORT_ANSWER_DAYS * 86_400_000,
});
