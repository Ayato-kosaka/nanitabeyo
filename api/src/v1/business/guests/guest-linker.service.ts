import { createHash } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { findSameGuest } from '@shared/domain/guest';
import type { Reservation } from '@shared/domain/ledger/types';
import type { reservations } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import {
  LedgerWriter,
  type LedgerWritten,
  type OutboxEntry,
  OutboxRegistry,
} from '../../../core/ledger';
import { firstOf, type GuestGroup, groupRows } from './guest-view';
import { GuestsRepository } from './guests.repository';

const LINK = 'guest.link';
const RECOUNT = 'guest.recount';
/** この項目が変わったら、結び付けと数え直しをやり直す */
const WATCHED = [
  'status',
  'startMs',
  'billAmount',
  'guestId',
  'guestName',
  'guestPhoneE164',
  'guestEmail',
  'allergies',
] as const satisfies readonly (keyof Reservation)[];

/**
 * #2194 予約と顧客を結び付け、来店の回数を数える。
 *
 * 【設計】どの入口（店・客のページ・電話・サイト）から入った予約も、台帳の変更から同じように結び付ける。
 * 入口ごとに «顧客を探す» を書くと、書き忘れた入口の客だけがいつまでも初めての客になる。
 * 結び付けに失敗しても予約は受けられるように、台帳のトランザクションの外でやる。
 */
@Injectable()
export class GuestLinkerService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly guests: GuestsRepository,
    private readonly writer: LedgerWriter,
    private readonly outbox: OutboxRegistry,
  ) {}

  onModuleInit(): void {
    this.outbox.plan(planGuestSync);
    this.outbox.handle(LINK, ({ payload }) =>
      this.link(String(payload.reservationId)),
    );
    this.outbox.handle(RECOUNT, ({ payload }) =>
      this.recount(String(payload.guestId)),
    );
  }

  async link(reservationId: string): Promise<void> {
    const { db } = this.transaction;
    const reservation = await db.reservations.findUnique({
      where: { id: reservationId },
    });
    if (!reservation || reservation.status === 'hold') return;
    const store = await db.stores.findUniqueOrThrow({
      where: { id: reservation.store_id },
      select: { organization_id: true },
    });
    const guestId = await this.transaction.run((tx) =>
      this.findOrCreate(tx, store.organization_id, reservation),
    );
    if (!guestId) return;
    if (guestId !== reservation.guest_id) {
      await this.writer.write({
        storeId: reservation.store_id,
        mutationId: linkIdOf(reservationId, guestId),
        serviceDate: reservation.service_date.toISOString().slice(0, 10),
        command: {
          type: 'reservation.update',
          id: reservationId,
          changes: { guestId },
        },
        channel: 'staff',
        actor: { kind: 'system', job: 'guest_link' },
      });
    }
    await this.recount(guestId);
  }

  private async recount(guestId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const guest = await tx.guests.findUnique({
        where: { id: guestId },
        select: { id: true, merged_into_id: true, organization_id: true },
      });
      if (!guest) return;
      const rootId = guest.merged_into_id ?? guest.id;
      await this.guests.lock(tx, guest.organization_id, [rootId]);
      await this.guests.recount(tx, rootId);
    });
  }

  /** この予約の客。名前だけの予約からは作らない（同姓の別人と混ざり、二度と見分けられなくなる） */
  private async findOrCreate(
    tx: Tx,
    organizationId: string,
    row: reservations,
  ): Promise<string | null> {
    if (row.guest_id) {
      const group = await this.guests.findGroup(
        tx,
        organizationId,
        row.guest_id,
      );
      if (group) await this.fill(tx, group, row);
      return row.guest_id;
    }
    const contact = { phoneE164: row.guest_phone_e164, email: row.guest_email };
    const key = contact.phoneE164 ?? contact.email?.toLowerCase();
    if (!key) return null;
    // 同じ客の予約が同時に 2 件入っても、顧客を 2 人作らない
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`guest:${organizationId}:${key}`}, 0))`;
    const candidates = await this.guests.findByContact(
      tx,
      organizationId,
      contact,
    );
    const same = findSameGuest(
      candidates.flatMap((group) =>
        groupRows(group).map((guest) => ({
          group,
          id: group.root.id,
          name: guest.name,
          nameKana: guest.name_kana,
        })),
      ),
      row.guest_name,
    );
    if (same) {
      await this.fill(tx, same.group, row);
      return same.id;
    }
    const name = row.guest_name?.trim();
    if (!name) return null;
    const created = await tx.guests.create({
      data: {
        organization_id: organizationId,
        name: name.slice(0, 100),
        phone_e164: contact.phoneE164,
        email: contact.email,
        allergies: row.allergies,
      },
      select: { id: true },
    });
    return created.id;
  }

  /** 予約で聞いたことを顧客に足す。アレルギーは増やすだけ（今回書かなかった ≠ 治った）。連絡先は空欄だけ埋める */
  private async fill(tx: Tx, group: GuestGroup, row: reservations) {
    const { root } = group;
    const known = new Set(groupRows(group).flatMap((guest) => guest.allergies));
    const added = row.allergies.filter((item) => !known.has(item));
    const phone = firstOf(group, 'phone_e164') ? null : row.guest_phone_e164;
    const email = firstOf(group, 'email') ? null : row.guest_email;
    if (added.length === 0 && !phone && !email) return;
    await tx.guests.update({
      where: { id: root.id },
      data: {
        ...(added.length > 0 ? { allergies: { push: added } } : {}),
        ...(phone ? { phone_e164: phone } : {}),
        ...(email ? { email } : {}),
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
      select: { id: true },
    });
  }
}

function planGuestSync({ before, after, patch }: LedgerWritten): OutboxEntry[] {
  const ids = new Set(
    patch.flatMap((op) => {
      if (op.table !== 'reservations') return [];
      return [op.op === 'insert' ? op.row.id : op.id];
    }),
  );
  return [...ids].flatMap((id): OutboxEntry[] => {
    const [was, now] = [before.reservations[id], after.reservations[id]];
    const isChanged = WATCHED.some((field) => was?.[field] !== now?.[field]);
    if (!isChanged || !now || now.status === 'hold') return [];
    // 結び付けただけの変更では、もう一度結び付けに来ない
    const isOnlyLink =
      now.guestId !== null &&
      was !== undefined &&
      WATCHED.every(
        (field) => field === 'guestId' || was[field] === now[field],
      );
    const entries: OutboxEntry[] = isOnlyLink
      ? [recountOf(now.guestId!)]
      : [{ topic: LINK, payload: { reservationId: id }, coalesceKey: id }];
    // 別の人に付け替えたら、前の人の回数も減らす
    if (was?.guestId && was.guestId !== now.guestId) {
      entries.push(recountOf(was.guestId));
    }
    return entries;
  });
}
const recountOf = (guestId: string): OutboxEntry => ({
  topic: RECOUNT,
  payload: { guestId },
  coalesceKey: guestId,
});

/** 送り直しても 1 回だけ効く鍵 */
function linkIdOf(reservationId: string, guestId: string): string {
  const hex = createHash('sha256')
    .update(`guest_link:${reservationId}:${guestId}`)
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
