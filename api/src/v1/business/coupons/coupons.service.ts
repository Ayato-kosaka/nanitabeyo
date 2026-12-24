import { Injectable } from '@nestjs/common';
import type {
  CouponList,
  CouponState,
  CouponView,
  createCouponInput,
  updateCouponInput,
} from '@shared/contracts/coupons';
import { checkCoupon } from '@shared/domain/coupon';
import type { z } from 'zod';
import type { coupons } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { readStoreDay } from '../analytics/store-day';
import { personOf } from '../media/photos.service';
import { toCoupon, toDate, toPublicCoupon, toText } from './coupon-rows';

type CreateInput = z.output<typeof createCouponInput>;
type UpdateInput = z.output<typeof updateCouponInput>;
type Fields = Omit<UpdateInput, 'lockNo'>;
type Counts = { reservedCount: number; usedCount: number; isLocked: boolean };

const ORDER: Record<CouponState, number> = {
  active: 0,
  scheduled: 1,
  stopped: 2,
  ended: 3,
};

/** #2197 クーポンを作る・直す・止める */
@Injectable()
export class CouponsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async list(store: StoreContext): Promise<CouponList> {
    const { db } = this.transaction;
    const [day, rows, counts, settings] = await Promise.all([
      readStoreDay(db, store),
      db.coupons.findMany({ where: { store_id: store.storeId } }),
      this.counts(db, store.storeId),
      db.store_settings.findUnique({
        where: { store_id: store.storeId },
        select: { web_enabled: true, web_paused_until: true },
      }),
    ]);
    const coupons = rows
      .map((row) => toView(row, counts.get(row.id), day.today))
      .sort(
        (a, b) => ORDER[a.state] - ORDER[b.state] || b.createdMs - a.createdMs,
      );
    const pausedUntil = settings?.web_paused_until?.getTime() ?? 0;
    return {
      coupons,
      currency: CURRENCY,
      today: day.today,
      isShownToGuests:
        (store.isVerified || store.isDemo) && store.status === 'active',
      isWebOpen: settings?.web_enabled === true && pausedUntil <= Date.now(),
    };
  }

  async create(
    store: StoreContext,
    { id, ...fields }: CreateInput,
    actor: ActorContext,
  ): Promise<CouponView> {
    assertRules(fields);
    await this.transaction.run(async (tx) => {
      const { count } = await tx.coupons.createMany({
        data: {
          id,
          store_id: store.storeId,
          currency: CURRENCY,
          created_by: personOf(actor),
          ...columnsOf(fields),
        },
        skipDuplicates: true,
      });
      // 送り直し。1 回目で作れている
      if (count === 0) return;
      await this.record(tx, store, 'coupon.created', id);
    });
    return this.view(store, id);
  }

  async update(
    store: StoreContext,
    id: string,
    { lockNo, ...fields }: UpdateInput,
  ): Promise<CouponView> {
    assertRules(fields);
    await this.transaction.run(async (tx) => {
      const row = await this.lock(tx, store.storeId, id);
      if (row.lock_no !== lockNo) throw conflict('EDITED_BY_OTHERS');
      const isInUse = (await this.counts(tx, store.storeId, id)).get(id);
      // 予約した客には、いまの条件で約束している。延ばすことだけは、だれの約束も変えない
      if (isInUse?.isLocked && !isExtension(row, fields)) {
        throw conflict('COUPON_IN_USE');
      }
      await tx.coupons.update({
        where: { id },
        data: {
          ...columnsOf(fields),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(tx, store, 'coupon.updated', id);
    });
    return this.view(store, id);
  }

  /** 止めても、もう予約に付いているぶんは使える */
  async setActive(
    store: StoreContext,
    id: string,
    isActive: boolean,
  ): Promise<CouponView> {
    await this.transaction.run(async (tx) => {
      const row = await this.lock(tx, store.storeId, id);
      if (row.is_active === isActive) return;
      await tx.coupons.update({
        where: { id },
        data: {
          is_active: isActive,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      const action = isActive ? 'coupon.resumed' : 'coupon.paused';
      await this.record(tx, store, action, id);
    });
    return this.view(store, id);
  }

  private async view(store: StoreContext, id: string): Promise<CouponView> {
    const { db } = this.transaction;
    const [day, row, counts] = await Promise.all([
      readStoreDay(db, store),
      db.coupons.findFirst({ where: { id, store_id: store.storeId } }),
      this.counts(db, store.storeId, id),
    ]);
    if (!row) throw notFound('NOT_FOUND');
    return toView(row, counts.get(id), day.today);
  }

  private async lock(tx: Tx, storeId: string, id: string): Promise<coupons> {
    await tx.$queryRaw`
      SELECT 1 FROM ads.coupons cpn WHERE cpn.id = ${id}::uuid AND cpn.store_id = ${storeId}::uuid FOR UPDATE`;
    const row = await tx.coupons.findFirst({
      where: { id, store_id: storeId },
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }

  /** 仮押さえのまま確定しなかった予約は数えない */
  private async counts(
    db: Tx,
    storeId: string,
    id?: string,
  ): Promise<Map<string, Counts>> {
    const rows = await db.$queryRaw<(Counts & { id: string })[]>`
      SELECT cre.coupon_id AS id,
        (count(*) FILTER (WHERE cre.status IN ('reserved', 'visited')))::int AS "reservedCount",
        (count(*) FILTER (WHERE cre.status IN ('settled', 'credited')))::int AS "usedCount",
        count(*) > 0 AS "isLocked"
      FROM ads.coupon_redemptions cre
      JOIN booking.reservations res ON res.id = cre.reservation_id AND res.confirmed_at IS NOT NULL
      WHERE cre.store_id = ${storeId}::uuid AND (${id ?? null}::uuid IS NULL OR cre.coupon_id = ${id ?? null}::uuid)
      GROUP BY cre.coupon_id`;
    return new Map(rows.map((row) => [row.id, row]));
  }

  private record(tx: Tx, store: StoreContext, action: string, id: string) {
    return this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'coupon',
      targetId: id,
    });
  }
}

/** 店舗の通貨。ほかの国の店舗を受け入れるときは、店舗の設定から読む */
const CURRENCY = 'JPY';

const columnsOf = (fields: Fields) => ({
  title: fields.title,
  benefit_kind: fields.benefitKind,
  benefit_minor: fields.benefitMinor,
  percent_bp: fields.percentBp,
  min_spend_minor: fields.minSpendMinor,
  per_party_limit: fields.perPartyLimit,
  audience: fields.audience,
  reuse_days: fields.reuseDays,
  valid_from: toDate(fields.validFrom),
  valid_until: toDate(fields.validUntil),
});

function assertRules(fields: Fields): void {
  const problems = checkCoupon({
    ...fields,
    currency: CURRENCY,
    isActive: true,
  });
  if (problems.length > 0) {
    throw unprocessable('COUPON_INVALID', undefined, { problems });
  }
}

/** 終了日を延ばすだけの変更か */
function isExtension(row: coupons, fields: Fields): boolean {
  const { isActive: _isActive, ...now } = toCoupon(row);
  const { validUntil, ...rest } = fields;
  return (
    validUntil >= now.validUntil &&
    rest.reuseDays === row.reuse_days &&
    (Object.keys(rest) as (keyof typeof rest)[]).every(
      (key) => key === 'reuseDays' || rest[key] === now[key],
    )
  );
}

function toView(
  row: coupons,
  counts: Counts | undefined,
  today: string,
): CouponView {
  return {
    ...toPublicCoupon(row),
    state: stateOf(row, today),
    reservedCount: counts?.reservedCount ?? 0,
    usedCount: counts?.usedCount ?? 0,
    isLocked: counts?.isLocked ?? false,
    createdMs: row.created_at.getTime(),
    lockNo: row.lock_no,
  };
}

function stateOf(row: coupons, today: string): CouponState {
  if (toText(row.valid_until) < today) return 'ended';
  if (!row.is_active) return 'stopped';
  return today < toText(row.valid_from) ? 'scheduled' : 'active';
}
