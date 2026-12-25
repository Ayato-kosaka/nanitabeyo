import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessContextService,
  BusinessTransaction,
  type Tx,
} from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { GuestEraserService } from './guest-eraser.service';

const { sql } = Prisma;
const BATCH = 100;
/** 1 回の見回りに使う時間。残りは次の 1 時間後に続ける */
const BUDGET_MS = 3 * 60_000;

/**
 * 保存期間を数え始める時刻。最後の来店・前の台帳の最終来店・予約の日・登録した日のうち、いちばん新しいもの。
 *
 * 【設計】登録した日を入れるのは、前の台帳から移した直後に «最後の来店が古い客» がまとめて消えないようにするため。
 * 先の予約がある客は、その日が起点になるので消えない。
 */
const baseOf = (guest: Prisma.Sql) => sql`
  GREATEST(${guest}.created_at, ${guest}.last_visit_at, ${guest}.imported_last_visit_on::timestamptz,
    (SELECT max(GREATEST(m.created_at, m.imported_last_visit_on::timestamptz)) FROM booking.guests m
      WHERE m.merged_into_id = ${guest}.id),
    (SELECT max(r.start_at) FROM booking.reservations r
      WHERE r.status <> 'deleted' AND r.guest_id IN (SELECT x.id FROM booking.guests x
        WHERE x.id = ${guest}.id OR x.merged_into_id = ${guest}.id)))`;

/** #2194 会社が決めた保存期間を過ぎたお客様の情報を消す */
@Injectable()
export class GuestRetentionService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
    private readonly eraser: GuestEraserService,
    private readonly audit: AuditService,
    private readonly logger: AppLoggerService,
  ) {}

  /** この客が自動で消える時刻。期限を設けていない会社は null */
  async untilOf(tx: Tx, guestId: string): Promise<number | null> {
    const [row] = await tx.$queryRaw<{ until_ms: number | null }[]>`
      SELECT (extract(epoch FROM ${baseOf(sql`g`)} + make_interval(months => o.guest_retention_months)) * 1000)::float8 AS until_ms
      FROM booking.guests g JOIN business.organizations o ON o.id = g.organization_id
      WHERE g.id = ${guestId}::uuid AND g.anonymized_at IS NULL`;
    return row?.until_ms ?? null;
  }

  /** 1 時間ごとの定期から呼ぶ */
  async sweep(now = new Date()): Promise<{ guests: number; bookings: number }> {
    const until = Date.now() + BUDGET_MS;
    const organizations = await this.transaction.db.$queryRaw<
      { id: string; cutoff: Date }[]
    >`
      SELECT o.id, ${now}::timestamptz - make_interval(months => o.guest_retention_months) AS cutoff
      FROM business.organizations o
      WHERE o.status = 'active' AND o.guest_retention_months IS NOT NULL ORDER BY o.id`;
    const total = { guests: 0, bookings: 0 };
    for (const { id, cutoff } of organizations) {
      if (Date.now() > until) break;
      try {
        await this.context.runAs(
          { kind: 'system', job: 'guest_retention' },
          async () => {
            const done = await this.sweepOne(id, cutoff, until);
            total.guests += done.guests;
            total.bookings += done.bookings;
          },
        );
      } catch (error) {
        // 1 社の失敗で、ほかの会社の期限を止めない
        this.logger.error('GuestRetentionFailed', 'sweep', {
          organizationId: id,
          name: (error as Error).name,
        });
      }
    }
    return total;
  }

  private async sweepOne(organizationId: string, cutoff: Date, until: number) {
    const done = { guests: 0, bookings: 0 };
    while (Date.now() < until) {
      const due = await this.transaction.db.$queryRaw<{ id: string }[]>`
        SELECT g.id FROM booking.guests g
        WHERE g.organization_id = ${organizationId}::uuid AND g.merged_into_id IS NULL AND g.anonymized_at IS NULL
          AND g.created_at < ${cutoff} AND (g.last_visit_at IS NULL OR g.last_visit_at < ${cutoff})
          AND ${baseOf(sql`g`)} < ${cutoff}
        ORDER BY g.id LIMIT ${BATCH}`;
      let count = 0;
      for (const { id } of due) {
        if (await this.eraser.eraseExpired(organizationId, id)) count += 1;
      }
      done.guests += count;
      // 消せないもの（キャンセル待ちに入っている客）だけが残ったら終わる
      if (due.length < BATCH || count === 0) break;
    }
    done.bookings = await this.eraser.eraseUnlinked(organizationId, cutoff);
    if (done.guests + done.bookings > 0) {
      await this.transaction.run((tx) =>
        this.audit.record(tx, {
          organizationId,
          action: 'guest.retention_erased',
          targetType: 'organization',
          targetId: organizationId,
          detail: done,
        }),
      );
    }
    return done;
  }
}
