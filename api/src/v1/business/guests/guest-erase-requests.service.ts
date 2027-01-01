import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ContactWay, GuestDetail } from '@shared/contracts/guests';
import { ERASE_DUE_DAYS } from '@shared/domain/guest';
import {
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { LedgerRepository, LedgerWriter } from '../../../core/ledger';
import { groupIds } from './guest-view';
import { GuestsRepository } from './guests.repository';

const CODE = 'guest_erase_requested';
const DAY = 86_400_000;
type Payload = {
  code: typeof CODE;
  guestId: string;
  via: ContactWay;
  receivedMs: number;
  dueMs: number;
};
type Open = { id: string; store_id: string; payload: Payload };
export type Announced = readonly [storeId: string, seq: number];

/**
 * #2194 «自分の情報を消してほしい» という依頼を受け付ける。
 *
 * 【設計】依頼は受信箱の 1 件として持つ。消せるのは管理者だけなので、受けた人のメモに頼ると忘れられる。
 * 名前は入れない（消したあとの控えに残ってしまう）。消したとき・取り下げたときに、自動で対応済みになる。
 */
@Injectable()
export class GuestEraseRequests {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly guests: GuestsRepository,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
    private readonly audit: AuditService,
  ) {}

  async find(
    tx: Tx,
    organizationId: string,
    guestIds: readonly string[],
  ): Promise<GuestDetail['eraseRequest']> {
    const [open] = await this.readOpen(tx, organizationId, guestIds);
    if (!open) return null;
    const { receivedMs, dueMs, via } = open.payload;
    return { receivedMs, dueMs, via };
  }

  async request(
    store: StoreContext,
    guestId: string,
    via: ContactWay,
  ): Promise<void> {
    const { organizationId, storeId } = store;
    const seq = await this.transaction.run(async (tx) => {
      const group = await this.guests.findGroup(tx, organizationId, guestId);
      if (!group) throw notFound('GUEST_NOT_FOUND');
      const ids = groupIds(group);
      // 台帳の書き込みと同じ順（店 → 顧客）で取る。逆の順では、顧客を結び付ける処理と互いに待ち続ける
      await this.ledger.lockStore(tx, storeId);
      // 二度押し・別の端末で同時に受け付けても 1 件
      await this.guests.lock(tx, organizationId, ids);
      const known = await this.readOpen(tx, organizationId, ids);
      if (known.length > 0) return null;
      const receivedMs = Date.now();
      const payload: Payload = {
        code: CODE,
        guestId: group.root.id,
        via,
        receivedMs,
        dueMs: receivedMs + ERASE_DUE_DAYS * DAY,
      };
      await this.record(tx, store, 'guest.erase_requested', group.root.id);
      return this.writer.addInboxItem(tx, storeId, {
        id: randomUUID(),
        kind: 'correction',
        payload,
      });
    });
    if (seq !== null) this.writer.announce(storeId, seq);
  }

  async withdraw(store: StoreContext, guestId: string): Promise<void> {
    const { organizationId } = store;
    const changed = await this.transaction.run(async (tx) => {
      const group = await this.guests.findGroup(tx, organizationId, guestId);
      if (!group) throw notFound('GUEST_NOT_FOUND');
      const closed = await this.close(tx, organizationId, groupIds(group));
      if (closed.length > 0) {
        await this.record(tx, store, 'guest.erase_withdrawn', group.root.id);
      }
      return closed;
    });
    for (const [storeId, seq] of changed) this.writer.announce(storeId, seq);
  }

  /** 依頼を対応済みにする。確定したら、返した番号で `announce` を呼ぶこと */
  async close(
    tx: Tx,
    organizationId: string,
    guestIds: readonly string[],
  ): Promise<Announced[]> {
    const closed: Announced[] = [];
    for (const { id, store_id: storeId } of await this.readOpen(
      tx,
      organizationId,
      guestIds,
    )) {
      const seq = await this.writer.changeInboxItem(tx, storeId, id, () => ({
        status: 'done',
        handledMs: Date.now(),
      }));
      if (seq !== null) closed.push([storeId, seq]);
    }
    return closed;
  }

  private readOpen(
    tx: Tx,
    organizationId: string,
    guestIds: readonly string[],
  ): Promise<Open[]> {
    return tx.$queryRaw<Open[]>`
      SELECT i.id, i.store_id, i.payload FROM booking.inbox_items i
        JOIN business.stores s ON s.id = i.store_id AND s.organization_id = ${organizationId}::uuid
      WHERE i.status = 'open' AND i.kind = 'correction' AND i.payload->>'code' = ${CODE}
        AND i.payload->>'guestId' = ANY(${[...guestIds]}::text[])
      ORDER BY i.store_id, i.created_at`;
  }

  private record(
    tx: Tx,
    { organizationId, storeId }: StoreContext,
    action: string,
    guestId: string,
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId,
      storeId,
      action,
      targetType: 'guest',
      targetId: guestId,
    });
  }
}
