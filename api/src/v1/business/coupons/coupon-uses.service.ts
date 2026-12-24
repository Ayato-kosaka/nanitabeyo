import { Injectable } from '@nestjs/common';
import type {
  CouponUses,
  couponUsesInput,
  CouponUseView,
  ReservationCoupon,
} from '@shared/contracts/coupons';
import {
  couponProgress,
  type CouponRejection,
  type CouponUseState,
  refuseCoupon,
} from '@shared/domain/coupon';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import type { LedgerWritten, OutboxEntry } from '../../../core/ledger';
import { decodeCursor, encodeCursor } from '../guests/guest-search';
import { personOf } from '../media/photos.service';
import { toAttached, toCoupon, useColumns } from './coupon-rows';

const { sql } = Prisma;

export type CouponClaim = {
  store: { storeId: string; organizationId: string };
  reservationId: string;
  serviceDate: string;
  /** 選んでいなければ null。選び直して外したときは、前の記録を消す */
  couponId: string | null;
  userId: string | null;
  phoneE164: string | null;
  email: string | null;
};

const STATE = sql`CASE
  WHEN cre.status IN ('settled', 'credited') THEN 'used'
  WHEN cre.status = 'rejected' THEN 'not_used'
  WHEN cre.status = 'released' THEN 'released'
  WHEN cre.reject_reason IS NOT NULL THEN 'check'
  ELSE 'reserved' END`;

/**
 * #2197 予約に付いたクーポン。
 *
 * 【設計】
 * - 客が選ぶのは予約のときだけ、1 件に 1 枚（reservation_id が UNIQUE）。連絡先を書くのと同じ
 *   トランザクションで記録するので、使えなければ予約も確定しない。
 * - 来店・会計・取り消しには、台帳の変更と同じトランザクションで付いて行く（follow）。
 *   店の人が «クーポンを使った» と押す操作は、会計の額が分からないときだけにする。
 */
@Injectable()
export class CouponUsesService {
  constructor(private readonly transaction: BusinessTransaction) {}

  // ---- 予約のとき ----

  async claim(tx: Tx, claim: CouponClaim): Promise<void> {
    const { store, reservationId, couponId, userId } = claim;
    if (couponId === null) {
      await tx.coupon_redemptions.deleteMany({
        where: { reservation_id: reservationId, status: 'reserved' },
      });
      return;
    }
    await this.lockPerson(tx, claim);
    const row = await tx.coupons.findFirst({
      where: { id: couponId, store_id: store.storeId },
    });
    if (!row)
      throw conflict('COUPON_NOT_USABLE', undefined, { reason: 'inactive' });
    const reason = refuseCoupon(toCoupon(row), {
      visitDate: claim.serviceDate,
      ...(await this.historyOf(tx, claim, couponId)),
      passesLeft: null,
      hasCouponOnReservation: false,
      minDaysBetween: row.reuse_days,
    });
    if (reason) throw conflict('COUPON_NOT_USABLE', undefined, { reason });
    const chosen = { coupon_id: couponId, user_id: userId };
    await tx.coupon_redemptions.upsert({
      where: { reservation_id: reservationId },
      create: {
        ...chosen,
        store_id: store.storeId,
        reservation_id: reservationId,
      },
      update: { ...chosen, updated_at: new Date() },
      select: { id: true },
    });
  }

