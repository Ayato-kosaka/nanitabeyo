import { Injectable } from '@nestjs/common';
import type { AnalyticsPeriodInput } from '@shared/contracts/analytics';
import {
  type ExportFile,
  type ExportHistory,
  type exportHistoryInput,
  type ExportRecord,
  MAX_EXPORT_ROWS,
} from '@shared/contracts/exports';
import {
  type CsvSheet,
  type CsvValue,
  guestSheet,
  menuSheet,
  reservationSheet,
  toCsv,
} from '@shared/domain/import/export';
import type { z } from 'zod';
import { formatPhoneForDisplay } from '../../../../../shared/utils/phoneDisplay';
import {
  AuditService,
  badRequest,
  BusinessTransaction,
  type StoreContext,
  unprocessable,
} from '../../../core/business';
import { MetricsRollup } from '../analytics/metrics-rollup.service';
import { readDailyFigures } from './daily-figures';
import {
  MENU_COLUMNS,
  RESERVATION_COLUMNS,
  toGuestRow,
  toMenuRow,
  toReservationRow,
} from './export-tables';

type Table = {
  kind: ExportRecord['kind'];
  period?: AnalyticsPeriodInput;
  /** 履歴に残す操作の名前。`guest.exported` はオーナーへ通知される（shared/domain/alerts.ts） */
  action: 'guest.exported' | 'report.exported';
  sheet: CsvSheet | { headers: readonly string[]; rows: CsvValue[][] };
  rowCount: number;
};
type Limit = keyof typeof MAX_EXPORT_ROWS;

