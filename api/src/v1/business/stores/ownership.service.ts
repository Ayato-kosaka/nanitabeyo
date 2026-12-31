import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type ActorContext,
  AuditService,
  conflict,
  type Tx,
} from '../../../core/business';
import { LedgerWriter, OutboxDispatcher } from '../../../core/ledger';
import { handOverAddedPosts } from '../../dish-media/store-media-writes';
import { claimReports } from '../content/claim-reports';
import type { InboxChange } from '../content/report-inbox';
import { lockRelatedPosts } from '../content/store-posts';
import { lockStores } from './store-lock';
import { StorePublisher } from './store-publisher';

/** 先に認められている側が返事をする期限。過ぎても自動では移さず、運営が決める */
const RESPOND_DAYS = 7;

/**
 * #2194 «この店の人だと確かめた» を店舗マスターへ反映する。電話・サイト・書類のどの道から来ても、ここを通る。
 *
 * 【設計】1 つの店を認められる事業者は 1 つだけ（DB の一意が最後に守る）。先に認められた事業者がいるときは
 * 自動で奪わない。前の店長が辞めた後に電話へ出ただけ、ということが起こるため。
 * grant と move は、運営者の交代で変えた受付箱を返す。確定した後に `announce` に渡す
 */
@Injectable()
export class OwnershipService {
  constructor(
    private readonly publisher: StorePublisher,
    private readonly audit: AuditService,
    private readonly ledger: LedgerWriter,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  async grant(
    tx: Tx,
    storeId: string,
    input: { method: string; actor: ActorContext; userId: string },
  ): Promise<InboxChange[]> {
    const { restaurantId, isDemo } = await this.publisher.readStore(
      tx,
      storeId,
    );
    if (!restaurantId || isDemo) throw conflict('STORE_NOT_LINKED');
    const current = await this.lockOwnership(tx, restaurantId, storeId);
    if (current?.id === storeId) return [];
    if (current && current.status !== 'closed') {
      await this.openDispute(tx, restaurantId, current.id, storeId);
      return [];
    }
    return this.transfer(tx, restaurantId, current?.id ?? null, storeId, input);
  }

  /**
   * grant・move のトランザクションが確定した後に、戻り値を渡して呼ぶ。待たせない。
   * 受付箱の変更を知らせ、下書きから登録した投稿のサムネイルを取得する
   */
  announce(changes: readonly InboxChange[]): void {
    for (const { storeId, seq } of changes) this.ledger.announce(storeId, seq);
    this.dispatcher.kick();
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
    storeId: string,
    input: { actor: ActorContext; userId: string },
  ): Promise<InboxChange[]> {
    const { restaurantId } = await this.publisher.readStore(tx, storeId);
    if (!restaurantId) throw conflict('STORE_NOT_LINKED');
    const current = await this.lockOwnership(tx, restaurantId, storeId);
    if (current?.id === storeId) return [];
    return this.transfer(tx, restaurantId, current?.id ?? null, storeId, {
      ...input,
      method: 'dispute',
    });
  }

  /**
   * 店舗マスターの運営者を決める処理を 1 件ずつ順に行い、現在の運営者を返す。
   *
   * 【設計】所有の鍵の後に、現在の運営者と新しい店舗の鍵を、ID の順に取る。店舗の状態は、鍵を取った後に読む。
   * 鍵を待つ間に、解約・再開・SNS や投稿の登録が完了する場合があるため
   */
  private async lockOwnership(
    tx: Tx,
    restaurantId: string,
    storeId: string,
  ): Promise<{ id: string; status: string } | null> {
    // 同じ店を 2 つの事業者が同時に確かめても、片方だけが認められるように順番に並べる
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('store-ownership:' || ${restaurantId}, 0))`;
    const findOperator = () =>
      tx.stores.findFirst({
        where: { restaurant_id: restaurantId, verification_status: 'verified' },
        select: { id: true, status: true },
      });
    const operator = await findOperator();
    await lockStores(tx, [storeId, ...(operator ? [operator.id] : [])]);
    return findOperator();
  }

  /**
   * 店舗マスターの運営者が決まる、または替わる、ただ 1 つの場所。lockOwnership の後に呼ぶ。
   *
   * 【設計】
   * - 2 つの店舗の投稿の鍵を、最初にまとめて取る。前の店舗の投稿を外した後に、新しい店舗の投稿の鍵を取ると、投稿の ID の
   *   順にならず、利用者の取り込みと互いに待ち合う。
   * - 誤り報告は、店舗の設定の行を変える前に引き継ぐ。受付箱を変えると、店舗ごとの番号の行（booking.store_sync）の鍵を
   *   取る。予約と設定の変更も、この鍵を最初に取るため、順序が違うと互いに待ち合う。
   * - 前の運営者の未処理の申請（店名・閉店など）は取り消す。承認すると、前の運営者の内容が反映されるため。
   */
  private async transfer(
    tx: Tx,
    restaurantId: string,
    fromStoreId: string | null,
    toStoreId: string,
    input: { method: string; actor: ActorContext; userId: string },
  ): Promise<InboxChange[]> {
    await lockRelatedPosts(tx, restaurantId, {
      storeIds: [toStoreId, ...(fromStoreId ? [fromStoreId] : [])],
    });
    const changes = await claimReports(
      tx,
      this.ledger,
      restaurantId,
      toStoreId,
      [],
    );
    if (fromStoreId) await this.revoke(tx, fromStoreId);
    await handOverAddedPosts(tx, restaurantId, toStoreId);
    await tx.store_change_requests.updateMany({
      where: {
        status: 'pending',
        store_id: { not: toStoreId },
        stores: { restaurant_id: restaurantId },
      },
      data: { status: 'withdrawn', updated_at: new Date() },
    });
    await this.verify(tx, toStoreId, input);
    return changes;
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
