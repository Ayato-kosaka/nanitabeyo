import { Injectable } from '@nestjs/common';
import type {
  newRestaurantInput,
  StoreCandidate,
  storeCandidatesInput,
} from '@shared/contracts/stores';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  badRequest,
  BusinessTransaction,
  conflict,
  type StoreContext,
} from '../../../core/business';
import { isSubstringIndexable } from '../../restaurants/restaurant-name-match-mode';
import { mergeDraftLinks } from './draft-links';
import { profileUserId } from './store-actor';
import { lockActiveStore } from './store-lock';
import { StorePublisher } from './store-publisher';
import { toE164 } from './store-values';

const LIMIT = 20;

/** #2194 店舗マスターから自分の店を探す・無い店を申請する。外の地図サービスは呼ばない */
@Injectable()
export class CandidatesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly publisher: StorePublisher,
    private readonly audit: AuditService,
  ) {}

  async search(
    query: z.output<typeof storeCandidatesInput>,
  ): Promise<StoreCandidate[]> {
    const phone = query.phone ? toE164(query.phone) : null;
    // 番号として読めないものは «見つからない» と同じ
    if (query.phone && !phone) return [];
    const found = phone
      ? Prisma.sql`SELECT m.* FROM restaurants m JOIN restaurant_links p ON p.restaurant_id = m.id
          WHERE p.kind = 'phone' AND p.value = ${phone} LIMIT 200`
      : Prisma.sql`SELECT m.* FROM restaurants m WHERE ${nameMatches(query.name!)} LIMIT 200`;
    const rows = await this.transaction.db.$queryRaw<
      {
        id: string;
        name: string;
        address: string | null;
        has_phone: boolean;
        is_verified: boolean;
      }[]
    >`
      SELECT m.id, m.name, m.address,
        EXISTS (SELECT 1 FROM restaurant_links p WHERE p.restaurant_id = m.id AND p.kind = 'phone'
          AND p.hidden_at IS NULL) AS has_phone,
        EXISTS (SELECT 1 FROM business.stores s WHERE s.restaurant_id = m.id
          AND s.verification_status = 'verified') AS is_verified
      FROM (${found}) m
      ORDER BY length(m.name), m.name, m.id
      LIMIT ${LIMIT}`;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      address: row.address,
      hasPhone: row.has_phone,
      isVerifiedByOther: row.is_verified,
    }));
  }

  /** 店舗マスターに無い店。運営が確かめて作るまで、店の中の準備だけを進められる */
  async requestNew(
    store: StoreContext,
    actor: ActorContext,
    input: z.output<typeof newRestaurantInput>,
  ): Promise<void> {
    const phone = toE164(input.phone);
    if (!phone) {
      throw badRequest('VALIDATION_ERROR', undefined, {
        issues: [{ path: 'phone', code: 'custom', message: 'invalid_phone' }],
      });
    }
    await this.transaction.run(async (tx) => {
      await lockActiveStore(tx, store.storeId);
      const row = await this.publisher.readStore(tx, store.storeId);
      if (row.restaurantId || row.isDemo) throw conflict('ALREADY_EXISTS');
      const { note, website, ...after } = input;
      const pending = await tx.store_change_requests.count({
        where: {
          store_id: store.storeId,
          kind: 'new_restaurant',
          status: 'pending',
        },
      });
      if (pending > 0) throw conflict('CHANGE_REQUEST_PENDING');
      const created = await tx.store_change_requests.create({
        data: {
          store_id: store.storeId,
          kind: 'new_restaurant',
          after: { ...after, phone, website: website ?? null },
          reason: note,
          requested_by: profileUserId(actor),
        },
        select: { id: true },
      });
      await tx.stores.update({
        where: { id: store.storeId },
        data: {
          display_name: input.name,
          verification_status: 'pending',
          updated_at: new Date(),
        },
        select: { id: true },
      });
      await mergeDraftLinks(tx, store.storeId, {
        phone,
        website: website ?? null,
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.new_restaurant_requested',
        targetType: 'store_change_request',
        targetId: created.id,
      });
    });
  }
}

/** 2 文字以下の中間一致は索引が効かず全件を読むので、頭からの一致にする */
function nameMatches(name: string): Prisma.Sql {
  const escaped = name.replace(/[\\%_]/g, '\\$&');
  return isSubstringIndexable(name)
    ? Prisma.sql`m.name ILIKE ${`%${escaped}%`}`
    : Prisma.sql`m.name ILIKE ${`${escaped}%`}`;
}
