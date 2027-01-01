import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  ImportAsk,
  ImportContext,
  ImportDecisions,
  ImportSample,
  ImportTarget,
} from '@shared/contracts/imports';
import {
  type ColumnMap,
  convertGuests,
  convertMenus,
  convertReservations,
  type ExistingGuest,
  type GuestRecord,
  type ImportedGuest,
  type ImportedMenuItem,
  type ImportedReservation,
  type ImportPlan,
  type ImportRow,
  type ImportTable,
  lookupKeys,
  type MenuCheck,
  missingFields,
  type PlanAction,
  planGuestImport,
  planMenuImport,
  planReservationImport,
  readTable,
  type RowEdits,
  toColumnMap,
} from '@shared/domain/import';
import { toServiceTime } from '@shared/domain/serviceDate';
import { BusinessTransaction, unprocessable } from '../../../../core/business';
import { GuestImport } from './guest-import';
import { notAccepted } from './import-files';
import { type ImportStore, readPrevious, type StoredPlan } from './import-rows';
import { MenuImport } from './menu-import';
import { readReservations } from './reservation-records';

const MAX_ASKS = 200;
const SAMPLES = { create: 8, update: 8, skip: 4 } as const;

export type PlannedImport = {
  map: ColumnMap;
  plan: ImportPlan<object>;
  stored: StoredPlan;
  planKey: string;
  needsTaxAnswer: boolean;
  asks: readonly ImportAsk[];
  menuChecks: readonly MenuCheck[];
  samples: readonly ImportSample[];
};

