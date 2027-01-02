import { Injectable } from '@nestjs/common';
import {
  CLOSING_GRACE_DAYS,
  type ClosedOrganization,
  type closeOrganizationInput,
  type ClosingStatus,
} from '@shared/contracts/company';
import { PERSONAL_CHANGE_KEYS } from '@shared/domain/ledger/types';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessContextService,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { OutboxDispatcher } from '../../../core/ledger';
import { ERASED_NAME } from '../guests/guest-eraser.service';
import { lockPeople } from '../identity/people-access';
import { mergeDraftLinks } from '../stores/draft-links';
import { lockStores } from '../stores/store-lock';
import { type DraftHours, StorePublisher } from '../stores/store-publisher';

const DAY_MS = 86_400_000;
const PURGE_BATCH = 5;

/**
 * #2194 解約と、猶予の間の再開、猶予が過ぎたあとの削除。
 *
 * 【設計】
 * - これからの予約が 1 件でも残っていれば断る。解約した瞬間に台帳が見えなくなり、来店したお客様を迎えられない。
 * - 解約で消すものは、その場では何も無い。CLOSING_GRACE_DAYS のあいだは書き出しと再開ができ、過ぎたらお客様の情報を消す。
 *   予約の日時・人数・請求・操作の履歴は、会社の売上の記録として残す（だれのものかは分からなくなる）。
 * - 店舗マスター（一般向けの店舗のページ）の行は消さない。店舗が入れた値だけを取り下げ、元の公開情報に戻す。
 */
