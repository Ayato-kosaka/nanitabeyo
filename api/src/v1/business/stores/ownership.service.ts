import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type ActorContext,
  AuditService,
  conflict,
  type Tx,
} from '../../../core/business';
import { StorePublisher } from './store-publisher';

/** 先に認められている側が返事をする期限。過ぎても自動では移さず、運営が決める */
const RESPOND_DAYS = 7;

/**
 * #2194 «この店の人だと確かめた» を店舗マスターへ反映する。電話・サイト・書類のどの道から来ても、ここを通る。
 *
 * 【設計】1 つの店を認められる事業者は 1 つだけ（DB の一意が最後に守る）。先に認められた事業者がいるときは
 * 自動で奪わない。前の店長が辞めた後に電話へ出ただけ、ということが起こるため。
 */
@Injectable()
export class OwnershipService {
  constructor(
    private readonly publisher: StorePublisher,
    private readonly audit: AuditService,
  ) {}

  async grant(
    tx: Tx,
    storeId: string,
    input: { method: string; actor: ActorContext; userId: string },
  ): Promise<'verified' | 'disputed'> {
    const store = await this.publisher.readStore(tx, storeId);
    const { restaurantId } = store;
    if (!restaurantId || store.isDemo) throw conflict('STORE_NOT_LINKED');
    if (store.isVerified) return 'verified';
    await this.lockRestaurant(tx, restaurantId);
    const current = await tx.stores.findFirst({
      where: {
        restaurant_id: restaurantId,
        verification_status: 'verified',
        id: { not: storeId },
      },
      select: { id: true, status: true },
    });
    if (current && current.status !== 'closed') {
      await this.openDispute(tx, restaurantId, current.id, storeId);
      return 'disputed';
    }
    if (current) await this.revoke(tx, current.id);
    await this.verify(tx, storeId, input);
    return 'verified';
  }

  /** 確認済みの店舗に対して、別の会社から出ている登録の申請 */
  openDisputeOf(
    tx: Tx,
    storeId: string,
  ): Promise<{ respond_by: Date; created_at: Date } | null> {
    return tx.store_ownership_disputes.findFirst({
      where: { current_store_id: storeId, status: 'open' },
      select: { respond_by: true, created_at: true },
    });
  }

  /** 運営が名乗り出た側を認めた。前の持ち主の値を下げてから、新しい持ち主の値を出す */
  async move(
    tx: Tx,
    fromStoreId: string,
    toStoreId: string,
    input: { actor: ActorContext; userId: string },
  ): Promise<void> {
    const store = await this.publisher.readStore(tx, toStoreId);
    if (!store.restaurantId) throw conflict('STORE_NOT_LINKED');
    await this.lockRestaurant(tx, store.restaurantId);
    await this.revoke(tx, fromStoreId);
    await this.verify(tx, toStoreId, { ...input, method: 'dispute' });
  }

  /** 同じ店を 2 つの事業者が同時に確かめても、片方だけが認められるように順番に並べる */
  private async lockRestaurant(tx: Tx, restaurantId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('store-ownership:' || ${restaurantId}, 0))`;
  }

  private async verify(
    tx: Tx,
    storeId: string,
    input: { method: string; actor: ActorContext; userId: string },
  ): Promise<void> {
    const row = await tx.stores.update({
      where: { id: storeId },
      data: {
        verification_status: 'verified',
        verified_at: new Date(),
        updated_at: new Date(),
      },
      select: { organization_id: true },
    });
    await this.publisher.publishAll(tx, storeId, input.userId);
    await this.audit.record(
      tx,
      {
        organizationId: row.organization_id,
        storeId,
        action: 'store.verified',
        targetType: 'store',
        targetId: storeId,
        detail: { method: input.method },
      },
      input.actor,
    );
  }

  private async revoke(tx: Tx, storeId: string): Promise<void> {
    const store = await this.publisher.readStore(tx, storeId);
    await this.publisher.withdrawAll(tx, store);
    await tx.stores.update({
      where: { id: storeId },
      data: {
        verification_status: 'rejected',
        verified_at: null,
        updated_at: new Date(),
      },
      select: { id: true },
    });
    // 店のページと予約の入口が別の事業者のものになるので、前の店ではもう受けない
    await tx.store_settings.update({
      where: { store_id: storeId },
      data: { web_enabled: false, updated_at: new Date() },
      select: { store_id: true },
    });
    await this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId,
      action: 'store.verification_revoked',
      targetType: 'store',
      targetId: storeId,
    });
  }

  private async openDispute(
    tx: Tx,
    restaurantId: string,
    currentStoreId: string,
    claimantStoreId: string,
  ): Promise<void> {
    const open = await tx.store_ownership_disputes.findFirst({
      where: { restaurant_id: restaurantId, status: 'open' },
      select: { claimant_store_id: true },
    });
    if (open?.claimant_store_id === claimantStoreId) return;
    // 名乗り出た店が 3 つ目のとき。前の件が決まるまで待ってもらう
    if (open) throw conflict('OWNERSHIP_IN_DISPUTE');
    await tx.store_ownership_disputes.create({
      data: {
        id: randomUUID(),
        restaurant_id: restaurantId,
        current_store_id: currentStoreId,
        claimant_store_id: claimantStoreId,
        respond_by: new Date(Date.now() + RESPOND_DAYS * 86_400_000),
      },
      select: { id: true },
    });
    await tx.stores.update({
      where: { id: claimantStoreId },
      data: { verification_status: 'pending', updated_at: new Date() },
      select: { id: true },
    });
  }
}
