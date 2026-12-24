import { randomInt, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type EntryLink,
  type entryLinkInput,
  type entryLinkUpdateInput,
  slugInput,
  type StoreLinks,
} from '@shared/contracts/stores';
import type { z } from 'zod';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';

/** 紙に刷って手で打つこともある。見間違える字（0/o・1/l）を使わない */
const CODE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
const newCode = () =>
  Array.from(
    { length: 8 },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join('');

/** #2194 予約ページの住所（slug）と、経路ごとのリンク */
@Injectable()
export class LinksService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async read(store: StoreContext): Promise<StoreLinks> {
    const { db } = this.transaction;
    const [row, links] = await Promise.all([
      db.stores.findUniqueOrThrow({
        where: { id: store.storeId },
        select: {
          slug: true,
          display_name: true,
          store_settings: { select: { web_enabled: true } },
          restaurants: { select: { name: true } },
          restaurant_id: true,
        },
      }),
      db.entry_links.findMany({
        where: { store_id: store.storeId },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        include: { _count: { select: { reservations: true } } },
      }),
    ]);
    return {
      slug: row.slug,
      suggestedSlug: suggestSlug(
        [row.display_name, row.restaurants?.name],
        store.storeId,
      ),
      isPublished: store.isVerified && !!row.store_settings?.web_enabled,
      restaurantId: row.restaurant_id,
      links: links.map((link) => ({
        id: link.id,
        code: link.code,
        name: link.name,
        isActive: link.is_active,
        reservationCount: link._count.reservations,
      })),
    };
  }

  /** 前の住所は開かなくなる。重なりは DB の一意が断る（SLUG_TAKEN） */
  async saveSlug(store: StoreContext, slug: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      await tx.stores.update({
        where: { id: store.storeId },
        data: { slug, updated_at: new Date() },
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.slug_changed',
        targetType: 'store',
        targetId: store.storeId,
        detail: { slug },
      });
    });
  }

  async addLink(
    store: StoreContext,
    input: z.output<typeof entryLinkInput>,
  ): Promise<EntryLink> {
    const id = input.id ?? randomUUID();
    const row = await this.transaction.run(async (tx) => {
      // 同じ ID の送り直しは 1 回目のまま。同時に届いても、先に入ったほうを返す
      const { count } = await tx.entry_links.createMany({
        data: {
          id,
          store_id: store.storeId,
          code: newCode(),
          name: input.name,
        },
        skipDuplicates: true,
      });
      const saved = await tx.entry_links.findFirst({
        where: { id, store_id: store.storeId },
      });
      if (!saved) throw conflict('ALREADY_EXISTS');
      if (count === 0) return saved;
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.entry_link_created',
        targetType: 'entry_link',
        targetId: id,
      });
      return saved;
    });
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      isActive: row.is_active,
      reservationCount: 0,
    };
  }

  async updateLink(
    store: StoreContext,
    id: string,
    input: z.output<typeof entryLinkUpdateInput>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.entry_links.updateMany({
        where: { id, store_id: store.storeId },
        data: { name: input.name, is_active: input.isActive },
      });
      if (count === 0) throw notFound('REFERENCE_NOT_FOUND');
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.entry_link_changed',
        targetType: 'entry_link',
        targetId: id,
        detail:
          input.isActive === undefined ? {} : { isActive: input.isActive },
      });
    });
  }
}

/**
 * #2194 【設計】公開した直後に、案内できる URL と QR コードがある状態にする。
 * URL が無いまま公開すると、店舗は «公開したのに案内できるものが無い» 画面で終わる
 */
export async function assignSlug(tx: Tx, storeId: string): Promise<void> {
  const row = await tx.stores.findUniqueOrThrow({
    where: { id: storeId },
    select: {
      slug: true,
      display_name: true,
      restaurants: { select: { name: true } },
    },
  });
  if (row.slug !== null) return;
  const wanted = suggestSlug(
    [row.display_name, row.restaurants?.name],
    storeId,
  );
  const isTaken =
    (await tx.stores.count({ where: { slug: { equals: wanted } } })) > 0;
  await tx.stores.update({
    where: { id: storeId },
    data: { slug: isTaken ? suggestSlug([], storeId) : wanted },
    select: { id: true },
  });
}

/** 英字の店名ならそのまま、日本語の店名なら «shop-» と短い文字列。どちらも画面で変更できる */
export function suggestSlug(
  names: readonly (string | null | undefined)[],
  storeId: string,
): string {
  for (const name of names) {
    const slug = (name ?? '')
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '');
    // «BAR 2 丁目» が «bar-2» になるような短すぎる候補は、別の店と重なりやすい
    if (slug.length >= 5 && slugInput.safeParse({ slug }).success) return slug;
  }
  return `shop-${storeId.replace(/-/g, '').slice(-8)}`;
}