@Injectable()
export class ClosingService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
    private readonly publisher: StorePublisher,
    private readonly audit: AuditService,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  async status(organizationId: string): Promise<ClosingStatus> {
    const { db } = this.transaction;
    const [stores, accounts] = await Promise.all([
      this.upcoming(db, organizationId),
      db.accounts.count({ where: { organization_id: organizationId } }),
    ]);
    return { stores, hasPayoutAccount: accounts > 0 };
  }

  private async upcoming(
    tx: Tx,
    organizationId: string,
  ): Promise<ClosingStatus['stores'][number][]> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        name: string;
        status: string;
        upcoming: number;
        last_date: string | null;
      }[]
    >`
      SELECT s.id, COALESCE(s.display_name, rest.name, '') AS name, s.status, count(b.id)::int AS upcoming,
        to_char(max(b.service_date), 'YYYY-MM-DD') AS last_date
      FROM business.stores s
        LEFT JOIN restaurants rest ON rest.id = s.restaurant_id
        LEFT JOIN booking.reservations b ON b.store_id = s.id AND b.end_at > now()
          AND b.status IN ('hold', 'requested', 'confirmed', 'seated')
      WHERE s.organization_id = ${organizationId}::uuid AND NOT s.is_demo
      GROUP BY s.id, rest.name ORDER BY s.created_at, s.id`;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      upcomingCount: row.upcoming,
      lastServiceDate: row.last_date,
    }));
  }

  async close(
    organizationId: string,
    input: z.output<typeof closeOrganizationInput>,
  ): Promise<void> {
    const now = new Date();
    await this.transaction.run(
      async (tx) => {
        await lockPeople(tx, organizationId);
        const organization = await tx.organizations.findUniqueOrThrow({
          where: { id: organizationId },
          select: { name: true },
        });
        if (nameKey(organization.name) !== nameKey(input.confirmName)) {
          throw unprocessable('ORGANIZATION_NAME_MISMATCH');
        }
        await this.lockAllStores(tx, organizationId);
        // 先に受付を止める。止める前に数えると、数えた直後のネット予約が残る
        const stores = await tx.stores.findMany({
          where: { organization_id: organizationId, status: { not: 'closed' } },
          orderBy: { id: 'asc' },
          select: { id: true },
        });
        for (const { id } of stores) await this.closeStore(tx, id, now);
        const upcoming = await this.upcoming(tx, organizationId);
        const count = upcoming.reduce((sum, row) => sum + row.upcomingCount, 0);
        if (count > 0) {
          throw conflict('RESERVATIONS_AFFECTED', undefined, { count });
        }
        await tx.organizations.update({
          where: { id: organizationId },
          data: {
            status: 'closed',
            closed_at: now,
            close_reason:
              [input.reason, input.note].filter(Boolean).join(': ') || null,
            purge_after: new Date(now.getTime() + CLOSING_GRACE_DAYS * DAY_MS),
            updated_at: now,
            lock_no: { increment: 1 },
          },
          select: { id: true },
        });
        await tx.owner_transfers.updateMany({
          where: {
            organization_id: organizationId,
            status: { in: ['requested', 'accepted'] },
          },
          data: { status: 'cancelled' },
        });
        await tx.subscriptions.updateMany({
          where: {
            organization_id: organizationId,
            status: { not: 'cancelled' },
          },
          data: { cancel_at: now, updated_at: now },
        });
        await this.audit.record(tx, {
          organizationId,
          action: 'organization.closed',
          targetType: 'organization',
          targetId: organizationId,
          detail: { storeCount: stores.length },
        });
      },
      { timeoutMs: 30_000 },
    );
  }

  /**
   * 会社の全店舗の鍵を、最初にまとめて取る。1 店舗ずつ取ると、前の店舗の投稿の鍵を持ったまま次の店舗を待つことになり、
   * 店舗の操作と互いに待ち合う。店舗の状態（閉店・運営者）は、この後に読む
   */
  private async lockAllStores(tx: Tx, organizationId: string): Promise<void> {
    const stores = await tx.stores.findMany({
      where: { organization_id: organizationId },
      select: { id: true },
    });
    await lockStores(
      tx,
      stores.map((store) => store.id),
    );
  }

  /**
   * 店舗が入れた営業時間・連絡先・SNS・投稿は、下書きに保存してから取り下げる。再開したときに、入れ直さなくてよいように。
   * SNS と投稿は、withdrawAll が下書きに移す
   */
  private async closeStore(tx: Tx, storeId: string, now: Date): Promise<void> {
    const store = await this.publisher.readStore(tx, storeId);
    const settings = await tx.store_settings.updateMany({
      where: { store_id: storeId },
      data: { web_enabled: false, updated_at: now, lock_no: { increment: 1 } },
    });
    if (settings.count === 0) return;
    if (store.isVerified && store.restaurantId) {
      const [{ week, source }, contact, profile] = await Promise.all([
        this.publisher.readWeek(tx, store),
        this.publisher.readContact(tx, store),
        tx.restaurant_profiles.findUnique({
          where: {
            restaurant_id_owner_store_id: {
              restaurant_id: store.restaurantId,
              owner_store_id: storeId,
            },
          },
          select: {
            last_order_food_minutes: true,
            last_order_drink_minutes: true,
          },
        }),
      ]);
      const hours: DraftHours | null =
        source === 'owner'
          ? {
              week,
              lastOrderFoodMinutes: profile?.last_order_food_minutes ?? null,
              lastOrderDrinkMinutes: profile?.last_order_drink_minutes ?? null,
            }
          : null;
      await tx.stores.update({
        where: { id: storeId },
        data: { draft_opening_hours: hours ?? Prisma.DbNull },
        select: { id: true },
      });
      await mergeDraftLinks(tx, storeId, contact);
      await this.publisher.withdrawAll(tx, store);
    }
    await tx.stores.update({
      where: { id: storeId },
      data: { status: 'closed', closed_at: now, updated_at: now },
      select: { id: true },
    });
    await this.publisher.notifyChannels(tx, storeId);
  }

  // ---- 解約したあと。会社の API は利用できないため、オーナーだったことをここで確認する ----

  async listClosed(userId: string): Promise<ClosedOrganization[]> {
    const rows = await this.transaction.db.organizations.findMany({
      where: { ...inGrace(), members: { some: ownedBy(userId) } },
      orderBy: { closed_at: 'desc' },
      select: {
        id: true,
        name: true,
        closed_at: true,
        purge_after: true,
        _count: { select: { stores: { where: { is_demo: false } } } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      closedAt: row.closed_at!.toISOString(),
      purgeAfter: row.purge_after!.toISOString(),
      storeCount: row._count.stores,
    }));
  }

  async assertClosedOwner(
    userId: string,
    organizationId: string,
  ): Promise<{ memberId: string; name: string }> {
    const member = await this.transaction.db.members.findFirst({
      where: {
        ...ownedBy(userId),
        organization_id: organizationId,
        organizations: inGrace(),
      },
      select: { id: true, display_name: true },
    });
    if (!member) throw notFound('ORGANIZATION_NOT_FOUND');
    return { memberId: member.id, name: member.display_name };
  }

  /** 利用の再開。ネット予約は止めたまま戻す（営業の状況を確かめてから、店舗が自分で始める） */
  async restore(userId: string, organizationId: string): Promise<void> {
    const { memberId, name } = await this.assertClosedOwner(
      userId,
      organizationId,
    );
    await this.context.runAs({ kind: 'member', userId, memberId, name }, () =>
      this.transaction.run(
        async (tx) => {
          await lockPeople(tx, organizationId);
          const organization = await tx.organizations.findFirst({
            where: { id: organizationId, ...inGrace() },
            select: { closed_at: true },
          });
          if (!organization) throw notFound('ORGANIZATION_NOT_FOUND');
          await tx.organizations.update({
            where: { id: organizationId },
            data: {
              status: 'active',
              closed_at: null,
              close_reason: null,
              purge_after: null,
              updated_at: new Date(),
              lock_no: { increment: 1 },
            },
            select: { id: true },
          });
          await tx.subscriptions.updateMany({
            where: {
              organization_id: organizationId,
              status: { not: 'cancelled' },
            },
            data: { cancel_at: null, updated_at: new Date() },
          });
          await this.lockAllStores(tx, organizationId);
          // 前から閉店していた店舗は、閉店のまま
          const stores = await tx.stores.findMany({
            where: {
              organization_id: organizationId,
              status: 'closed',
              closed_at: organization.closed_at,
            },
            orderBy: { id: 'asc' },
            select: {
              id: true,
              restaurant_id: true,
              verification_status: true,
            },
          });
          const hidden = await this.hiddenPages(
            tx,
            stores.map(({ id }) => id),
          );
          for (const store of stores) {
            // 先に営業中へ戻す。閉店中の店舗では、publishAll は何もしない
            await tx.stores.update({
              where: { id: store.id },
              data: {
                status: 'active',
                closed_at: null,
                updated_at: new Date(),
              },
              select: { id: true },
            });
            if (store.verification_status === 'verified' && store.restaurant_id)
              await this.publisher.publishAll(tx, store.id, userId, {
                isPublished: !hidden.has(store.id),
              });
          }
          await this.audit.record(tx, {
            organizationId,
            action: 'organization.restored',
            targetType: 'organization',
            targetId: organizationId,
            detail: { storeCount: stores.length },
          });
        },
        { timeoutMs: 30_000 },
      ),
    );
    // 下書きから登録した投稿の、サムネイルを取得する
    this.dispatcher.kick();
  }

  /**
   * #2401 解約の前に、店舗が自分で非公開にしていた店舗ページ。解約の処理はすべてのページを非公開にするため、
   * 公開の状態の列からは区別できない。公開・非公開の操作と運営者の確認は必ず履歴に残るので、その最後の 1 件で判断する
   */
  private async hiddenPages(
    tx: Tx,
    storeIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    const rows = await tx.audit_logs.findMany({
      where: {
        store_id: { in: [...storeIds] },
        action: {
          in: [
            'store.page_published',
            'store.page_hidden',
            'store.verified',
            // 開始の設定の «公開する»
            'store.published',
          ],
        },
      },
      orderBy: { id: 'desc' },
      distinct: ['store_id'],
      select: { store_id: true, action: true },
    });
    return new Set(
      rows.flatMap(({ store_id, action }) =>
        store_id && action === 'store.page_hidden' ? [store_id] : [],
      ),
    );
  }

  // ---- 猶予が過ぎたあと ----

  /** 1 日 1 回。1 社ずつ確定し、途中で止まっても次の回に続きから行う */
  async purgeDue(now = new Date()): Promise<{ purged: number }> {
    const due = await this.transaction.db.organizations.findMany({
      where: { status: 'closed', purge_after: { lte: now } },
      orderBy: { purge_after: 'asc' },
      take: PURGE_BATCH,
      select: { id: true },
    });
    for (const { id } of due) {
      await this.context.runAs({ kind: 'system', job: 'closing' }, () =>
        this.transaction.run((tx) => this.purge(tx, id, now), {
          timeoutMs: 120_000,
        }),
      );
    }
    return { purged: due.length };
  }

  /**
   * お客様の情報を、写しのある所すべてから消す。消す場所は guests/guest-eraser.service.ts と同じ
   * （あちらは 1 人、こちらは会社の全員）。足したら両方へ足す。
   */
  private async purge(
    tx: Tx,
    organizationId: string,
    now: Date,
  ): Promise<void> {
    const { count } = await tx.organizations.updateMany({
      where: {
        id: organizationId,
        status: 'closed',
        purge_after: { lte: now },
      },
      data: { purge_after: null, updated_at: now },
    });
    if (count === 0) return;
    const stores = Prisma.sql`(SELECT s.id FROM business.stores s WHERE s.organization_id = ${organizationId}::uuid)`;
    const personal = [...PERSONAL_CHANGE_KEYS];
    await tx.$executeRaw`
      UPDATE booking.guests SET user_id = NULL, name = ${ERASED_NAME}, name_kana = NULL, company = NULL,
        phone_e164 = NULL, email = NULL, birthday = NULL, allergies = '{}', preferences = NULL, note = NULL,
        tags = '{}', blocked_reason = NULL, is_blocked = false, is_vip = false, marketing_opt_in = false,
        anonymized_at = ${now}, updated_at = ${now}, lock_no = lock_no + 1
      WHERE organization_id = ${organizationId}::uuid AND anonymized_at IS NULL`;
    await tx.$executeRaw`
      UPDATE booking.reservations SET guest_name = NULL, guest_phone_e164 = NULL, guest_email = NULL,
        guest_request = NULL, allergies = '{}', occasion = NULL, staff_note = NULL, answers = '{}',
        cancel_reason = NULL, manage_token_hash = NULL, updated_at = ${now}, lock_no = lock_no + 1
      WHERE store_id IN ${stores}`;
    await tx.$executeRaw`
      UPDATE booking.reservation_events SET changes = changes - ${personal}::text[]
      WHERE reservation_id IN (SELECT b.id FROM booking.reservations b WHERE b.store_id IN ${stores})
        AND changes ?| ${personal}::text[]`;
    await tx.$executeRaw`
      UPDATE booking.messages SET recipient_masked = NULL, subject = NULL, body = NULL WHERE store_id IN ${stores}`;
    await tx.$executeRaw`
      UPDATE booking.waitlist SET guest_name = ${ERASED_NAME}, guest_phone_e164 = NULL, guest_email = NULL,
        token_hash = NULL, updated_at = ${now}
      WHERE store_id IN ${stores}`;
    await tx.$executeRaw`
      UPDATE booking.import_rows SET record = NULL, applied = NULL, previous = NULL
      WHERE job_id IN (SELECT j.id FROM booking.import_jobs j WHERE j.store_id IN ${stores})`;
    await tx.$executeRaw`
      UPDATE booking.inbound_events SET payload = payload - 'guest' - 'request'
      WHERE connection_id IN (SELECT c.id FROM booking.channel_connections c WHERE c.store_id IN ${stores})`;
    const calls = Prisma.sql`(SELECT v.id FROM voice.calls v WHERE v.store_id IN ${stores})`;
    await tx.$executeRaw`DELETE FROM voice.turns WHERE call_id IN ${calls}`;
    await tx.$executeRaw`DELETE FROM voice.tool_calls WHERE call_id IN ${calls}`;
    await tx.$executeRaw`DELETE FROM voice.readbacks WHERE call_id IN ${calls}`;
    // 録音のファイルは DB の外にある。期限を今にして、通話の片付けに消させる
    await tx.$executeRaw`
      UPDATE voice.calls SET session = NULL, summary = NULL, caller_e164 = NULL, rating_note = NULL, purge_after = ${now}
      WHERE store_id IN ${stores} AND purged_at IS NULL`;
    await tx.$executeRaw`
      DELETE FROM business.alert_recipients WHERE organization_id = ${organizationId}::uuid`;
    await this.audit.record(tx, {
      organizationId,
      action: 'organization.purged',
      targetType: 'organization',
      targetId: organizationId,
    });
  }
}

const inGrace = () => ({ status: 'closed', purge_after: { gt: new Date() } });
const ownedBy = (userId: string) => ({
  user_id: userId,
  status: 'active',
  member_roles: { some: { role: 'owner' } },
});
const nameKey = (name: string) =>
  name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