/** #2194 ファイル・列の割り当て・店舗の答えから、登録する内容を決める。DB は読むだけで、変更しない */
@Injectable()
export class ImportPlanner {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly guests: GuestImport,
    private readonly menus: MenuImport,
  ) {}

  async context(
    store: ImportStore,
  ): Promise<
    Omit<ImportContext, 'lastColumnMaps' | 'canImportMenus' | 'isPractice'>
  > {
    const { db } = this.transaction;
    const [settings, courses, tables, areaCode] = await Promise.all([
      db.store_settings.findUniqueOrThrow({
        where: { store_id: store.storeId },
        select: { day_end_hour: true },
      }),
      db.courses.findMany({
        where: { store_id: store.storeId, is_active: true },
        orderBy: { sort_order: 'asc' },
        select: { id: true, name: true },
      }),
      db.tables.findMany({
        where: { store_id: store.storeId, is_active: true },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
      this.readAreaCode(store),
    ]);
    const dayEndHour = settings.day_end_hour;
    return {
      today: toServiceTime(new Date(), store.timezone, dayEndHour).serviceDate,
      timeZone: store.timezone,
      dayEndHour,
      areaCode,
      courses,
      tables,
      defaultStartMinute: 18 * 60,
    };
  }

  /** 店舗の電話番号の市外局番。長さが決まっている 2 桁（東京・大阪）だけを使う */
  private async readAreaCode(store: ImportStore): Promise<string | null> {
    if (!store.restaurantId) return null;
    const link = await this.transaction.db.restaurant_links.findFirst({
      where: { restaurant_id: store.restaurantId, kind: 'phone' },
      select: { value: true },
    });
    const digits = (link?.value ?? '')
      .replace(/^\+81/, '0')
      .replace(/[^0-9]/g, '');
    return /^0[36][0-9]{8}$/.test(digits) ? digits.slice(0, 2) : null;
  }

  async plan(
    store: ImportStore,
    kind: ImportTarget,
    file: Buffer,
    { columnMap, ...decisions }: ImportDecisions,
    nowMs: number,
  ): Promise<PlannedImport> {
    const read = readTable(new Uint8Array(file), { kind, ...decisions.read });
    if (!read.ok) throw notAccepted(read.reason, read.actual);
    const { table } = read;
    const map = toColumnMap(table, kind, columnMap.columns);
    const missing = missingFields(kind, map.columns);
    if (missing.length > 0)
      throw unprocessable('IMPORT_NOT_READY', undefined, {
        reason: 'missing_columns',
        fields: missing.flat(),
      });
    if (kind === 'guests')
      return this.planGuests(store, table, map, decisions, nowMs);
    if (kind === 'menus')
      return this.planMenus(store, table, map, decisions, nowMs);
    return this.planReservations(store, kind, table, map, decisions, nowMs);
  }

  private async planGuests(
    store: ImportStore,
    table: ImportTable,
    map: ColumnMap,
    decisions: Omit<ImportDecisions, 'columnMap'>,
    _nowMs: number,
  ): Promise<PlannedImport> {
    const { db } = this.transaction;
    const { today, timeZone, areaCode } = await this.context(store);
    const rows = convertGuests(table, map, {
      today,
      timeZone,
      areaCode,
      edits: decisions.edits as RowEdits,
    });
    const previous = await readPrevious<ImportedGuest>(db, store.storeId, map);
    const existing = await this.guests.readExisting(
      db,
      store.organizationId,
      lookupKeys(rows),
      previous.map((row) => row.targetId),
    );
    const plan = planGuestImport({
      counts: table.counts,
      rows,
      existing,
      previous,
      choices: decisions.choices,
      answerForRest: decisions.answerForRest,
    });
    return {
      ...this.settle(map, plan, {}, [], (record) => record.name),
      asks: toAsks(plan.actions, rows, existing),
    };
  }

  private async planReservations(
    store: ImportStore,
    kind: 'future_reservations' | 'past_reservations',
    table: ImportTable,
    map: ColumnMap,
    decisions: Omit<ImportDecisions, 'columnMap'>,
    nowMs: number,
  ): Promise<PlannedImport> {
    const { db } = this.transaction;
    const context = await this.context(store);
    const rows = convertReservations(table, map, {
      kind,
      nowMs,
      timeZone: context.timeZone,
      dayEndHour: context.dayEndHour,
      defaultStartMinute: decisions.defaultStartMinute,
      areaCode: context.areaCode,
      courses: context.courses,
      tables: context.tables,
      edits: decisions.edits as RowEdits,
    });
    const records = rows.flatMap((row) => row.record ?? []);
    const previous = await readPrevious<ImportedReservation>(
      db,
      store.storeId,
      map,
    );
    const [existing, guests] = await Promise.all([
      readReservations(db, store, {
        rows: records,
        previousIds: previous.map((row) => row.targetId),
      }),
      this.guests.readExisting(db, store.organizationId, {
        phones: distinct(records.map((record) => record.guestPhoneE164)),
        emails: distinct(records.map((record) => record.guestEmail)),
        names: [],
      }),
    ]);
    const plan = planReservationImport({
      kind,
      nowMs,
      counts: table.counts,
      rows,
      existing,
      guests,
      previous,
    });
    return {
      ...this.settle(
        map,
        plan,
        plan.guestLinks,
        plan.newGuests,
        (record) => record.guestName ?? '',
        plan.guestsBefore,
      ),
      asks: [],
    };
  }

  private async planMenus(
    store: ImportStore,
    table: ImportTable,
    map: ColumnMap,
    decisions: Omit<ImportDecisions, 'columnMap'>,
    _nowMs: number,
  ): Promise<PlannedImport> {
    const { db } = this.transaction;
    const rows = convertMenus(table, map, {
      priceIncludesTax: decisions.priceIncludesTax,
      edits: decisions.edits as RowEdits,
    });
    const plan = planMenuImport({
      counts: table.counts,
      map,
      rows,
      existing: await this.menus.readExisting(db, store.storeId),
      previous: await readPrevious<ImportedMenuItem>(db, store.storeId, map),
      choices: decisions.menuChoices,
    });
    return {
      ...this.settle(map, plan, {}, [], (record) => record.name),
      asks: [],
      menuChecks: plan.checks.slice(0, MAX_ASKS),
      needsTaxAnswer: plan.needsTaxAnswer,
    };
  }

  private settle<R extends object>(
    map: ColumnMap,
    plan: ImportPlan<R>,
    guestLinks: StoredPlan['guestLinks'],
    newGuests: readonly GuestRecord[],
    titleOf: (record: R) => string,
    guestsBefore?: StoredPlan['guestsBefore'],
  ): Omit<PlannedImport, 'asks'> {
    const stored: StoredPlan = {
      actions: plan.actions,
      guestLinks,
      guestsBefore,
      newGuests,
    };
    return {
      map,
      plan,
      stored,
      planKey: createHash('sha256')
        .update(JSON.stringify(stored))
        .digest('hex'),
      needsTaxAnswer: false,
      menuChecks: [],
      samples: toSamples(plan.actions, titleOf),
    };
  }
}

const distinct = (values: readonly (string | null)[]) => [
  ...new Set(values.filter((value) => value !== null)),
];

function toSamples<R extends object>(
  actions: readonly PlanAction<R>[],
  titleOf: (record: R) => string,
): ImportSample[] {
  const samples: ImportSample[] = [];
  const left: Record<string, number> = { ...SAMPLES };
  for (const action of actions) {
    if (
      action.type !== 'create' &&
      action.type !== 'update' &&
      !(action.type === 'unchanged' && action.kept.length > 0)
    )
      continue;
    const type = action.type === 'create' ? 'create' : 'update';
    if (left[type] === 0) continue;
    left[type] -= 1;
    const values: Partial<R> =
      action.type === 'create'
        ? action.record
        : action.type === 'update'
          ? action.patch
          : {};
    const before: Partial<R> = action.type === 'update' ? action.before : {};
    samples.push({
      rowNo: action.rowNo,
      title: titleOf(action.record),
      type,
      skipReason: null,
      fields: Object.entries(values).map(([field, to]) => ({
        field,
        from: before[field as keyof R] ?? null,
        to,
      })),
      kept: action.type === 'create' ? [] : action.kept,
    });
  }
  return samples;
}

function toAsks(
  actions: readonly PlanAction<ImportedGuest>[],
  rows: readonly ImportRow<ImportedGuest>[],
  existing: readonly ExistingGuest[],
): ImportAsk[] {
  const records = new Map(rows.map((row) => [row.rowNo, row.record]));
  const guests = new Map(existing.map((guest) => [guest.id, guest]));
  const asks: ImportAsk[] = [];
  for (const action of actions) {
    if (action.type !== 'ask') continue;
    const record = records.get(action.rowNo);
    if (!record) continue;
    asks.push({
      rowNo: action.rowNo,
      name: record.name,
      phoneE164: record.phoneE164,
      birthday: record.birthday,
      reason: action.reason,
      candidates: action.candidates.flatMap(
        (candidate): ImportAsk['candidates'][number][] => {
          if ('guestId' in candidate) {
            const guest = guests.get(candidate.guestId);
            if (!guest) return [];
            return [
              {
                guestId: guest.id,
                name: guest.name,
                phoneE164: guest.phoneE164,
                lastVisitOn: guest.lastVisitOn,
              },
            ];
          }
          const other = records.get(candidate.rowNo);
          if (!other) return [];
          return [
            {
              rowNo: candidate.rowNo,
              name: other.name,
              phoneE164: other.phoneE164,
              lastVisitOn: null,
            },
          ];
        },
      ),
    });
    if (asks.length === MAX_ASKS) break;
  }
  return asks;
}
