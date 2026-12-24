import { Injectable } from '@nestjs/common';
import type { DataExport, DataExportFile } from '@shared/contracts/company';
import {
  type CsvSheet,
  type CsvValue,
  guestSheet,
  menuSheet,
  reservationSheet,
  toCsv,
} from '@shared/domain/import/export';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import { toServiceTime } from '@shared/domain/serviceDate';
import { formatPhoneForDisplay } from '../../../../../shared/utils/phoneDisplay';
import {
  AuditService,
  BusinessTransaction,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { STORE_NAME, storeNameOf } from '../stores/store-name';
import { fromDateColumn } from '../stores/store-values';

/** 1 つのファイルの行数の上限。1 回の返事で返すため。超える会社には、当社が分けてお渡しする */
const MAX_ROWS = 50_000;
const SOURCE_LABELS: Readonly<Record<string, string>> = {
  phone: '電話',
  walk_in: '予約なしの来店',
  store_page: '店舗ページ',
  store_site: '店舗のサイト',
  ai_chat: 'AI（チャット）',
  ai_voice: 'AI（電話）',
  site_controller: 'グルメサイト',
  pos: 'POS',
  staff: 'スタッフ',
  import: '取り込み',
};
const STORE_STATUS: Readonly<Record<string, string>> = {
  active: '営業中',
  paused: '休止中',
  closed: '閉店',
};
const ROLE_LABELS: Readonly<Record<string, string>> = {
  manager: '店長',
  staff: 'スタッフ',
  viewer: '閲覧のみ',
};
type Store = { id: string; name: string; timezone: string; status: string };

/**
 * #2194 会社の全部のデータの書き出し。解約の前後に、持ち出して乗り換えられるように。
 *
 * 【設計】予約・顧客・メニューは、取り込みと同じ見出しで書く（shared/domain/import/export.ts）。
 * ここだけ別の形にすると、別のサービスにも自分たちの取り込みにも入らないファイルになる。
 */
@Injectable()
export class DataExportService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  /** 解約したあとも、オーナーだった人は猶予の間だけ書き出せる（呼ぶ側で確かめる） */
  async export(
    organizationId: string,
    userId: string,
    reason: string,
  ): Promise<DataExport> {
    const { db } = this.transaction;
    const organization = await db.organizations.findUniqueOrThrow({
      where: { id: organizationId },
      select: { name: true },
    });
    const storeRows = await db.stores.findMany({
      where: { organization_id: organizationId, is_demo: false },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      select: { ...STORE_NAME, id: true, timezone: true, status: true },
    });
    const stores = storeRows.map((row) => ({ ...row, name: storeNameOf(row) }));
    const makers: Record<DataExportFile, () => Promise<Table>> = {
      stores: () => Promise.resolve(tableOfStores(stores)),
      reservations: () => this.reservations(db, stores),
      guests: () => this.guests(db, organizationId),
      menus: () => this.menus(db, stores),
      courses: () => this.courses(db, stores),
      staff: () => this.staff(db, organizationId, stores),
      payments: () => this.payments(db, stores),
    };
    const files: DataExport['files'][number][] = [];
    for (const [name, make] of Object.entries(makers)) {
      const { headers, rows } = await make();
      files.push({
        name: name as DataExportFile,
        rowCount: rows.length,
        csv: toCsv(headers, rows),
      });
    }
    const rowCount = files.reduce((sum, file) => sum + file.rowCount, 0);
    await this.transaction.run(async (tx) => {
      const member = await tx.members.findFirst({
        where: { organization_id: organizationId, user_id: userId },
        select: { id: true },
      });
      await tx.export_logs.createMany({
        data: {
          organization_id: organizationId,
          member_id: member?.id ?? null,
          kind: 'all',
          reason,
          row_count: rowCount,
        },
      });
      await this.audit.record(tx, {
        organizationId,
        action: 'export.created',
        targetType: 'organization',
        targetId: organizationId,
        detail: { rowCount },
      });
    });
    return {
      exportedAt: new Date().toISOString(),
      organizationName: organization.name,
      files,
    };
  }

  private async reservations(db: Tx, stores: readonly Store[]): Promise<Table> {
    const byId = new Map(stores.map((store) => [store.id, store]));
    const rows = limited(
      await db.reservations.findMany({
        where: {
          store_id: { in: [...byId.keys()] },
          status: { notIn: ['hold', 'deleted'] },
        },
        orderBy: [{ store_id: 'asc' }, { start_at: 'asc' }, { id: 'asc' }],
        take: MAX_ROWS + 1,
        include: {
          guests: { select: { name_kana: true, company: true } },
          staff: { select: { name: true } },
          reservation_courses: { select: { name: true, quantity: true } },
          reservation_tables: {
            select: { tables: { select: { name: true } } },
          },
        },
      }),
    );
    const sheet = reservationSheet(
      rows.map((row) => {
        const zone = byId.get(row.store_id)!.timezone;
        const serviceDate = fromDateColumn(row.service_date);
        const minuteOf = (at: Date) => minuteOn(serviceDate, at, zone);
        return {
          code: row.code,
          receivedAt: dateTimeText(row.created_at, zone),
          serviceDate,
          startMinute: minuteOf(row.start_at),
          endMinute: minuteOf(row.end_at),
          partySize: row.party_size,
          childCount: row.child_count,
          status: row.status as ReservationStatus,
          sourceLabel: SOURCE_LABELS[row.source] ?? row.source,
          courses: row.reservation_courses,
          tableNames: row.reservation_tables.map((seat) => seat.tables.name),
          billAmount: row.bill_amount === null ? null : Number(row.bill_amount),
          staffName: row.staff?.name ?? null,
          occasion: row.occasion,
          guestName: row.guest_name,
          guestNameKana: row.guests?.name_kana ?? null,
          guestPhoneE164: row.guest_phone_e164,
          guestEmail: row.guest_email,
          guestCompany: row.guests?.company ?? null,
          allergies: row.allergies,
          guestRequest: row.guest_request,
          staffNote: row.staff_note,
        };
      }),
      { canReadGuest: true, formatPhone: formatPhoneForDisplay },
    );
    return withStore(
      sheet,
      rows.map((row) => byId.get(row.store_id)!.name),
    );
  }

  private async guests(db: Tx, organizationId: string): Promise<Table> {
    const rows = limited(
      await db.guests.findMany({
        where: {
          organization_id: organizationId,
          merged_into_id: null,
          anonymized_at: null,
        },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        take: MAX_ROWS + 1,
      }),
    );
    const dateOf = (at: Date | null, imported: Date | null) =>
      at
        ? toServiceTime(at, 'Asia/Tokyo', 24).serviceDate
        : imported && fromDateColumn(imported);
    const { headers, rows: cells } = guestSheet(
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        nameKana: row.name_kana,
        company: row.company,
        phoneE164: row.phone_e164,
        email: row.email,
        birthday: row.birthday && fromDateColumn(row.birthday),
        allergies: row.allergies,
        preferences: row.preferences,
        note: row.note,
        tags: row.tags,
        isVip: row.is_vip,
        isBlocked: row.is_blocked,
        visitCount: row.visit_count + row.imported_visit_count,
        noShowCount: row.no_show_count,
        cancelCount: row.cancel_count,
        firstVisitOn: dateOf(
          row.imported_first_visit_on ? null : row.first_visit_at,
          row.imported_first_visit_on,
        ),
        lastVisitOn: dateOf(row.last_visit_at, row.imported_last_visit_on),
        marketingOptIn: row.marketing_opt_in,
        marketingAgreedOn: null,
      })),
      { formatPhone: formatPhoneForDisplay },
    );
    return { headers, rows: [...cells] };
  }

  private async menus(db: Tx, stores: readonly Store[]): Promise<Table> {
    const names = new Map(stores.map((store) => [store.id, store.name]));
    const rows = limited(
      await db.restaurant_menu_items.findMany({
        where: {
          deleted_at: null,
          restaurant_menus: {
            owner_store_id: { in: [...names.keys()] },
            deleted_at: null,
          },
        },
        orderBy: [{ menu_id: 'asc' }, { sort_order: 'asc' }, { id: 'asc' }],
        take: MAX_ROWS + 1,
        include: {
          restaurant_menus: { select: { name: true, owner_store_id: true } },
          restaurant_menu_sections: { select: { name: true } },
          restaurant_menu_item_options: {
            where: { kind: 'size' },
            orderBy: { sort_order: 'asc' },
          },
        },
      }),
    );
    const amount = (value: bigint | null) =>
      value === null ? null : Number(value);
    const english = (value: unknown, field: 'name' | 'description') => {
      const text = (value as { en?: Record<string, unknown> } | null)?.en?.[
        field
      ];
      return typeof text === 'string' ? text : null;
    };
    const sheet = menuSheet(
      rows.map((row) => ({
        id: row.id,
        menuName: row.restaurant_menus.name,
        sectionName: row.restaurant_menu_sections?.name ?? null,
        name: row.name,
        nameEn: english(row.translations, 'name'),
        description: row.description,
        descriptionEn: english(row.translations, 'description'),
        priceAmount: amount(row.price_amount),
        takeoutPriceAmount: amount(row.takeout_price_amount),
        deliveryPriceAmount: amount(row.delivery_price_amount),
        priceIncludesTax: row.price_includes_tax,
        priceNote: row.price_note,
        isAlcohol: row.is_alcohol,
        allergenStatus: row.allergen_status as 'unchecked' | 'none' | 'listed',
        allergens: row.allergens,
        mayContain: row.may_contain,
        labels: row.labels,
        isSignature: row.is_signature,
        isHidden: row.is_hidden,
        sizes: row.restaurant_menu_item_options.map((option) => ({
          name: option.name,
          priceDelta: Number(option.price_delta_amount),
        })),
      })),
    );
    return withStore(
      sheet,
      rows.map((row) => names.get(row.restaurant_menus.owner_store_id)!),
    );
  }

  private async courses(db: Tx, stores: readonly Store[]): Promise<Table> {
    const names = new Map(stores.map((store) => [store.id, store.name]));
    const rows = limited(
      await db.courses.findMany({
        where: { store_id: { in: [...names.keys()] } },
        orderBy: [{ store_id: 'asc' }, { sort_order: 'asc' }, { id: 'asc' }],
        take: MAX_ROWS + 1,
      }),
    );
    return {
      headers: [
        '店舗',
        'コース名',
        '説明',
        '料金',
        '料金の単位',
        '所要時間（分）',
        '最少人数',
        '最多人数',
        '公開',
      ],
      rows: rows.map((row) => [
        names.get(row.store_id),
        row.name,
        row.description,
        row.price_amount === null ? null : Number(row.price_amount),
        row.price_unit === 'group' ? '1組' : '1名',
        row.duration_minutes,
        row.min_party,
        row.max_party,
        row.is_active && row.is_web_visible,
      ]),
    };
  }

  private async staff(
    db: Tx,
    organizationId: string,
    stores: readonly Store[],
  ): Promise<Table> {
    const names = new Map(stores.map((store) => [store.id, store.name]));
    const [staff, members] = await Promise.all([
      db.staff.findMany({
        where: { store_id: { in: [...names.keys()] } },
        orderBy: [{ store_id: 'asc' }, { sort_order: 'asc' }, { id: 'asc' }],
        select: {
          store_id: true,
          name: true,
          role: true,
          is_active: true,
          left_on: true,
        },
      }),
      db.members.findMany({
        where: { organization_id: organizationId, status: { not: 'removed' } },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        select: { display_name: true, email: true, status: true },
      }),
    ]);
    return {
      headers: ['種別', '店舗', '名前', 'メールアドレス', '役割', '状態'],
      rows: [
        ...members.map((row) => [
          'メンバー（ログインあり）',
          null,
          row.display_name,
          row.email,
          null,
          row.status === 'active' ? '利用中' : '停止中',
        ]),
        ...staff.map((row) => [
          'スタッフ（共用端末）',
          names.get(row.store_id),
          row.name,
          null,
          ROLE_LABELS[row.role] ?? row.role,
          row.is_active
            ? '利用中'
            : row.left_on
              ? `退職（${fromDateColumn(row.left_on)}）`
              : '停止中',
        ]),
      ],
    };
  }

  private async payments(db: Tx, stores: readonly Store[]): Promise<Table> {
    const byId = new Map(stores.map((store) => [store.id, store]));
    const rows = limited(
      await db.payments.findMany({
        where: {
          store_id: { in: [...byId.keys()] },
          purpose: {
            in: [
              'reservation_prepay',
              'reservation_deposit',
              'cancellation_fee',
            ],
          },
          captured_minor: { gt: 0 },
        },
        orderBy: [{ store_id: 'asc' }, { created_at: 'asc' }, { id: 'asc' }],
        take: MAX_ROWS + 1,
        select: {
          store_id: true,
          purpose: true,
          ref_id: true,
          created_at: true,
          captured_minor: true,
          refunded_minor: true,
          currency: true,
        },
      }),
    );
    const codes = new Map(
      (
        await db.$queryRaw<{ id: string; code: string }[]>`
          SELECT b.id, b.code FROM booking.reservations b
          WHERE b.id = ANY(${rows.map((row) => row.ref_id)}::uuid[])`
      ).map((row) => [row.id, row.code]),
    );
    const purposes: Record<string, string> = {
      reservation_prepay: '前払い',
      reservation_deposit: '予約金',
      cancellation_fee: 'キャンセル料',
    };
    return {
      headers: ['店舗', '日時', '種別', '予約番号', '通貨', '入金額', '返金額'],
      rows: rows.map((row) => {
        const store = byId.get(row.store_id)!;
        return [
          store.name,
          dateTimeText(row.created_at, store.timezone),
          purposes[row.purpose],
          codes.get(row.ref_id) ?? null,
          row.currency,
          Number(row.captured_minor),
          Number(row.refunded_minor),
        ];
      }),
    };
  }
}

