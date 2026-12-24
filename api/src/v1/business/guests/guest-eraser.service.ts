import { Injectable } from '@nestjs/common';
import type { EraseGuestResult } from '@shared/contracts/guests';
import { nameKey } from '@shared/domain/import/text';
import { PERSONAL_CHANGE_KEYS } from '@shared/domain/ledger/types';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { LedgerRepository, LedgerWriter } from '../../../core/ledger';
import { groupIds, groupRows } from './guest-view';
import { GuestsRepository } from './guests.repository';

/** 名前の列は空にできないので、削除済みを表す値を入れる */
export const ERASED_NAME = '削除済みのお客様';
const WAITING = ['waiting', 'notified'] as const;

/**
 * #2194 客の «自分の情報を消してほしい» に応える。氏名・連絡先・メモを、写しのある所すべてから消す。
 *
 * 【設計】予約の行は残す（日時・人数・卓・会計は店の売上の記録で、客を指さなくなれば個人の情報ではない）。
 * 写しは予約だけでなく、変更の履歴の前後の値・送ったメールの本文・乗り換えの原本・通話の文字・
 * サイトから届いた電文にもある。1 か所でも漏れると «消した» が嘘になるので、足したらここへも足す。
 */
@Injectable()
export class GuestEraserService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly guests: GuestsRepository,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
    private readonly audit: AuditService,
  ) {}

  async erase(
    store: StoreContext,
    guestId: string,
    confirmName: string,
  ): Promise<EraseGuestResult> {
    const { organizationId } = store;
    const { result, seqs } = await this.transaction.run(
      async (tx) => {
        const group = await this.guests.findGroup(tx, organizationId, guestId);
        if (!group) throw notFound('GUEST_NOT_FOUND');
        if (nameKey(group.root.name) !== nameKey(confirmName)) {
          throw unprocessable('GUEST_NAME_MISMATCH');
        }
        const ids = groupIds(group);
        const [upcoming, waiting] = await Promise.all([
          tx.reservations.count({
            where: {
              guest_id: { in: ids },
              status: { in: ['hold', 'requested', 'confirmed', 'seated'] },
            },
          }),
          tx.waitlist.count({
            where: { guest_id: { in: ids }, status: { in: [...WAITING] } },
          }),
        ]);
        if (upcoming + waiting > 0) throw conflict('GUEST_HAS_UPCOMING');
        const stores = await tx.stores.findMany({
          where: { organization_id: organizationId },
          orderBy: { id: 'asc' },
          select: { id: true },
        });
        const erased = { reservations: 0, messages: 0 };
        const changed: [storeId: string, seq: number][] = [];
        for (const { id: storeId } of stores) {
          const seq = await this.eraseReservations(tx, storeId, ids, erased);
          if (seq !== null) changed.push([storeId, seq]);
        }
        await this.eraseWaitlist(
          tx,
          stores.map(({ id }) => id),
          groupRows(group),
        );
        await tx.$executeRaw`
          UPDATE booking.import_rows SET record = NULL, applied = NULL, previous = NULL
          WHERE target_id = ANY(${ids}::uuid[])`;
        await tx.guests.updateMany({
          where: { id: { in: ids } },
          data: {
            user_id: null,
            name: ERASED_NAME,
            name_kana: null,
            company: null,
            phone_e164: null,
            email: null,
            birthday: null,
            allergies: [],
            preferences: null,
            note: null,
            tags: [],
            is_vip: false,
            is_blocked: false,
            blocked_reason: null,
            marketing_opt_in: false,
            anonymized_at: new Date(),
            updated_at: new Date(),
            lock_no: { increment: 1 },
          },
        });
        await this.audit.record(tx, {
          organizationId,
          storeId: store.storeId,
          action: 'guest.erased',
          targetType: 'guest',
          targetId: group.root.id,
          detail: erased,
        });
        return { result: erased, seqs: changed };
      },
      { timeoutMs: 30_000 },
    );
    for (const [storeId, seq] of seqs) this.writer.announce(storeId, seq);
    return result;
  }

  private async eraseReservations(
    tx: Tx,
    storeId: string,
    guestIds: readonly string[],
    erased: EraseGuestResult,
  ): Promise<number | null> {
    const seq = await this.ledger.lockStore(tx, storeId);
    const rows = await tx.$queryRaw<{ id: string; service_date: string }[]>`
      UPDATE booking.reservations SET guest_name = NULL, guest_phone_e164 = NULL, guest_email = NULL,
        guest_request = NULL, allergies = '{}', occasion = NULL, staff_note = NULL, answers = '{}',
        cancel_reason = NULL, manage_token_hash = NULL, updated_at = now(), lock_no = lock_no + 1
      WHERE store_id = ${storeId}::uuid AND guest_id = ANY(${[...guestIds]}::uuid[])
      RETURNING id, to_char(service_date, 'YYYY-MM-DD') AS service_date`;
    if (rows.length === 0) return null;
    const ids = rows.map((row) => row.id);
    erased.reservations += rows.length;
    await tx.$executeRaw`
      UPDATE booking.reservation_events SET changes = changes - ${[...PERSONAL_CHANGE_KEYS]}::text[]
      WHERE reservation_id = ANY(${ids}::uuid[]) AND changes ?| ${[...PERSONAL_CHANGE_KEYS]}::text[]`;
    const { count } = await tx.messages.updateMany({
      where: { reservation_id: { in: ids } },
      data: { recipient_masked: null, subject: null, body: null },
    });
    erased.messages += count;
    await tx.$executeRaw`
      UPDATE booking.import_rows SET record = NULL, applied = NULL, previous = NULL WHERE target_id = ANY(${ids}::uuid[])`;
    await tx.$executeRaw`
      UPDATE booking.inbound_events e SET payload = e.payload - 'guest' - 'request'
      FROM booking.channel_connections c, booking.reservations b
      WHERE c.id = e.connection_id AND c.store_id = ${storeId}::uuid
        AND b.id = ANY(${ids}::uuid[]) AND b.external_id = e.payload ->> 'externalId'`;
    await this.eraseCalls(tx, ids);
    return this.ledger.writeChangeLog(
      tx,
      storeId,
      seq,
      rows.map((row) => ({
        entity: 'reservation',
        entityId: row.id,
        op: 'upsert',
        serviceDate: row.service_date,
      })),
    );
  }

  /** 通話の文字と要約。録音のファイルは DB の外にあるので、期限を今にして通話の片付けに消させる */
  private async eraseCalls(tx: Tx, reservationIds: readonly string[]) {
    const calls = await tx.calls.findMany({
      where: { reservation_id: { in: [...reservationIds] }, purged_at: null },
      select: { id: true },
    });
    const ofCalls = { call_id: { in: calls.map(({ id }) => id) } };
    if (calls.length === 0) return;
    await tx.turns.deleteMany({ where: ofCalls });
    await tx.tool_calls.deleteMany({ where: ofCalls });
    await tx.readbacks.deleteMany({ where: ofCalls });
    await tx.$executeRaw`
      UPDATE voice.calls SET session = NULL, summary = NULL, caller_e164 = NULL, rating_note = NULL, purge_after = now()
      WHERE id = ANY(${calls.map(({ id }) => id)}::uuid[])`;
  }

  private async eraseWaitlist(
    tx: Tx,
    storeIds: readonly string[],
    rows: readonly {
      id: string;
      phone_e164: string | null;
      email: string | null;
    }[],
  ) {
    const phones = rows.flatMap((row) => row.phone_e164 ?? []);
    const emails = rows.flatMap((row) => row.email ?? []);
    await tx.waitlist.updateMany({
      where: {
        store_id: { in: [...storeIds] },
        status: { notIn: [...WAITING] },
        OR: [
          { guest_id: { in: rows.map(({ id }) => id) } },
          { guest_phone_e164: { in: phones } },
          { guest_email: { in: emails } },
        ],
      },
      data: {
        guest_name: ERASED_NAME,
        guest_phone_e164: null,
        guest_email: null,
        token_hash: null,
        updated_at: new Date(),
      },
    });
  }
}
