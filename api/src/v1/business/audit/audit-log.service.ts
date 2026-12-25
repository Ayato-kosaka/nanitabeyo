import { Injectable } from '@nestjs/common';
import {
  AUDIT_CATEGORIES,
  type AuditExport,
  type AuditLogEntry,
  type AuditLogFilter,
  auditNotes,
  auditSentence,
  type exportAuditLogsInput,
  type listAuditLogsInput,
  MAX_AUDIT_EXPORT_ROWS,
} from '@shared/contracts/audit';
import type { Page } from '@shared/contracts/common';
import { addDays, toInstant } from '@shared/domain/serviceDate';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  badRequest,
  BusinessTransaction,
  unprocessable,
} from '../../../core/business';

/** 見てよい範囲。storeId があれば、その店の履歴だけ */
type Scope = { organizationId: string; storeId: string | null; userId: string };

type Row = {
  id: bigint;
  created_at: Date;
  actor_kind: AuditLogEntry['actorKind'];
  actor_name: string | null;
  device_name: string | null;
  approved_by: string | null;
  action: string;
  result: AuditLogEntry['result'];
  target_type: string;
  target_name: string | null;
  store_id: string | null;
  store_name: string | null;
  detail: Record<string, unknown>;
};

const DEFAULT_TIME_ZONE = 'Asia/Tokyo';
const ACTOR_LABELS: Record<AuditLogEntry['actorKind'], string> = {
  member: 'ログインした人',
  staff: '共用端末',
  ai: 'AI',
  api_key: '外部のシステム',
  operator: '運営',
  system: '自動',
};
const RESULT_LABELS: Record<AuditLogEntry['result'], string> = {
  ok: '',
  denied: '断りました',
  failed: '失敗しました',
};

