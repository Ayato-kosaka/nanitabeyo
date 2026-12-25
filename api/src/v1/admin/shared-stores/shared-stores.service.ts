import { Injectable } from '@nestjs/common';
import type { SharedStore, SharedStoreView } from '@shared/contracts/ops';
import { toServiceTime } from '@shared/domain/serviceDate';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
} from '../../../core/business';
import { HoursService } from '../../business/stores/hours.service';
import { ReceptionService } from '../../business/stores/reception.service';
import { STORE_NAME, storeNameOf } from '../../business/stores/store-name';
import { SupportGrantsService } from '../../business/stores/support-grants.service';

type Operator = Extract<ActorContext, { kind: 'operator' }>;

const FAILED_MESSAGE_DAYS = 7;
const MAX_RESERVATIONS = 500;
/** 同じ画面の開き直しを、履歴に何行も残さない */
const SAME_VIEW_MINUTES = 5;

/**
 * #2194 店舗が共有している間だけ、運営が店舗の設定と予約の状況を確認する。
 *
 * 【設計】
 * - 読むだけ。ここから店舗の設定を変える API は作らない。
 * - 共有が無い・終わった店舗は 404。店舗があることも教えない。
 * - お客様の氏名・電話番号・要望は、店舗が含めて共有したときだけ DB から取り出す。取り出してから伏せる形にしない。
 * - 確認したことは店舗の操作履歴に残し、店舗がいつでも確かめられるようにする。
 */
@Injectable()
export class SharedStoresService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly grants: SupportGrantsService,
    private readonly hours: HoursService,
    private readonly reception: ReceptionService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<SharedStore[]> {
    const { db } = this.transaction;
    const live = await this.grants.live(db);
    const stores = await db.stores.findMany({
      where: { id: { in: live.map((grant) => grant.store_id) } },
      select: {
        id: true,
        ...STORE_NAME,
        organizations: { select: { name: true } },
      },
    });
    const byId = new Map(stores.map((store) => [store.id, store]));
    return live.flatMap((grant) => {
      const store = byId.get(grant.store_id);
      return store
        ? {
            storeId: store.id,
            storeName: storeNameOf(store),
            organizationName: store.organizations.name,
            expiresMs: grant.expires_at.getTime(),
            includesGuests: grant.includes_guests,
          }
        : [];
    });
  }

  async view(
    operator: Operator,
    storeId: string,
    date?: string,
  ): Promise<SharedStoreView> {
    const { db } = this.transaction;
    const [grant] = await this.grants.live(db, storeId);
    if (!grant) throw notFound('NOT_FOUND');
    const store = await db.stores.findUniqueOrThrow({
      where: { id: storeId },
      select: {
        ...STORE_NAME,
        organization_id: true,
        restaurant_id: true,
        timezone: true,
        status: true,
        is_demo: true,
        verification_status: true,
        organizations: { select: { name: true } },
        store_settings: { select: { day_end_hour: true } },
      },
    });
    const isVerified = store.verification_status === 'verified';
    const status = store.status as SharedStoreView['status'];
    const context: StoreContext = {
      organizationId: store.organization_id,
      permissions: new Set(),
      storeId,
      restaurantId: store.restaurant_id,
      timezone: store.timezone,
      isDemo: store.is_demo,
      isVerified,
      status,
      features: new Set(),
    };
    const today = toServiceTime(
      new Date(),
      store.timezone,
      store.store_settings?.day_end_hour ?? 29,
    ).serviceDate;
    const serviceDate = date ?? today;
    await this.recordView(operator, context, serviceDate);
    const [
      { week, source, isReceptionSame, periods },
      reception,
      tables,
      failedMessages,
      devices,
      reservations,
    ] = await Promise.all([
      this.hours.read(context),
      this.reception.read(context),
      db.tables.findMany({
        where: { store_id: storeId, is_active: true },
        select: {
          max_party: true,
          is_web_sellable: true,
          seat_types: { select: { is_web_visible: true } },
        },
      }),
      db.messages.count({
        where: {
          store_id: storeId,
          status: 'failed',
          created_at: {
            gt: new Date(Date.now() - FAILED_MESSAGE_DAYS * 86_400_000),
          },
        },
      }),
      db.devices.findMany({
        where: { store_id: storeId, revoked_at: null },
        orderBy: { last_seen_at: { sort: 'desc', nulls: 'last' } },
        take: 50,
        select: { name: true, last_seen_at: true },
      }),
      db.reservations.findMany({
        where: {
          store_id: storeId,
          service_date: new Date(serviceDate),
          status: { notIn: ['deleted', 'hold'] },
        },
        orderBy: [{ start_at: 'asc' }, { id: 'asc' }],
        take: MAX_RESERVATIONS,
        select: {
          id: true,
          start_at: true,
          end_at: true,
          party_size: true,
          status: true,
          source: true,
          is_unassigned: true,
          reservation_tables: {
            select: { tables: { select: { name: true } } },
          },
          guest_name: grant.includes_guests,
          guest_phone_e164: grant.includes_guests,
          guest_request: grant.includes_guests,
          staff_note: grant.includes_guests,
        },
      }),
    ]);
    return {
      storeId,
      storeName: storeNameOf(store),
      organizationName: store.organizations.name,
      expiresMs: grant.expires_at.getTime(),
      includesGuests: grant.includes_guests,
      timeZone: store.timezone,
      status,
      isVerified,
      hours: { week, source, isReceptionSame },
      periods,
      reception,
      seats: {
        tables: tables.length,
        capacity: tables.reduce((sum, table) => sum + table.max_party, 0),
        bookable: tables.filter(
          (table) => table.is_web_sellable && table.seat_types.is_web_visible,
        ).length,
      },
      failedMessages,
      devices: devices.map((device) => ({
        name: device.name,
        lastSeenMs: device.last_seen_at?.getTime() ?? null,
      })),
      today,
      date: serviceDate,
      reservations: reservations.map((row) => ({
        id: row.id,
        startMs: row.start_at.getTime(),
        endMs: row.end_at.getTime(),
        partySize: row.party_size,
        status: row.status,
        source: row.source,
        tableNames: row.reservation_tables.map(({ tables }) => tables.name),
        isUnassigned: row.is_unassigned,
        guest: grant.includes_guests
          ? {
              name: row.guest_name,
              phoneE164: row.guest_phone_e164,
              request: row.guest_request,
              staffNote: row.staff_note,
            }
          : null,
      })),
    };
  }

  private async recordView(
    operator: Operator,
    store: StoreContext,
    date: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const recorded = await tx.audit_logs.findFirst({
        where: {
          store_id: store.storeId,
          action: 'support.viewed',
          actor_id: operator.userId,
          detail: { path: ['date'], equals: date },
          created_at: { gt: new Date(Date.now() - SAME_VIEW_MINUTES * 60_000) },
        },
        select: { id: true },
      });
      if (recorded) return;
      await this.audit.record(
        tx,
        {
          organizationId: store.organizationId,
          storeId: store.storeId,
          action: 'support.viewed',
          targetType: 'store',
          targetId: store.storeId,
          detail: { date },
        },
        operator,
      );
    });
  }
}
