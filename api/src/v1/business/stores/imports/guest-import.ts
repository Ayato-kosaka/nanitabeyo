import { Injectable } from '@nestjs/common';
import type {
  AppliedRow,
  CurrentTarget,
  ExistingGuest,
  GuestRecord,
  ImportedGuest,
} from '@shared/domain/import';
import { isSameValue } from '@shared/domain/import/merge';
import type { guests, Prisma } from '../../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../../core/business';
import {
  type Applied,
  createdIdOf,
  type ImportStore,
  isoDate,
  type RunningJob,
  texts,
  toRowData,
  uuids,
  type WriteAction,
} from './import-rows';
import {
  type ImportWriter,
  planRevertOf,
  type RevertingJob,
  type SettleReverted,
} from './import-target';

type Columns = Prisma.guestsUncheckedUpdateInput;
const date = (value: string | null | undefined) =>
  value ? new Date(value) : null;

/** 取り込んだ項目 → 列。渡した項目だけを返す */
export function toGuestColumns(patch: Partial<GuestRecord>): Columns {
  const columns: { [K in keyof GuestRecord]: (value: never) => Columns } = {
    name: (value) => ({ name: value }),
    nameKana: (value) => ({ name_kana: value }),
    company: (value) => ({ company: value }),
    phoneE164: (value) => ({ phone_e164: value }),
    email: (value) => ({ email: value }),
    birthday: (value) => ({ birthday: date(value) }),
    allergies: (value) => ({ allergies: value }),
    preferences: (value) => ({ preferences: value }),
    note: (value) => ({ note: value }),
    tags: (value) => ({ tags: value }),
    isVip: (value) => ({ is_vip: value }),
    isBlocked: (value) => ({ is_blocked: value }),
    marketingOptIn: (value) => ({ marketing_opt_in: value }),
    importedVisitCount: (value) => ({ imported_visit_count: value }),
    firstVisitOn: (value) => ({ imported_first_visit_on: date(value) }),
    lastVisitOn: (value) => ({ imported_last_visit_on: date(value) }),
  };
  const set: Columns = {};
  for (const [field, toColumn] of Object.entries(columns)) {
    const value = patch[field as keyof GuestRecord];
    if (value !== undefined) Object.assign(set, toColumn(value as never));
  }
  return set;
}

export const toNewGuest = (
  id: string,
  organizationId: string,
  record: GuestRecord,
): Prisma.guestsCreateManyInput => ({
  ...(toGuestColumns(record) as Omit<
    Prisma.guestsCreateManyInput,
    'organization_id' | 'name'
  >),
  id,
  organization_id: organizationId,
  name: record.name,
});

const toRecord = (row: guests): GuestRecord => ({
  name: row.name,
  nameKana: row.name_kana,
  company: row.company,
  phoneE164: row.phone_e164,
  email: row.email,
  birthday: isoDate(row.birthday),
  allergies: row.allergies,
  preferences: row.preferences,
  note: row.note,
  tags: row.tags,
  isVip: row.is_vip,
  isBlocked: row.is_blocked,
  marketingOptIn: row.marketing_opt_in,
  importedVisitCount: row.imported_visit_count,
  firstVisitOn: isoDate(row.imported_first_visit_on),
  lastVisitOn: isoDate(row.imported_last_visit_on),
});

/** #2194 顧客の取り込み。顧客は同じ事業者の店舗で共有する */
@Injectable()
export class GuestImport implements ImportWriter {
  readonly chunkSize = 200;

  constructor(private readonly transaction: BusinessTransaction) {}