  /** 同じ人が 2 つの画面から同時に予約しても、どちらも通ることが無いように並ばせる */
  private async lockPerson(tx: Tx, claim: CouponClaim): Promise<void> {
    const { store, userId, phoneE164, email } = claim;
    const people = [userId, phoneE164, email]
      .filter((value): value is string => value !== null)
      .map((value) => `coupon:${store.storeId}:${value.toLowerCase()}`)
      // いつも同じ順に取る（逆の順に取り合うと、互いに待ち続ける）
      .sort();
    for (const key of people) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    }
  }

  private async historyOf(tx: Tx, claim: CouponClaim, couponId: string) {
    const { store, reservationId, userId, phoneE164, email } = claim;
    const [row] = await tx.$queryRaw<
      { isOwnStore: boolean; hasVisited: boolean; otherVisitDates: string[] }[]
    >`
      SELECT
        EXISTS (SELECT 1 FROM business.members mem WHERE mem.organization_id = ${store.organizationId}::uuid
          AND mem.user_id = ${userId}::uuid AND mem.status = 'active') AS "isOwnStore",
        EXISTS (
          SELECT 1 FROM booking.guests found
          JOIN booking.guests kin ON COALESCE(kin.merged_into_id, kin.id) = COALESCE(found.merged_into_id, found.id)
            AND kin.organization_id = found.organization_id
          WHERE found.organization_id = ${store.organizationId}::uuid
            AND (found.phone_e164 = ${phoneE164} OR found.email = ${email}::extensions.citext)
            AND (kin.imported_visit_count > 0 OR EXISTS (
              SELECT 1 FROM booking.reservations old WHERE old.guest_id = kin.id AND old.store_id = ${store.storeId}::uuid
                AND old.status IN ('seated', 'paid', 'left')))
        ) AS "hasVisited",
        ARRAY(
          SELECT DISTINCT res.service_date::text FROM ads.coupon_redemptions cre
          JOIN booking.reservations res ON res.id = cre.reservation_id
          WHERE cre.coupon_id = ${couponId}::uuid AND cre.reservation_id <> ${reservationId}::uuid
            AND cre.status IN ('reserved', 'visited', 'settled', 'credited')
            AND (res.status <> 'hold' OR res.hold_expires_at > now())
            AND (cre.user_id = ${userId}::uuid OR res.guest_phone_e164 = ${phoneE164}
              OR res.guest_email = ${email}::extensions.citext)
        ) AS "otherVisitDates"`;
    return row;
  }

  // ---- 台帳に付いて行く ----

  /** 予約のステータス・来店日・会計額が変わったら、クーポンの状態を決め直す */
  follow = async (
    { before, after, patch, actor }: LedgerWritten,
    tx: Tx,
  ): Promise<OutboxEntry[]> => {
    const ids = patch.flatMap((op) => {
      if (op.table !== 'reservations' || op.op === 'insert') return [];
      const [was, now] = [
        before.reservations[op.id],
        after.reservations[op.id],
      ];
      const isChanged =
        was?.status !== now?.status ||
        was?.serviceDate !== now?.serviceDate ||
        was?.billAmount !== now?.billAmount;
      return now && isChanged ? [op.id] : [];
    });
    if (ids.length === 0) return [];
    const uses = await tx.coupon_redemptions.findMany({
      where: { reservation_id: { in: ids } },
      include: { coupons: true },
    });
    for (const use of uses) {
      const now = after.reservations[use.reservation_id];
      const isClosed = now.status === 'paid' || now.status === 'left';
      // 店舗が自分で決めたものは、あとから届いた会計の額で覆さない
      if (use.checked_by !== null && isClosed) continue;
      const { state, reason } = couponProgress(toCoupon(use.coupons), {
        status: now.status,
        serviceDate: now.serviceDate,
        billMinor: now.billAmount,
      });
      await tx.coupon_redemptions.update({
        where: { id: use.id },
        data: {
          status: useColumns(state, now.status === 'seated'),
          reject_reason: reason,
          bill_minor: now.billAmount,
          verified_by:
            state !== 'used'
              ? null
              : actor.kind === 'api_key'
                ? 'pos'
                : 'staff',
          checked_by: null,
          visited_at: now.seatedMs === null ? null : new Date(now.seatedMs),
          settled_at: state === 'used' ? new Date() : null,
          updated_at: new Date(),
        },
        select: { id: true },
      });
    }
    return [];
  };

  // ---- 店舗の画面 ----

  async list(
    { storeId }: StoreContext,
    input: z.output<typeof couponUsesInput>,
  ): Promise<CouponUses> {
    const { db } = this.transaction;
    const cursor = decodeCursor(input.cursor);
    const startMs = sql`(extract(epoch FROM res.start_at) * 1000)::double precision`;
    const uses = sql`
      FROM ads.coupon_redemptions cre
      JOIN ads.coupons cpn ON cpn.id = cre.coupon_id
      JOIN booking.reservations res ON res.id = cre.reservation_id AND res.confirmed_at IS NOT NULL
      WHERE cre.store_id = ${storeId}::uuid`;
    const [rows, [{ checkCount }]] = await Promise.all([
      db.$queryRaw<UseRow[]>`
        SELECT cre.id, cre.coupon_id AS "couponId", cpn.title, ${STATE} AS state, cre.reject_reason AS reason,
          res.id AS "reservationId", res.code AS "reservationCode", res.status AS "reservationStatus",
          res.guest_name AS "guestName", res.party_size AS "partySize", ${startMs} AS "startMs",
          res.bill_amount::double precision AS "billMinor", cpn.currency,
          cpn.min_spend_minor::double precision AS "minSpendMinor"
        ${uses}
          AND (${input.couponId ?? null}::uuid IS NULL OR cre.coupon_id = ${input.couponId ?? null}::uuid)
          AND (${input.state ?? null}::text IS NULL OR ${STATE} = ${input.state ?? null}::text)
          AND ${cursor ? sql`(${startMs}, cre.id) < (${Number(cursor[0])}::double precision, ${cursor[1]}::uuid)` : sql`true`}
        ORDER BY res.start_at DESC, cre.id DESC LIMIT ${input.limit + 1}`,
      db.$queryRaw<{ checkCount: number }[]>`
        SELECT count(*)::int AS "checkCount" ${uses} AND ${STATE} = 'check'`,
    ]);
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > input.limit && last
          ? encodeCursor([last.startMs, last.id])
          : null,
      checkCount,
    };
  }

  /** 会計の額が分からない来店で、店舗が «使った・使っていない» を決める。押し直しもできる */
  async check(
    { storeId }: StoreContext,
    useId: string,
    isUsed: boolean,
    actor: ActorContext,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const [use] = await tx.$queryRaw<
        { status: ReservationStatus; state: CouponUseState; checked: boolean }[]
      >`
        SELECT res.status, ${STATE} AS state, cre.checked_by IS NOT NULL AS checked
        FROM ads.coupon_redemptions cre JOIN booking.reservations res ON res.id = cre.reservation_id
        WHERE cre.id = ${useId}::uuid AND cre.store_id = ${storeId}::uuid FOR UPDATE OF cre`;
      if (!use) throw notFound('NOT_FOUND');
      if (use.state !== 'check' && !use.checked) {
        throw conflict('EDITED_BY_OTHERS');
      }
      await tx.coupon_redemptions.update({
        where: { id: useId },
        data: {
          status: isUsed ? 'settled' : 'rejected',
          reject_reason: null,
          verified_by: isUsed ? 'staff' : null,
          checked_by: personOf(actor),
          settled_at: isUsed ? new Date() : null,
          updated_at: new Date(),
        },
        select: { id: true },
      });
    });
  }

  async ofReservation(
    storeId: string,
    reservationId: string,
  ): Promise<ReservationCoupon> {
    const row = await this.transaction.db.coupon_redemptions.findFirst({
      where: { reservation_id: reservationId, store_id: storeId },
      include: { coupons: true },
    });
    return { coupon: row && toAttached(row) };
  }
}

type UseRow = CouponUseView & { reason: CouponRejection | null };