/** #2194 「誰が・何を・なぜ」。書くのは core の AuditService。ここは読むだけで、削除の API は作らない */
@Injectable()
export class AuditLogService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async list(
    scope: Scope,
    { cursor, limit, ...filter }: z.output<typeof listAuditLogsInput>,
  ): Promise<Page<AuditLogEntry>> {
    if (cursor !== undefined && !/^\d{1,18}$/.test(cursor)) {
      throw badRequest('VALIDATION_ERROR', 'cursor is broken');
    }
    const timeZone = await this.timeZoneOf(scope);
    const rows = await this.find(
      this.transaction.db,
      scope,
      filter,
      timeZone,
      limit + 1,
      cursor,
    );
    const items = rows.slice(0, limit);
    return {
      items: items.map(toEntry),
      nextCursor:
        rows.length > limit ? items[items.length - 1].id.toString() : null,
    };
  }

  /** 書き出し。「誰が・いつ・なぜ・何件」を残し、履歴そのものにも 1 行足す */
  async export(
    scope: Scope,
    { reason, ...filter }: z.output<typeof exportAuditLogsInput>,
  ): Promise<AuditExport> {
    const timeZone = await this.timeZoneOf(scope);
    return this.transaction.run(
      async (tx) => {
        const rows = await this.find(
          tx,
          scope,
          filter,
          timeZone,
          MAX_AUDIT_EXPORT_ROWS + 1,
        );
        if (rows.length > MAX_AUDIT_EXPORT_ROWS) {
          throw unprocessable('EXPORT_TOO_LARGE', undefined, {
            max: MAX_AUDIT_EXPORT_ROWS,
          });
        }
        const member = await tx.members.findFirst({
          where: {
            organization_id: scope.organizationId,
            user_id: scope.userId,
          },
          select: { id: true },
        });
        const storeId = scope.storeId ?? filter.storeId ?? null;
        await tx.export_logs.createMany({
          data: {
            organization_id: scope.organizationId,
            store_id: storeId,
            member_id: member?.id ?? null,
            kind: 'audit',
            period_from: new Date(`${filter.from}T00:00:00Z`),
            period_to: new Date(`${filter.to}T00:00:00Z`),
            reason,
            row_count: rows.length,
          },
        });
        await this.audit.record(tx, {
          organizationId: scope.organizationId,
          storeId,
          action: 'audit.exported',
          targetType: 'audit',
          detail: { rowCount: rows.length, from: filter.from, to: filter.to },
        });
        return {
          fileName: `操作の履歴_${filter.from}_${filter.to}.csv`,
          csv: toCsv(rows.map(toEntry), timeZone),
          rowCount: rows.length,
        };
      },
      { timeoutMs: 30_000 },
    );
  }

  /** 会社の APIでは、最初の店の暦で日を切る（国をまたぐ会社は店の APIで見る） */
  private async timeZoneOf(scope: Scope): Promise<string> {
    const store = await this.transaction.db.stores.findFirst({
      where: {
        organization_id: scope.organizationId,
        ...(scope.storeId ? { id: scope.storeId } : {}),
      },
      orderBy: { created_at: 'asc' },
      select: { timezone: true },
    });
    return store?.timezone ?? DEFAULT_TIME_ZONE;
  }

  private find(
    db: Pick<BusinessTransaction['db'], '$queryRaw'>,
    scope: Scope,
    filter: AuditLogFilter,
    timeZone: string,
    limit: number,
    before?: string,
  ): Promise<Row[]> {
    const storeId = scope.storeId ?? filter.storeId;
    const conditions = [
      Prisma.sql`a.organization_id = ${scope.organizationId}::uuid`,
      storeId && Prisma.sql`a.store_id = ${storeId}::uuid`,
      before && Prisma.sql`a.id < ${before}::bigint`,
      filter.from &&
        Prisma.sql`a.created_at >= ${toInstant(filter.from, 0, timeZone)}`,
      filter.to &&
        Prisma.sql`a.created_at < ${toInstant(addDays(filter.to, 1), 0, timeZone)}`,
      filter.category &&
        Prisma.sql`split_part(a.action, '.', 1) = ANY(${[...AUDIT_CATEGORIES[filter.category]]}::text[])`,
      filter.actorKind && Prisma.sql`a.actor_kind = ${filter.actorKind}`,
      filter.onlyDenied && Prisma.sql`a.result = 'denied'`,
    ].filter((part): part is Prisma.Sql => Boolean(part));
    // 名前は「いまの名前」を引く。客の名前は引かない（履歴の画面は、客を見られない人も開く）
    return db.$queryRaw<Row[]>`
      SELECT a.id, a.created_at, a.actor_kind, a.actor_name, a.action, a.result, a.target_type, a.detail, a.store_id,
        dev.name AS device_name, COALESCE(s.display_name, rest.name) AS store_name,
        COALESCE(approver.name, approving.display_name) AS approved_by,
        CASE a.target_type
          WHEN 'permission' THEN a.target_id
          WHEN 'member' THEN (SELECT m.display_name FROM business.members m WHERE m.id::text = a.target_id)
          WHEN 'invitation' THEN (SELECT i.display_name FROM business.invitations i WHERE i.id::text = a.target_id)
          WHEN 'staff' THEN (SELECT f.name FROM business.staff f WHERE f.id::text = a.target_id)
          WHEN 'device' THEN (SELECT x.name FROM business.devices x WHERE x.id::text = a.target_id)
          WHEN 'store_group' THEN (SELECT g.name FROM business.store_groups g WHERE g.id::text = a.target_id)
          WHEN 'menu_item' THEN (SELECT mi.name FROM restaurant_menu_items mi WHERE mi.id::text = a.target_id)
          WHEN 'menu_section' THEN (SELECT ms.name FROM restaurant_menu_sections ms WHERE ms.id::text = a.target_id)
        END AS target_name
      FROM (
        SELECT * FROM business.audit_logs a WHERE ${Prisma.join(conditions, ' AND ')}
        ORDER BY a.id DESC LIMIT ${limit}
      ) a
      LEFT JOIN business.devices dev ON dev.id = a.device_id
      LEFT JOIN business.stores s ON s.id = a.store_id
      LEFT JOIN restaurants rest ON rest.id = s.restaurant_id
      LEFT JOIN business.step_up_approvals ap ON ap.id = a.approval_id
      LEFT JOIN business.staff approver ON approver.id = ap.approver_staff_id
      LEFT JOIN business.members approving ON approving.id = ap.approver_member_id
      ORDER BY a.id DESC`;
  }
}

const toEntry = (row: Row): AuditLogEntry => ({
  id: row.id.toString(),
  at: row.created_at.toISOString(),
  actorKind: row.actor_kind,
  actorName: row.actor_name,
  deviceName: row.device_name,
  approvedBy: row.approved_by,
  action: row.action,
  result: row.result,
  targetName: row.target_name,
  storeId: row.store_id,
  storeName: row.store_name,
  detail: row.detail,
});

/** 表計算が式として動かす頭の文字（= + - @）は、文字のままにする */
const cell = (value: string) =>
  `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"`;

export function toCsv(
  entries: readonly AuditLogEntry[],
  timeZone: string,
): string {
  const time = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  const header = [
    '日時',
    'だれが',
    '入り方',
    '端末',
    '許した人',
    '店',
    '何をした',
    '対象',
    'くわしく',
    '結果',
  ];
  const lines = entries.map((entry) => [
    time.format(new Date(entry.at)),
    entry.actorName ?? ACTOR_LABELS[entry.actorKind],
    ACTOR_LABELS[entry.actorKind],
    entry.deviceName ?? '',
    entry.approvedBy ?? '',
    entry.storeName ?? '',
    auditSentence(entry.action),
    entry.targetName ?? '',
    auditNotes(entry).join(' / '),
    RESULT_LABELS[entry.result],
  ]);
  return `\uFEFF${[header, ...lines].map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`;
}
