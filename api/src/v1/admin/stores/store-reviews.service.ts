import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  ChangeRequestReview,
  DisputeReview,
  disputeDecisionInput,
  reviewDecisionInput,
  reviewListInput,
  ReviewStore,
  VerificationReview,
  WithdrawReason,
} from '@shared/contracts/stores';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
  unprocessable,
} from '../../../core/business';
import type { InboxChange } from '../../business/content/report-inbox';
import { ReportedChangesService } from '../../business/content/reported-changes.service';
import { DocumentFiles } from '../../business/stores/document-files';
import { OwnershipService } from '../../business/stores/ownership.service';
import {
  PageService,
  toChangeRequest,
} from '../../business/stores/page.service';
import { profileUserId } from '../../business/stores/store-actor';
import { lockOperator, lockStores } from '../../business/stores/store-lock';
import { StorePublisher } from '../../business/stores/store-publisher';
import { findOperatorNames } from '../operator-names';

type ListInput = z.output<typeof reviewListInput>;
type Decision = z.output<typeof reviewDecisionInput>;
type Approval = Extract<Decision, { decision: 'approve' }>;
type RequestRow = Prisma.store_change_requestsGetPayload<object>;
type NewRestaurant = {
  name: string;
  address: string;
  latitude?: number | null;
  longitude?: number | null;
};

const STORE_FOR_REVIEW = {
  id: true,
  display_name: true,
  restaurant_id: true,
  verification_status: true,
  organizations: { select: { name: true } },
  restaurants: {
    select: {
      name: true,
      address: true,
      restaurant_links: {
        where: { kind: 'phone' },
        select: { value: true, source: true },
      },
    },
  },
} satisfies Prisma.storesSelect;
type StoreRow = Prisma.storesGetPayload<{ select: typeof STORE_FOR_REVIEW }>;

/**
 * #2194 運営の審査。書類・番号の合ったお試しの電話・店名や住所の変更・同じ店の取り合いを、待っている順に見る。
 *
 * 承認したものは店舗向け API と同じ部品（OwnershipService・StorePublisher）で反映する。運営だけの近道を作ると、
 * 店が自分で確かめたときと違う状態の店ができる。
 */