  /**
   * ファイルの行と同じ人かもしれない顧客。統合した顧客は、統合先の ID で返す
   * （統合元の電話番号でも見つかるように 1 行ずつ返し、統合先の行を最後に置く）
   */
  async readExisting(
    db: Tx,
    organizationId: string,
    keys: {
      phones: readonly string[];
      emails: readonly string[];
      names: readonly string[];
    },
    ids: readonly string[] = [],
  ): Promise<ExistingGuest[]> {
    const names = keys.names.map((name) => name.replace(/\s/g, ''));
    const roots = await db.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT COALESCE(g.merged_into_id, g.id) AS id FROM booking.guests g
      WHERE g.organization_id = ${organizationId}::uuid AND g.anonymized_at IS NULL
        AND (g.phone_e164 = ANY(${texts(keys.phones)})
          OR lower(g.email::text) = ANY(${texts(keys.emails.map((email) => email.toLowerCase()))})
          OR (g.birthday IS NOT NULL AND regexp_replace(g.name, '[[:space:]　]', '', 'g') = ANY(${texts(names)}))
          OR g.id = ANY(${uuids(ids)}))`;
    if (roots.length === 0) return [];
    const rootIds = uuids(roots.map((row) => row.id));
    const [rows, refused] = await Promise.all([
      db.$queryRaw<guests[]>`
        SELECT id, organization_id, name, name_kana, company, phone_e164, email::text AS email, birthday, allergies,
          preferences, note, tags, is_vip, is_blocked, marketing_opt_in, imported_visit_count,
          imported_first_visit_on, imported_last_visit_on, merged_into_id
        FROM booking.guests
        WHERE organization_id = ${organizationId}::uuid AND anonymized_at IS NULL
          AND (id = ANY(${rootIds}) OR merged_into_id = ANY(${rootIds}))
        ORDER BY (merged_into_id IS NULL), id`,
      db.$queryRaw<{ guest_id: string; refused_on: Date }[]>`
        SELECT guest_id, max(created_at) AS refused_on FROM booking.guest_consents
        WHERE guest_id = ANY(${rootIds}) AND kind = 'marketing' AND NOT is_granted GROUP BY guest_id`,
    ]);
    const refusedOn = new Map(
      refused.map((row) => [row.guest_id, isoDate(row.refused_on)]),
    );
    return rows.map((row) => {
      const id = row.merged_into_id ?? row.id;
      return {
        ...toRecord(row),
        id,
        marketingRefusedOn: refusedOn.get(id) ?? null,
      };
    });
  }

  async apply(job: RunningJob, actions: readonly WriteAction[]): Promise<void> {
    const rows = actions as readonly WriteAction<ImportedGuest>[];
    await this.transaction.run(
      async (tx) => {
        const created = rows.filter((action) => action.type === 'create');
        await tx.guests.createMany({
          data: created.map((action) =>
            toNewGuest(
              createdIdOf(job.id, action.rowNo),
              job.store.organizationId,
              action.record,
            ),
          ),
        });
        const applied = await this.update(tx, rows);
        await tx.guest_consents.createMany({
          data: rows.flatMap((action) =>
            toConsent(job, action, applied.get(action.rowNo)?.patch),
          ),
        });
        await tx.import_rows.createMany({
          data: rows.map((action) =>
            toRowData(job.id, action, applied.get(action.rowNo)),
          ),
        });
      },
      { timeoutMs: 30_000 },
    );
  }

  /** 確認の画面を開いた後に店舗が変更した項目は、上書きしない */
  private async update(
    tx: Tx,
    actions: readonly WriteAction<ImportedGuest>[],
  ): Promise<Map<number, Applied>> {
    const updates = actions.filter((action) => action.type === 'update');
    const applied = new Map<number, Applied>();
    if (updates.length === 0) return applied;
    const ids = [...new Set(updates.map((action) => action.targetId))];
    await tx.$queryRaw`
      SELECT id FROM booking.guests WHERE id = ANY(${uuids(ids)}) ORDER BY id FOR UPDATE`;
    const rows = await tx.guests.findMany({ where: { id: { in: ids } } });
    const current = new Map(rows.map((row) => [row.id, toRecord(row)]));
    for (const action of updates) {
      const now = current.get(action.targetId);
      const patch: Record<string, unknown> = {};
      const before: Record<string, unknown> = {};
      const kept: string[] = [];
      for (const [field, value] of Object.entries(action.patch)) {
        const key = field as keyof GuestRecord;
        // 顧客の列に無い項目（同意の日付など）
        if (now && !(key in now)) continue;
        if (!now || !isSameValue(now[key], action.before[key])) {
          kept.push(field);
          continue;
        }
        patch[field] = value;
        before[field] = action.before[key];
      }
      applied.set(action.rowNo, { patch, before, kept });
      if (!now || Object.keys(patch).length === 0) continue;
      await tx.guests.update({
        where: { id: action.targetId },
        data: {
          ...toGuestColumns(patch),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      current.set(action.targetId, { ...now, ...patch });
    }
    return applied;
  }

  async readCurrent(
    db: Tx,
    _store: ImportStore,
    created: readonly string[],
    updated: readonly string[],
  ): Promise<CurrentTarget<object>[]> {
    const ids = [...new Set([...created, ...updated])];
    const [rows, used] = await Promise.all([
      db.$queryRaw<guests[]>`
        SELECT * , email::text AS email FROM booking.guests WHERE id = ANY(${uuids(ids)}) AND anonymized_at IS NULL`,
      this.findUsed(db, created),
    ]);
    return rows.map((row) => ({
      id: row.id,
      record: toRecord(row),
      isInUse: used.has(row.id),
    }));
  }

  /** 予約・順番待ちがある、または別の顧客を統合した顧客 */
  async findUsed(db: Tx, ids: readonly string[]): Promise<Set<string>> {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT g.id FROM unnest(${uuids(ids)}) AS g(id)
      WHERE EXISTS (SELECT 1 FROM booking.reservations r WHERE r.guest_id = g.id AND r.status <> 'deleted')
        OR EXISTS (SELECT 1 FROM booking.waitlist w WHERE w.guest_id = g.id)
        OR EXISTS (SELECT 1 FROM booking.guests m WHERE m.merged_into_id = g.id OR (m.id = g.id AND m.merged_into_id IS NOT NULL))`;
    return new Set(rows.map((row) => row.id));
  }

