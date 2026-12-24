import { Injectable } from '@nestjs/common';
import type {
  SupportGrantInput,
  SupportGrantState,
} from '@shared/contracts/ops';
import {
  AuditService,
  BusinessTransaction,
  type StoreContext,
  type Tx,
} from '../../../core/business';

type Row = {
  store_id: string;
  granted_by: string;
  includes_guests: boolean;
  expires_at: Date;
};

/**
 * #2194 運営に、店舗の設定と予約の状況を見せる時間（画面の共有）。
 *
 * 【設計】
 * - 運営が自分で開始する方法は用意しない。始めるのも終えるのも店舗で、放置しても 60 分で必ず終わる
 *   （長さは DB の制約でも確かめている）。
 * - 店舗用の画面へ運営がログインする形にしない。店舗用の画面は予約とお客様の情報を端末に保存するため、
 *   共有を終えた後も運営の端末に残る。運営用には、見る項目だけを返す別の API を用意する。
 */
@Injectable()
export class SupportGrantsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  /** いま共有している店舗。終わりの近い順 */
  live(tx: Tx, storeId?: string): Promise<Row[]> {
    return tx.support_grants.findMany({
      where: {
        store_id: storeId,
        revoked_at: null,
        expires_at: { gt: new Date() },
      },
      orderBy: { expires_at: 'asc' },
      take: 100,
    });
  }

  async read(store: StoreContext): Promise<SupportGrantState> {
    const { db } = this.transaction;
    const [row] = await this.live(db, store.storeId);
    if (!row) return { grant: null };
    const member = await db.members.findFirst({
      where: {
        user_id: row.granted_by,
        organization_id: store.organizationId,
      },
      select: { display_name: true },
    });
    return {
      grant: {
        expiresMs: row.expires_at.getTime(),
        includesGuests: row.includes_guests,
        grantedByName: member?.display_name ?? null,
      },
    };
  }

  async start(
    store: StoreContext,
    userId: string,
    { minutes, includesGuests }: SupportGrantInput,
  ): Promise<SupportGrantState> {
    await this.transaction.run(async (tx) => {
      await this.revoke(tx, store.storeId);
      // 時刻は DB の時計でそろえる（60 分の上限を DB の制約が確かめるため）
      await tx.$executeRaw`
        INSERT INTO business.support_grants (store_id, granted_by, includes_guests, expires_at)
        VALUES (${store.storeId}::uuid, ${userId}::uuid, ${includesGuests}, now() + make_interval(mins => ${minutes}::int))`;
      await this.record(tx, store, 'support.view_shared', {
        minutes,
        includesGuests,
      });
    });
    return this.read(store);
  }

  async stop(store: StoreContext): Promise<void> {
    await this.transaction.run(async (tx) => {
      if ((await this.revoke(tx, store.storeId)) > 0)
        await this.record(tx, store, 'support.view_unshared', {});
    });
  }

  private async revoke(tx: Tx, storeId: string): Promise<number> {
    // 同時に 2 回開始しても、共有を 1 つにする
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`support:${storeId}`}, 0))`;
    const { count } = await tx.support_grants.updateMany({
      where: {
        store_id: storeId,
        revoked_at: null,
        expires_at: { gt: new Date() },
      },
      data: { revoked_at: new Date() },
    });
    return count;
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    detail: Record<string, number | boolean>,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'store',
      targetId: store.storeId,
      detail,
    });
}