@Injectable()
export class StoreReviewsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ownership: OwnershipService,
    private readonly publisher: StorePublisher,
    private readonly page: PageService,
    private readonly documents: DocumentFiles,
    private readonly audit: AuditService,
    private readonly reported: ReportedChangesService,
  ) {}

  // ---- 本人確認 ----

  async verifications(input: ListInput): Promise<VerificationReview[]> {
    const { db } = this.transaction;
    const isPending = input.status === 'pending';
    const rows = await db.store_verifications.findMany({
      where: isPending
        ? {
            status: 'pending',
            // 確認済みの店舗の書類は «登録者の重複» の判断材料。disputes() が両社の分をまとめて返す
            stores: { verification_status: { not: 'verified' } },
            // 店が番号を入れている途中のものは、まだ運営の番ではない
            OR: [
              { document_path: { not: null } },
              { evidence: { path: ['codePassed'], equals: true } },
            ],
          }
        : { reviewed_by: { not: null } },
      orderBy: isPending ? { created_at: 'asc' } : { reviewed_at: 'desc' },
      take: input.limit,
      include: { stores: { select: STORE_FOR_REVIEW } },
    });
    const storeIds = rows.map((row) => row.store_id);
    const [counts, taken] = await Promise.all([
      db.store_verifications.groupBy({
        by: ['store_id'],
        where: { store_id: { in: storeIds } },
        _count: { _all: true },
      }),
      db.stores.findMany({
        where: {
          verification_status: 'verified',
          id: { notIn: storeIds },
          restaurant_id: {
            in: rows.flatMap((row) => row.stores.restaurant_id ?? []),
          },
        },
        select: { restaurant_id: true },
      }),
    ]);
    const countOf = new Map(
      counts.map((item) => [item.store_id, item._count._all]),
    );
    const takenIds = new Set(taken.map((store) => store.restaurant_id));
    const operators = await findOperatorNames(
      db,
      rows.map((row) => row.reviewed_by),
    );
    return rows.map((row) => {
      const evidence = row.evidence as {
        codePassed?: boolean;
        websiteUrl?: string;
      };
      return {
        id: row.id,
        method: row.method,
        status: row.status as VerificationReview['status'],
        createdAt: row.created_at.toISOString(),
        reviewedAt: row.reviewed_at?.toISOString() ?? null,
        reviewedByName: operators.get(row.reviewed_by ?? '') ?? null,
        rejectCode: row.reject_code,
        store: toReviewStore(row.stores),
        hasDocument: row.document_path !== null,
        isCodePassed: evidence.codePassed === true,
        websiteUrl: evidence.websiteUrl ?? null,
        previousCount: (countOf.get(row.store_id) ?? 1) - 1,
        isTakenByOther: takenIds.has(row.stores.restaurant_id),
      };
    });
  }

  /** 書類を開く。だれがいつ見たかを残す */
  async openDocument(id: string): Promise<{ url: string }> {
    const row = await this.transaction.db.store_verifications.findUnique({
      where: { id },
      select: {
        document_path: true,
        store_id: true,
        stores: { select: { organization_id: true } },
      },
    });
    const url = row?.document_path
      ? await this.documents.open(row.document_path)
      : null;
    if (!row || !url) throw notFound('NOT_FOUND');
    await this.audit.record(this.transaction.db, {
      organizationId: row.stores.organization_id,
      storeId: row.store_id,
      action: 'store.document_opened',
      targetType: 'store_verification',
      targetId: id,
    });
    return { url };
  }

  async decideVerification(
    id: string,
    actor: ActorContext,
    input: Decision,
  ): Promise<void> {
    const userId = profileUserId(actor);
    const changes = await this.transaction.run(async (tx) => {
      const { count } = await tx.store_verifications.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: input.decision === 'approve' ? 'approved' : 'rejected',
          reviewed_by: userId,
          reviewed_at: new Date(),
          review_note: input.note,
          reject_code: input.decision === 'reject' ? input.rejectCode : null,
          updated_at: new Date(),
        },
      });
      if (count === 0) throw conflict('VERIFICATION_NOT_PENDING');
      const row = await tx.store_verifications.findUniqueOrThrow({
        where: { id },
        select: {
          method: true,
          store_id: true,
          stores: { select: { organization_id: true, restaurant_id: true } },
        },
      });
      if (input.decision === 'reject') {
        await this.markRejected(tx, row.store_id);
        await this.audit.record(tx, {
          organizationId: row.stores.organization_id,
          storeId: row.store_id,
          action: 'store.verification_rejected',
          targetType: 'store_verification',
          targetId: id,
          detail: { rejectCode: input.rejectCode },
        });
        return [];
      }
      // 店舗マスターに無い店は、«新しい店» の申請を認めるときに一緒に決まる
      if (!row.stores.restaurant_id) return [];
      return this.ownership.grant(tx, row.store_id, {
        method: row.method,
        actor,
        userId,
      });
    });
    this.ownership.announce(changes);
  }

  // ---- 店名・住所・閉店・新しい店 ----

  async changeRequests(input: ListInput): Promise<ChangeRequestReview[]> {
    const { db } = this.transaction;
    const isPending = input.status === 'pending';
    const rows = await db.store_change_requests.findMany({
      where: isPending
        ? { status: 'pending', kind: { not: 'transfer' } }
        : {
            OR: [{ reviewed_by: { not: null } }, { status: 'withdrawn' }],
            kind: { not: 'transfer' },
          },
      // 取り下げには reviewed_at が無い。処理と取り下げのどちらも、最後の更新になる
      orderBy: isPending ? { created_at: 'asc' } : { updated_at: 'desc' },
      take: input.limit,
      include: { stores: { select: STORE_FOR_REVIEW } },
    });
    const operators = await findOperatorNames(
      db,
      rows.map((row) => row.reviewed_by),
    );
    const withdrawReasons = await this.findWithdrawReasons(
      rows.filter((row) => row.status === 'withdrawn').map((row) => row.id),
    );
    return Promise.all(
      rows.map(async (row) => ({
        ...toChangeRequest(row),
        store: toReviewStore(row.stores),
        reviewedAt: row.reviewed_at?.toISOString() ?? null,
        reviewedByName: operators.get(row.reviewed_by ?? '') ?? null,
        withdrawn:
          row.status === 'withdrawn'
            ? {
                at: row.updated_at.toISOString(),
                reason: withdrawReasons.get(row.id) ?? null,
              }
            : null,
        similar:
          isPending && row.kind === 'new_restaurant'
            ? await this.findSimilar(row)
            : [],
      })),
    );
  }

  /**
   * 申請が取り下げになった理由。申請の行には理由が無いため、操作の履歴から判断する。
   * 店舗の取り消しは、申請ごとに履歴がある。運営者の交代は、申請の取り下げと、新しい運営者の認証の履歴を、
   * 1 つのトランザクションで残す（OwnershipService.transfer）。時刻が離れている場合は、理由なしとする
   */
  private async findWithdrawReasons(
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, WithdrawReason>> {
    if (ids.length === 0) return new Map();
    const rows = await this.transaction.db.$queryRaw<
      { id: string; reason: WithdrawReason }[]
    >`
      SELECT id, reason FROM (
        SELECT request.id, CASE
          WHEN EXISTS (SELECT 1 FROM business.audit_logs log
            WHERE log.store_id = request.store_id AND log.action = 'store.change_withdrawn'
              AND log.target_id = request.id::text) THEN 'by_store'
          WHEN EXISTS (SELECT 1 FROM business.stores asked
            JOIN business.stores next ON next.restaurant_id = asked.restaurant_id AND next.id <> asked.id
            JOIN business.audit_logs log ON log.store_id = next.id AND log.action = 'store.verified'
              AND log.created_at BETWEEN request.updated_at - interval '10 seconds' AND request.updated_at + interval '10 seconds'
            WHERE asked.id = request.store_id) THEN 'operator_changed' END AS reason
        FROM business.store_change_requests request WHERE request.id = ANY(${[...ids]}::uuid[])) withdrawn
      WHERE reason IS NOT NULL`;
    return new Map(rows.map((row) => [row.id, row.reason]));
  }

  async decideChange(
    id: string,
    actor: ActorContext,
    input: Decision,
  ): Promise<void> {
    const userId = profileUserId(actor);
    const changes = await this.transaction.run(async (tx) => {
      const request = await tx.store_change_requests.findUnique({
        where: { id },
        select: { store_id: true },
      });
      if (!request) throw conflict('VERIFICATION_NOT_PENDING');
      // 運営者の交代の処理も、申請の行を変える。同じ順（店舗の鍵 → 行）で取る
      await lockStores(tx, [request.store_id]);
      const { count } = await tx.store_change_requests.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: input.decision === 'approve' ? 'approved' : 'rejected',
          reviewed_by: userId,
          reviewed_at: new Date(),
          review_note: input.note,
          reject_code: input.decision === 'reject' ? input.rejectCode : null,
          updated_at: new Date(),
        },
      });
      if (count === 0) throw conflict('VERIFICATION_NOT_PENDING');
      const row = await tx.store_change_requests.findUniqueOrThrow({
        where: { id },
      });
      const store = await tx.stores.findUniqueOrThrow({
        where: { id: row.store_id },
        select: { organization_id: true, restaurant_id: true },
      });
      const changes: InboxChange[] = [];
      if (input.decision === 'approve') {
        changes.push(
          ...(await this.applyChange(
            tx,
            row,
            store.restaurant_id,
            actor,
            input,
          )),
        );
      } else if (row.kind === 'new_restaurant') {
        await this.markRejected(tx, row.store_id);
      }
      const seq = await this.reported.settle(
        tx,
        {
          storeId: row.store_id,
          organizationId: store.organization_id,
          personId: row.requested_by,
        },
        store.restaurant_id,
        row,
        { isApproved: input.decision === 'approve', operatorId: userId },
      );
      await this.audit.record(tx, {
        organizationId: store.organization_id,
        storeId: row.store_id,
        action:
          input.decision === 'approve'
            ? 'store.change_approved'
            : 'store.change_rejected',
        targetType: 'store_change_request',
        targetId: id,
        detail: { kind: row.kind },
      });
      if (seq !== null) changes.push({ storeId: row.store_id, seq });
      return changes;
    });
    this.ownership.announce(changes);
  }

  private async applyChange(
    tx: Tx,
    row: RequestRow,
    linkedTo: string | null,
    actor: ActorContext,
    input: Approval,
  ): Promise<InboxChange[]> {
    const after = row.after as Partial<NewRestaurant>;
    if (row.kind === 'new_restaurant') {
      const userId = profileUserId(actor);
      const created =
        input.restaurantId ??
        (await this.createRestaurant(tx, after as NewRestaurant, input));
      await tx.stores.update({
        where: { id: row.store_id },
        data: { restaurant_id: created, updated_at: new Date() },
        select: { id: true },
      });
      await this.page.moveDraftToProfile(tx, row.store_id, userId);
      await tx.store_verifications.updateMany({
        where: { store_id: row.store_id, status: 'pending' },
        data: {
          status: 'approved',
          reviewed_by: userId,
          reviewed_at: new Date(),
        },
      });
      return this.ownership.grant(tx, row.store_id, {
        method: 'new_restaurant',
        actor,
        userId,
      });
    }
    // 申請の後に運営者が替わっていれば拒否する。承認すると、前の運営者の内容で店名や閉店が変わるため。
    // 営業の再開の申請は閉店中に届くため、閉店中の店舗も受け付ける
    const { restaurantId } = await lockOperator(tx, row.store_id, linkedTo, {
      allowsClosed: true,
    });
    switch (row.kind) {
      case 'name':
        await tx.restaurants.update({
          where: { id: restaurantId },
          data: { name: after.name, name_language_code: 'ja' },
          select: { id: true },
        });
        await this.publisher.lockColumns(tx, restaurantId, ['name']);
        break;
      case 'location': {
        const latitude = input.latitude ?? after.latitude;
        const longitude = input.longitude ?? after.longitude;
        const hasPoint = latitude != null && longitude != null;
        await tx.restaurants.update({
          where: { id: restaurantId },
          data: {
            address: after.address,
            ...(hasPoint ? { latitude, longitude } : {}),
          },
          select: { id: true },
        });
        await this.publisher.lockColumns(
          tx,
          restaurantId,
          hasPoint ? ['address', 'location'] : ['address'],
        );
        break;
      }
      case 'closure':
      case 'reopening':
        await this.setClosed(
          tx,
          row.store_id,
          restaurantId,
          row.kind === 'closure',
        );
        break;
      default:
        throw new Error(`CHANGE_REQUEST_KIND:${row.kind}`);
    }
    await this.publisher.notifyChannels(tx, row.store_id);
    return [];
  }

  private async createRestaurant(
    tx: Tx,
    after: NewRestaurant,
    input: Approval,
  ): Promise<string> {
    const latitude = input.latitude ?? after.latitude;
    const longitude = input.longitude ?? after.longitude;
    // 場所の無い店は、地図にも近くの検索にも出ない
    if (latitude == null || longitude == null) {
      throw unprocessable('LOCATION_REQUIRED');
    }
    const id = randomUUID();
    await tx.restaurants.create({
      data: {
        id,
        google_place_id: `manual:${id}`,
        name: after.name,
        name_language_code: 'ja',
        address: after.address,
        country_code: 'JP',
        latitude,
        longitude,
        created_by_source: 'owner',
      },
      select: { id: true },
    });
    await this.publisher.lockColumns(tx, id, ['name', 'address', 'location']);
    return id;
  }

  /** 閉店した店は、新しい予約を受けない。もう受けた予約は店が 1 件ずつ連絡するので消さない */
  private async setClosed(
    tx: Tx,
    storeId: string,
    restaurantId: string,
    isClosed: boolean,
  ): Promise<void> {
    const closedAt = isClosed ? new Date() : null;
    await tx.$executeRaw`UPDATE restaurants SET closed_at = ${closedAt} WHERE id = ${restaurantId}::uuid`;
    await tx.stores.update({
      where: { id: storeId },
      data: {
        status: isClosed ? 'closed' : 'active',
        closed_at: closedAt,
        updated_at: new Date(),
      },
      select: { id: true },
    });
    if (isClosed) {
      await tx.store_settings.update({
        where: { store_id: storeId },
        data: { web_enabled: false, updated_at: new Date() },
        select: { store_id: true },
      });
    }
  }

  // ---- 同じ店の取り合い ----

  async disputes(input: ListInput): Promise<DisputeReview[]> {
    const isPending = input.status === 'pending';
    const rows = await this.transaction.db.store_ownership_disputes.findMany({
      where: { status: isPending ? 'open' : { not: 'open' } },
      orderBy: isPending ? { created_at: 'asc' } : { decided_at: 'desc' },
      take: input.limit,
      include: {
        restaurants: { select: { name: true } },
        stores_store_ownership_disputes_current_store_idTostores: {
          select: STORE_FOR_REVIEW,
        },
        stores_store_ownership_disputes_claimant_store_idTostores: {
          select: STORE_FOR_REVIEW,
        },
      },
    });
    const documents = await this.transaction.db.store_verifications.findMany({
      where: {
        store_id: {
          in: rows.flatMap((row) => [
            row.current_store_id,
            row.claimant_store_id,
          ]),
        },
        document_path: { not: null },
      },
      orderBy: { created_at: 'desc' },
      distinct: ['store_id'],
      select: { id: true, store_id: true },
    });
    const documentOf = new Map(documents.map((row) => [row.store_id, row.id]));
    const operators = await findOperatorNames(
      this.transaction.db,
      rows.map((row) => row.decided_by),
    );
    return rows.map((row) => ({
      id: row.id,
      currentDocumentId: documentOf.get(row.current_store_id) ?? null,
      claimantDocumentId: documentOf.get(row.claimant_store_id) ?? null,
      status: row.status as DisputeReview['status'],
      reviewedAt: row.decided_at?.toISOString() ?? null,
      reviewedByName: operators.get(row.decided_by ?? '') ?? null,
      restaurantName: row.restaurants.name,
      current: toReviewStore(
        row.stores_store_ownership_disputes_current_store_idTostores,
      ),
      claimant: toReviewStore(
        row.stores_store_ownership_disputes_claimant_store_idTostores,
      ),
      respondBy: row.respond_by.toISOString(),
      createdAt: row.created_at.toISOString(),
    }));
  }

  async decideDispute(
    id: string,
    actor: ActorContext,
    input: z.output<typeof disputeDecisionInput>,
  ): Promise<void> {
    const userId = profileUserId(actor);
    const changes = await this.transaction.run(async (tx) => {
      const isMoved = input.decision === 'move';
      const { count } = await tx.store_ownership_disputes.updateMany({
        where: { id, status: 'open' },
        data: {
          status: isMoved ? 'moved' : 'kept',
          decided_by: userId,
          decided_at: new Date(),
          note: input.note,
        },
      });
      if (count === 0) throw conflict('VERIFICATION_NOT_PENDING');
      const row = await tx.store_ownership_disputes.findUniqueOrThrow({
        where: { id },
        include: {
          stores_store_ownership_disputes_claimant_store_idTostores: {
            select: { organization_id: true },
          },
        },
      });
      for (const [storeId, isAccepted] of [
        [row.current_store_id, !isMoved],
        [row.claimant_store_id, isMoved],
      ] as const) {
        await tx.store_verifications.updateMany({
          where: { store_id: storeId, status: 'pending' },
          data: {
            status: isAccepted ? 'approved' : 'rejected',
            reject_code: isAccepted ? null : 'insufficient_evidence',
            reviewed_by: userId,
            reviewed_at: new Date(),
            updated_at: new Date(),
          },
        });
      }
      let changes: InboxChange[] = [];
      if (isMoved) {
        changes = await this.ownership.move(tx, row.claimant_store_id, {
          actor,
          userId,
        });
      } else {
        await this.markRejected(tx, row.claimant_store_id);
      }
      await this.audit.record(tx, {
        organizationId:
          row.stores_store_ownership_disputes_claimant_store_idTostores
            .organization_id,
        storeId: row.claimant_store_id,
        action: isMoved ? 'store.dispute_moved' : 'store.dispute_kept',
        targetType: 'store_ownership_dispute',
        targetId: id,
      });
      return changes;
    });
    this.ownership.announce(changes);
  }

  private async markRejected(tx: Tx, storeId: string): Promise<void> {
    await tx.stores.updateMany({
      where: { id: storeId, verification_status: { not: 'verified' } },
      data: { verification_status: 'rejected', updated_at: new Date() },
    });
  }

  /** 名前か電話が同じ、もうある店。同じ店を 2 つ作らないために見せる */
  private findSimilar(
    row: RequestRow,
  ): Promise<ChangeRequestReview['similar']> {
    const after = row.after as { name?: string; phone?: string };
    return this.transaction.db.$queryRaw<
      { id: string; name: string; address: string | null }[]
    >`
      SELECT m.id, m.name, m.address FROM restaurants m
      WHERE m.name ILIKE ${`${(after.name ?? '').replace(/[\\%_]/g, '\\$&')}%`}
        OR m.id IN (SELECT p.restaurant_id FROM restaurant_links p
          WHERE p.kind = 'phone' AND p.value = ${after.phone ?? ''})
      ORDER BY length(m.name), m.id LIMIT 5`;
  }
}

function toReviewStore(store: StoreRow): ReviewStore {
  return {
    id: store.id,
    name: store.display_name ?? store.restaurants?.name ?? '',
    organizationName: store.organizations.name,
    restaurantId: store.restaurant_id,
    restaurantName: store.restaurants?.name ?? null,
    restaurantAddress: store.restaurants?.address ?? null,
    restaurantPhones: store.restaurants?.restaurant_links ?? [],
    verificationStatus: store.verification_status,
  };
}