  /** 予約と一緒に登録した顧客のうち、予約が無く、店舗が編集していないものを削除する */
  async removeUnused(
    organizationId: string,
    ids: readonly string[],
  ): Promise<void> {
    await this.transaction.run(
      async (tx) => {
        const { _min: first } = await tx.guests.aggregate({
          where: { id: { in: [...ids] } },
          _min: { created_at: true },
        });
        if (!first.created_at) return;
        const edited = await tx.audit_logs.findMany({
          where: {
            organization_id: organizationId,
            created_at: { gte: first.created_at },
            target_type: 'guest',
            target_id: { in: [...ids] },
            action: { notIn: ['guest.contact_viewed', 'guest.notes_viewed'] },
          },
          select: { target_id: true },
        });
        const isEdited = new Set(edited.map((row) => row.target_id));
        await this.removeIn(
          tx,
          ids.filter((id) => !isEdited.has(id)),
        );
      },
      { timeoutMs: 30_000 },
    );
  }

  /** 計画の後に予約が入った顧客は残す */
  private async removeIn(tx: Tx, ids: readonly string[]): Promise<void> {
    const used = await this.findUsed(tx, ids);
    const free = ids.filter((id) => !used.has(id));
    if (free.length === 0) return;
    // 削除した予約からの参照だけを外す（履歴の行は残す）
    await tx.$executeRaw`
      UPDATE booking.reservations SET guest_id = NULL WHERE guest_id = ANY(${uuids(free)}) AND status = 'deleted'`;
    await tx.guests.deleteMany({ where: { id: { in: free } } });
  }

  async revert(
    job: RevertingJob,
    rows: readonly AppliedRow<object>[],
    settle: SettleReverted,
  ): Promise<void> {
    const ids = [...new Set(rows.map((row) => row.targetId))];
    await this.transaction.run(
      async (tx) => {
        // 店舗の編集は、この行のロックを待つ
        await tx.$queryRaw`
          SELECT id FROM booking.guests WHERE id = ANY(${uuids(ids)}) ORDER BY id FOR UPDATE`;
        const plan = await planRevertOf(tx, this, job, rows);
        await this.removeIn(tx, plan.removeIds);
        for (const { id, patch } of plan.restore)
          await tx.guests.updateMany({
            where: { id },
            data: {
              ...toGuestColumns(patch),
              updated_at: new Date(),
              lock_no: { increment: 1 },
            },
          });
        await tx.guest_consents.deleteMany({
          where: {
            guest_id: { in: plan.restore.map((item) => item.id) },
            version: consentVersion(job.id),
          },
        });
        await settle(tx, ids, plan.keep);
      },
      { timeoutMs: 30_000 },
    );
  }
}

const consentVersion = (jobId: string) => `import:${jobId}`;

/** お知らせの同意・拒否。ファイルに日付のある同意だけを、その日付で残す */
function toConsent(
  job: RunningJob,
  action: WriteAction<ImportedGuest>,
  written: Partial<ImportedGuest> = {},
): Prisma.guest_consentsCreateManyInput[] {
  const { record } = action;
  // 更新では、実際に書いた項目だけを見る（店舗の変更を残した項目の同意は記録しない）
  const patch = action.type === 'create' ? record : written;
  const isGranted = patch.marketingOptIn === true && record.marketingAgreedOn;
  const isRefused = record.marketingOptOut && action.type !== 'unchanged';
  if (!isGranted && !isRefused) return [];
  return [
    {
      store_id: job.store.storeId,
      guest_id:
        action.type === 'create'
          ? createdIdOf(job.id, action.rowNo)
          : action.targetId,
      kind: 'marketing',
      version: consentVersion(job.id),
      is_granted: !isRefused,
      channel: 'import',
      created_at: isRefused ? new Date() : new Date(record.marketingAgreedOn!),
    },
  ];
}