type Table = {
  headers: readonly string[];
  rows: readonly (readonly CsvValue[])[];
};

const tableOfStores = (stores: readonly Store[]): Table => ({
  headers: ['店舗', '状態'],
  rows: stores.map((store) => [store.name, STORE_STATUS[store.status]]),
});

/** 複数の店舗を 1 つのファイルにするので、先頭に店舗の列を足す */
function withStore(sheet: CsvSheet, names: readonly string[]): Table {
  return {
    headers: ['店舗', ...sheet.headers],
    rows: [...sheet.rows].map((row, index) => [names[index], ...row]),
  };
}

function limited<T>(rows: T[]): T[] {
  if (rows.length > MAX_ROWS) {
    throw unprocessable('EXPORT_TOO_LARGE', undefined, { maxRows: MAX_ROWS });
  }
  return rows;
}

const dateTimeText = (at: Date, timeZone: string) => {
  const { serviceDate, minute } = toServiceTime(at, timeZone, 24);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${serviceDate} ${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
};
/** 営業日の 0:00 からの分。翌日にまたぐ終わりは 25:30 の形になる */
function minuteOn(serviceDate: string, at: Date, timeZone: string): number {
  const local = toServiceTime(at, timeZone, 24);
  const days =
    (Date.parse(local.serviceDate) - Date.parse(serviceDate)) / 86_400_000;
  return days * 1440 + local.minute;
}
