import { Injectable } from '@nestjs/common';
import {
  type answerReportInput,
  REPORT_ANSWER_DAYS,
  type ReportAnswer,
  type StoreReport,
  type StoreReportList,
} from '@shared/contracts/voices';
import type {
  RestaurantReportField,
  RestaurantReportStatus,
} from '@shared/v1/constants/restaurantReports';
import type { z } from 'zod';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  unprocessable,
} from '../../../core/business';
import { LedgerWriter } from '../../../core/ledger';
import { hasBusinessStores } from '../../restaurants/managed-store';
import { personOf } from '../media/photos.service';
import { profileUserId } from '../stores/store-actor';
import { lockActiveStore, lockOperator } from '../stores/store-lock';
import { claimReports } from './claim-reports';
import { addReportItem, type InboxChange } from './report-inbox';
import {
  changeKindOf,
  correctNameOf,
  nameEnteredByStore,
  ReportedChangesService,
} from './reported-changes.service';

const REPORT = {
  id: true,
  field: true,
  proposed_value: true,
  store_answer_value: true,
  store_answer: true,
  store_answered_at: true,
  created_at: true,
  status: true,
  restaurants: { select: { name: true } },
} satisfies Prisma.restaurant_reportsSelect;
type Row = Prisma.restaurant_reportsGetPayload<{ select: typeof REPORT }>;

const MAX_REPORTS = 200;

/**
 * #2197 / #2377 店舗情報の修正依頼（お客様の «この情報が違う»）を、先に店舗へ届ける。
 *
 * 【設計】
 * - 契約店舗がある店の依頼は、運営の対応が必要になるまで、チケットを作らない（条件は operator-reports.ts）。
 * - 依頼は受付箱にも加える（report-inbox.ts）。依頼の画面で回答すると、受付箱の項目も対応済みになる。
 * - 営業時間・メニュー・コースは、店舗の回答で完了する。店名と閉店は、店舗が認めると変更の申請を作り、運営が承認または
 *   却下した時点で完了する（reported-changes.service.ts）。別の店舗へのなりすましと、誤って検索から外れることを防ぐため。
 */
@Injectable()
export class StoreReportsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerWriter,
    private readonly audit: AuditService,
    private readonly changes: ReportedChangesService,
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
      // 引き継ぎ（claim-reports.ts）と同じく、報告の行 → 受付箱の順に変更する
      await tx.restaurant_reports.update({
        where: { id: reportId },
        data: { store_id: store.id },
        select: { id: true },
      });
      const seq = await addReportItem(tx, this.ledger, store.id, {
        id: reportId,
        field,
      });
      return { storeId: store.id, seq };
    });
    if (routed) this.ledger.announce(routed.storeId, routed.seq);
  }

  async list(store: StoreContext): Promise<StoreReportList> {
    // 本人確認の前に届いた分、届いたときに渡せなかった分、運営者の交代と同時に届いた分を受け取る
    if (store.isVerified)
      this.announce(
        await this.transaction.run(async (tx) => {
          const { isOperator, restaurantId } = await lockActiveStore(
            tx,
            store.storeId,
            { allowsClosed: true },
          );
          return isOperator && restaurantId
            ? claimReports(tx, this.ledger, restaurantId, store.storeId, 'all')
            : [];
        }),
      );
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
    { answer, name }: z.output<typeof answerReportInput>,
  ): Promise<StoreReport> {
    const { row, changes } = await this.transaction.run(async (tx) => {
      const { restaurantId } = await lockOperator(
        tx,
        store.storeId,
        store.restaurantId,
      );
      const changes = await claimReports(
        tx,
        this.ledger,
        restaurantId,
        store.storeId,
        [reportId],
      );
      const where = { id: reportId, store_id: store.storeId };
      const report = await tx.restaurant_reports.findFirst({
        where,
        select: REPORT,
      });
      if (!report) throw notFound('NOT_FOUND');
      const isFixed = answer === 'accepted';
      const kind = isFixed ? changeKindOf(report.field) : undefined;
      const newName = report.proposed_value ?? name ?? null;
      // 同じ回答の送信し直し。違う店名を入力した場合は、下の更新が 0 件になり、断る
      if (
        report.store_answer === answer &&
        (kind !== 'name' || !newName || newName === correctNameOf(report))
      )
        return { row: report, changes };
      if (kind === 'name' && !newName)
        throw unprocessable('REPORT_NAME_REQUIRED');
      const now = new Date();
      const { count } = await tx.restaurant_reports.updateMany({
        where: { ...where, status: 'pending', store_answer: null },
        data: {
          store_answer: answer,
          store_answered_by: personOf(actor),
          store_answered_at: now,
          updated_at: now,
          lock_no: { increment: 1 },
          ...(kind === 'name' && nameEnteredByStore(report, newName)),
          ...(!kind && {
            status: isFixed ? 'actioned' : 'rejected',
            resolved_at: now,
          }),
        },
      });
      // ほかの人が違う回答をしたか、運営が先に完了にした
      if (count === 0) throw conflict('EDITED_BY_OTHERS');
      if (kind)
        await this.changes.request(
          tx,
          {
            storeId: store.storeId,
            organizationId: store.organizationId,
            personId: profileUserId(actor),
          },
          restaurantId,
          kind,
          newName,
        );
      const seq = await this.changes.closeInboxItem(
        tx,
        store.storeId,
        reportId,
      );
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
      if (seq !== null) changes.push({ storeId: store.storeId, seq });
      return { row, changes };
    });
    this.announce(changes);
    return toReport(row);
  }

  private announce(changes: readonly InboxChange[]): void {
    for (const { storeId, seq } of changes) this.ledger.announce(storeId, seq);
  }
}

const toReport = (row: Row): StoreReport => ({
  id: row.id,
  field: row.field as RestaurantReportField,
  proposedValue: row.proposed_value,
  answeredName: row.store_answer_value,
  currentValue: row.field === 'name' ? row.restaurants.name : null,
  answer: row.store_answer as ReportAnswer | null,
  answeredMs: row.store_answered_at?.getTime() ?? null,
  createdMs: row.created_at.getTime(),
  answerByMs: row.created_at.getTime() + REPORT_ANSWER_DAYS * 86_400_000,
  status: row.status as RestaurantReportStatus,
});