/** #2194 店舗のデータの書き出しと、その履歴 */
@Injectable()
export class ExportsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
    private readonly metrics: MetricsRollup,
  ) {}

  async history(
    store: StoreContext,
    { cursor, limit }: z.output<typeof exportHistoryInput>,
  ): Promise<ExportHistory> {
    if (cursor !== undefined && !/^\d{1,18}$/.test(cursor)) {
      throw badRequest('VALIDATION_ERROR', 'cursor is broken');
    }
    const rows = await this.transaction.db.export_logs.findMany({
      where: {
        store_id: store.storeId,
        ...(cursor && { id: { lt: BigInt(cursor) } }),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: { members: { select: { display_name: true } } },
    });
    const items = rows.slice(0, limit);
    const dateOf = (date: Date | null) =>
      date?.toISOString().slice(0, 10) ?? null;
    return {
      items: items.map((row) => ({
        id: row.id.toString(),
        kind: row.kind as ExportRecord['kind'],
        from: dateOf(row.period_from),
        to: dateOf(row.period_to),
        reason: row.reason,
        rowCount: row.row_count,
        memberName: row.members?.display_name ?? null,
        createdMs: row.created_at.getTime(),
      })),
      nextCursor:
        rows.length > limit ? items[items.length - 1].id.toString() : null,
    };
  }

  /** `withGuests` は、`guest:export` を確かめた API からだけ true にする */
  async reservations(
    store: StoreContext,
    userId: string,
    { from, to }: AnalyticsPeriodInput,
    reason: string,
    withGuests: boolean,
  ): Promise<ExportFile> {
    const rows = limited(
      'reservations',
      await this.transaction.db.reservations.findMany({
        where: {
          store_id: store.storeId,
          status: { notIn: ['hold', 'deleted'] },
          service_date: { gte: new Date(from), lte: new Date(to) },
        },
        orderBy: [{ start_at: 'asc' }, { id: 'asc' }],
        take: MAX_EXPORT_ROWS.reservations + 1,
        include: RESERVATION_COLUMNS,
      }),
    );
    // 会計額は、売上を見る権限がある人にだけ出す。分析の画面で伏せたものが、ファイルから読めてしまう
    const canSeeSales = store.permissions.has('analytics:read_sales');
    return this.finish(store, userId, reason, {
      kind: 'reservations',
      period: { from, to },
      action: withGuests ? 'guest.exported' : 'report.exported',
      sheet: reservationSheet(
        rows.map((row) => {
          const line = toReservationRow(row, store.timezone);
          return canSeeSales ? line : { ...line, billAmount: null };
        }),
        { canReadGuest: withGuests, formatPhone: formatPhoneForDisplay },
      ),
      rowCount: rows.length,
    });
  }

  async guests(
    store: StoreContext,
    userId: string,
    reason: string,
  ): Promise<ExportFile> {
    const rows = limited(
      'guests',
      await this.transaction.db.guests.findMany({
        where: {
          organization_id: store.organizationId,
          merged_into_id: null,
          anonymized_at: null,
        },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        take: MAX_EXPORT_ROWS.guests + 1,
        include: {
          other_guests: true,
          guest_consents: {
            where: { kind: 'marketing', is_granted: true },
            orderBy: { created_at: 'desc' },
            take: 1,
            select: { created_at: true },
          },
        },
      }),
    );
    return this.finish(store, userId, reason, {
      kind: 'guests',
      action: 'guest.exported',
      sheet: guestSheet(
        rows.map(({ other_guests: merged, guest_consents, ...root }) =>
          toGuestRow(
            { root, merged },
            guest_consents[0]?.created_at ?? null,
            store.timezone,
          ),
        ),
        { formatPhone: formatPhoneForDisplay },
      ),
      rowCount: rows.length,
    });
  }

  async menus(
    store: StoreContext,
    userId: string,
    reason: string,
  ): Promise<ExportFile> {
    const rows = limited(
      'menus',
      await this.transaction.db.restaurant_menu_items.findMany({
        where: {
          deleted_at: null,
          restaurant_menus: { owner_store_id: store.storeId, deleted_at: null },
        },
        orderBy: [{ menu_id: 'asc' }, { sort_order: 'asc' }, { id: 'asc' }],
        take: MAX_EXPORT_ROWS.menus + 1,
        include: MENU_COLUMNS,
      }),
    );
    return this.finish(store, userId, reason, {
      kind: 'menus',
      action: 'report.exported',
      sheet: menuSheet(rows.map(toMenuRow)),
      rowCount: rows.length,
    });
  }

  /** 営業日ごとの実績。分析の画面と同じ条件で数える */
  async analytics(
    store: StoreContext,
    userId: string,
    period: AnalyticsPeriodInput,
    reason: string,
  ): Promise<ExportFile> {
    await this.metrics.refreshQuietly(store);
    const { headers, rows } = await readDailyFigures(
      this.transaction.db,
      store,
      period,
    );
    return this.finish(store, userId, reason, {
      kind: 'analytics',
      period,
      action: 'report.exported',
      sheet: { headers, rows },
      rowCount: rows.length,
    });
  }

  private async finish(
    store: StoreContext,
    userId: string,
    reason: string,
    { kind, period, action, sheet, rowCount }: Table,
  ): Promise<ExportFile> {
    const csv = toCsv(sheet.headers, sheet.rows);
    await this.transaction.run(async (tx) => {
      const member = await tx.members.findFirst({
        where: { organization_id: store.organizationId, user_id: userId },
        select: { id: true },
      });
      // 追記だけの表。create は書いた行を読み戻すので使わない
      await tx.export_logs.createMany({
        data: {
          organization_id: store.organizationId,
          store_id: store.storeId,
          member_id: member?.id ?? null,
          kind,
          period_from: period && new Date(period.from),
          period_to: period && new Date(period.to),
          reason,
          row_count: rowCount,
        },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action,
        targetType: 'export',
        detail: { kind, rowCount, ...period },
      });
    });
    return { csv, rowCount };
  }
}

function limited<T>(kind: Limit, rows: T[]): T[] {
  const maxRows = MAX_EXPORT_ROWS[kind];
  if (rows.length > maxRows) {
    throw unprocessable('EXPORT_TOO_LARGE', undefined, { maxRows });
  }
  return rows;
}
