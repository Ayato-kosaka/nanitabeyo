import { Injectable } from '@nestjs/common';
import type {
  Amenity,
  ChangeRequest,
  changeRequestInput,
  ChangeRequestKind,
  linkVisibilityInput,
  PageBasic,
  pageBasicInput,
  PageItem,
  PaymentMethod,
  slotVisibilityInput,
  StorePage,
} from '@shared/contracts/stores';
import type { ServingSlot } from '@shared/domain/menu';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  badRequest,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { mergeDraftLinks, removeDraftLinks } from './draft-links';
import { profileUserId } from './store-actor';
import { lockActiveStore, lockOperator } from './store-lock';
import {
  LOCKED_COLUMNS,
  type LockedField,
  StorePublisher,
  type StoreRow,
} from './store-publisher';
import { toE164, toValueSource } from './store-values';

type BasicInput = z.output<typeof pageBasicInput>;
type ChangeInput = z.output<typeof changeRequestInput>;
type ProfileRow = Prisma.restaurant_profilesGetPayload<object>;

const EMPTY_BASIC: PageBasic = {
  lockNo: 0,
  displayName: null,
  nameKana: null,
  shortName: null,
  nameEn: null,
  headline: null,
  description: null,
  accessNote: null,
  phone: null,
  website: null,
  paymentMethods: [],
  amenities: [],
  hasPrivateRoom: null,
  canPrivateHire: null,
  hasParking: null,
  welcomesChildren: null,
  smoking: null,
  budgetLunchAmount: null,
  budgetDinnerAmount: null,
};

/** #2194 店ページの中身と、店が直接は直せない項目（店名・住所・閉店）の申請 */
@Injectable()
export class PageService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly publisher: StorePublisher,
    private readonly audit: AuditService,
  ) {}

  async read(store: StoreContext): Promise<StorePage> {
    const { db } = this.transaction;
    const row = await this.publisher.readStore(db, store.storeId);
    const [basic, links, requests, { week }, extra, master, disputeRespondBy] =
      await Promise.all([
        this.readBasic(db, row),
        this.publisher.readLinks(db, row),
        db.store_change_requests.findMany({
          where: { store_id: store.storeId },
          orderBy: { created_at: 'desc' },
          take: 10,
        }),
        this.publisher.readWeek(db, row),
        this.readExtra(db, row),
        this.readMaster(db, row),
        this.disputeRespondBy(db, row),
      ]);
    const done: Record<PageItem, boolean> = {
      hours: week.some((slots) => slots.length > 0),
      phone: basic.phone !== null || links.some(isVisiblePhone),
      headline: basic.headline !== null,
      description: basic.description !== null,
      access: basic.accessNote !== null,
      payment: basic.paymentMethods.length > 0,
      budget:
        basic.budgetDinnerAmount !== null || basic.budgetLunchAmount !== null,
      photos: extra.photos > 0,
      menus: extra.menus > 0,
      reception: extra.webEnabled,
    };
    return {
      basic,
      master,
      links: links.map((link) => ({
        kind: link.kind,
        value: link.value,
        source: toValueSource(link.source),
        fetchedAt: link.fetchedAt.toISOString(),
        isHidden: link.isHidden,
      })),
      isPublic: row.isVerified && extra.isPublished,
      isPublished: extra.isPublished,
      pausedSlots: extra.pausedSlots,
      isVerified: row.isVerified,
      isDemo: row.isDemo,
      disputeRespondBy,
      publicPath: row.restaurantId ? `/restaurant/${row.restaurantId}` : null,
      items: Object.entries(done).map(([item, isDone]) => ({
        item: item as PageItem,
        isDone,
      })),
      updatedAt: extra.updatedAt?.toISOString() ?? null,
      infoConfirmedAt: extra.infoConfirmedAt?.toISOString() ?? null,
      requests: requests.map(toChangeRequest),
    };
  }

  async save(
    store: StoreContext,
    actor: ActorContext,
    input: BasicInput,
  ): Promise<StorePage> {
    const phone = input.phone === null ? null : toE164(input.phone);
    if (input.phone !== null && !phone) {
      throw badRequest('VALIDATION_ERROR', undefined, {
        issues: [{ path: 'phone', code: 'custom', message: 'invalid_phone' }],
      });
    }
    await this.transaction.run(async (tx) => {
      await lockActiveStore(tx, store.storeId);
      const row = await this.publisher.readStore(tx, store.storeId);
      await tx.stores.update({
        where: { id: store.storeId },
        data: {
          display_name: input.displayName,
          info_confirmed_at: new Date(),
          updated_at: new Date(),
        },
        select: { id: true },
      });
      await this.writeBasic(tx, row, { ...input, phone }, profileUserId(actor));
      await this.publisher.notifyChannels(tx, store.storeId);
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.page_changed',
        targetType: 'store',
        targetId: store.storeId,
      });
    });
    return this.read(store);
  }

  /** 店が自分のページを出す・しばらく隠す */
  async setPublished(store: StoreContext, isPublished: boolean): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { restaurantId } = await lockOperator(
        tx,
        store.storeId,
        store.restaurantId,
      );
      const { count } = await tx.restaurant_profiles.updateMany({
        where: {
          restaurant_id: restaurantId,
          owner_store_id: store.storeId,
        },
        data: { is_published: isPublished, updated_at: new Date() },
      });
      if (count === 0) throw notFound('NOT_FOUND');
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: isPublished ? 'store.page_published' : 'store.page_hidden',
        targetType: 'store',
        targetId: store.storeId,
      });
    });
  }

  /**
   * 昼または夜のメニュー全体を停止・再開する。料理の登録は変えない。
   * もう一方の時間帯を同時に変えた場合に備え、保存済みの値に対して変える
   */
  async setSlotPaused(
    store: StoreContext,
    { slot, isPaused }: z.output<typeof slotVisibilityInput>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { restaurantId } = await lockOperator(
        tx,
        store.storeId,
        store.restaurantId,
      );
      const others = Prisma.sql`array_remove(paused_slots, ${slot})`;
      const count = await tx.$executeRaw`
        UPDATE restaurant_profiles
        SET paused_slots = ${isPaused ? Prisma.sql`array_append(${others}, ${slot})` : others}, updated_at = now()
        WHERE restaurant_id = ${restaurantId}::uuid AND owner_store_id = ${store.storeId}::uuid`;
      if (count === 0) throw notFound('NOT_FOUND');
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: `store.${slot}_menu_${isPaused ? 'paused' : 'resumed'}`,
        targetType: 'store',
        targetId: store.storeId,
      });
    });
  }

  /** «変わりありません»。直していなくても、店が見て確かめた日を新しくする */
  async confirmInfo(store: StoreContext): Promise<void> {
    await this.transaction.run(async (tx) => {
      await tx.stores.update({
        where: { id: store.storeId },
        data: { info_confirmed_at: new Date() },
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.info_confirmed',
        targetType: 'store',
        targetId: store.storeId,
      });
    });
  }

  /** 取り込んだ電話・サイトを «うちの店では違う» で隠す。行を消すと、次の取り込みで戻ってくる */
  async setLinkVisibility(
    store: StoreContext,
    input: z.output<typeof linkVisibilityInput>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { restaurantId } = await lockOperator(
        tx,
        store.storeId,
        store.restaurantId,
      );
      const { count } = await tx.restaurant_links.updateMany({
        where: {
          restaurant_id: restaurantId,
          kind: input.kind,
          value: input.value,
        },
        data: { hidden_at: input.isHidden ? new Date() : null },
      });
      if (count === 0) throw notFound('REFERENCE_NOT_FOUND');
      await this.publisher.notifyChannels(tx, store.storeId);
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: input.isHidden ? 'store.link_hidden' : 'store.link_shown',
        targetType: 'store',
        targetId: store.storeId,
        detail: { kind: input.kind },
      });
    });
  }

  async requestChange(
    store: StoreContext,
    actor: ActorContext,
    input: ChangeInput,
  ): Promise<ChangeRequest> {
    return this.transaction.run(async (tx) => {
      // 営業の再開の申請は、閉店中の店舗から届く
      await lockOperator(tx, store.storeId, store.restaurantId, {
        allowsClosed: input.kind === 'reopening',
      });
      const row = await this.publisher.readStore(tx, store.storeId);
      const pending = await tx.store_change_requests.count({
        where: { store_id: store.storeId, kind: input.kind, status: 'pending' },
      });
      if (pending > 0) throw conflict('CHANGE_REQUEST_PENDING');
      const master = await this.readMaster(tx, row);
      const { kind, reason, ...after } = input;
      const before = Object.fromEntries(
        Object.keys(after).map((key) => [
          key,
          master[key as keyof typeof master] ?? null,
        ]),
      );
      const created = await tx.store_change_requests.create({
        data: {
          store_id: store.storeId,
          kind,
          before: before as Prisma.JsonObject,
          after: after as Prisma.JsonObject,
          reason,
          requested_by: profileUserId(actor),
        },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.change_requested',
        targetType: 'store_change_request',
        targetId: created.id,
        detail: { kind },
      });
      return toChangeRequest(created);
    });
  }

  async withdrawChange(store: StoreContext, id: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.store_change_requests.updateMany({
        where: { id, store_id: store.storeId, status: 'pending' },
        data: { status: 'withdrawn', updated_at: new Date() },
      });
      if (count === 0) throw notFound('REFERENCE_NOT_FOUND');
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.change_withdrawn',
        targetType: 'store_change_request',
        targetId: id,
      });
    });
  }

  /** 店舗マスターの行が後からできた店。下書きに置いていた紹介文などを、店の紹介の行へ移す */
  async moveDraftToProfile(
    tx: Tx,
    storeId: string,
    userId: string,
  ): Promise<void> {
    const store = await this.publisher.readStore(tx, storeId);
    const draft = store.draftLinks.profile as unknown as PageBasic | undefined;
    if (!store.restaurantId || !draft) return;
    await tx.restaurant_profiles.upsert({
      where: profileKey(store.restaurantId, storeId),
      create: {
        restaurant_id: store.restaurantId,
        owner_store_id: storeId,
        ...toColumns(draft),
        translations: withEnglishName(undefined, draft.nameEn),
        updated_by: userId,
      },
      update: {},
      select: { restaurant_id: true },
    });
    await removeDraftLinks(tx, storeId, ['profile']);
  }

  /** 書類の提出を待っている期限。本人確認の画面は普段開かないので、店舗ページにも表示する */
  private async disputeRespondBy(
    tx: Tx,
    store: StoreRow,
  ): Promise<string | null> {
    if (!store.isVerified) return null;
    const dispute = await tx.store_ownership_disputes.findFirst({
      where: { current_store_id: store.id, status: 'open' },
      select: { respond_by: true, created_at: true },
    });
    if (!dispute) return null;
    const sent = await tx.store_verifications.count({
      where: {
        store_id: store.id,
        method: 'document',
        created_at: { gt: dispute.created_at },
      },
    });
    return sent > 0 ? null : dispute.respond_by.toISOString();
  }

  private async readBasic(tx: Tx, store: StoreRow): Promise<PageBasic> {
    const { phone, website } = await this.publisher.readContact(tx, store);
    const contact = { phone, website, displayName: store.displayName };
    if (!store.restaurantId) {
      const draft = store.draftLinks.profile as unknown as
        | PageBasic
        | undefined;
      return { ...EMPTY_BASIC, ...draft, ...contact };
    }
    const row = await tx.restaurant_profiles.findUnique({
      where: profileKey(store.restaurantId, store.id),
    });
    return { ...EMPTY_BASIC, ...(row && fromColumns(row)), ...contact };
  }

  private async writeBasic(
    tx: Tx,
    store: StoreRow,
    input: BasicInput & { phone: string | null },
    userId: string,
  ): Promise<void> {
    // 出どころの値と同じなら «店が入れた» にしない。見ただけの保存で、取り込みの更新が止まる
    const current = await this.publisher.readContact(tx, store);
    const links = {
      phone: input.phone === current.phone ? undefined : input.phone,
      website: input.website === current.website ? undefined : input.website,
    };
    if (!store.restaurantId) {
      const draft = store.draftLinks.profile as unknown as
        | PageBasic
        | undefined;
      if ((draft?.lockNo ?? 0) !== input.lockNo) {
        throw conflict('EDITED_BY_OTHERS');
      }
      const { phone, website, ...profile } = input;
      await mergeDraftLinks(tx, store.id, {
        phone,
        website,
        profile: { ...profile, lockNo: input.lockNo + 1 },
      });
      return;
    }
    const key = {
      restaurant_id: store.restaurantId,
      owner_store_id: store.id,
    };
    const data = { ...toColumns(input), updated_by: userId };
    const existing = await tx.restaurant_profiles.findUnique({
      where: profileKey(store.restaurantId, store.id),
      select: { translations: true },
    });
    const translations = withEnglishName(
      existing?.translations,
      input.nameEn ?? null,
    );
    const { count } = await tx.restaurant_profiles.updateMany({
      where: { ...key, lock_no: input.lockNo },
      data: {
        ...data,
        translations,
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
    });
    if (count === 0) {
      if (existing || input.lockNo !== 0) throw conflict('EDITED_BY_OTHERS');
      const created = await tx.restaurant_profiles.createMany({
        data: {
          ...key,
          ...data,
          translations,
          lock_no: 1,
          is_published: store.isVerified,
        },
        skipDuplicates: true,
      });
      // 最初の保存が 2 人同時だった。後のほうは、先に入った内容を見てから保存し直す
      if (created.count === 0) throw conflict('EDITED_BY_OTHERS');
    }
    await this.publisher.writeLinks(tx, store, links);
  }

  private async readMaster(
    tx: Tx,
    store: StoreRow,
  ): Promise<StorePage['master']> {
    if (!store.restaurantId) {
      return {
        name: store.displayName ?? '',
        address: null,
        latitude: null,
        longitude: null,
        lockedFields: [],
      };
    }
    const [row] = await tx.$queryRaw<
      {
        name: string;
        address: string | null;
        latitude: number;
        longitude: number;
        locked_columns: string[];
      }[]
    >`SELECT name, address, latitude, longitude, locked_columns FROM restaurants
      WHERE id = ${store.restaurantId}::uuid`;
    const { locked_columns: locked, ...master } = row;
    return {
      ...master,
      lockedFields: (Object.keys(LOCKED_COLUMNS) as LockedField[]).filter(
        (field) =>
          LOCKED_COLUMNS[field].every((column) => locked.includes(column)),
      ),
    };
  }

  private async readExtra(tx: Tx, store: StoreRow) {
    const [row, profile, photos, menus] = await Promise.all([
      tx.stores.findUniqueOrThrow({
        where: { id: store.id },
        select: {
          info_confirmed_at: true,
          store_settings: { select: { web_enabled: true } },
        },
      }),
      store.restaurantId
        ? tx.restaurant_profiles.findUnique({
            where: profileKey(store.restaurantId, store.id),
            select: {
              is_published: true,
              paused_slots: true,
              updated_at: true,
            },
          })
        : null,
      tx.dish_media.count({
        where: {
          owner_store_id: store.id,
          media_type: 'image',
          deleted_at: null,
        },
      }),
      tx.restaurant_menu_items.count({
        where: { owner_store_id: store.id, deleted_at: null },
      }),
    ]);
    return {
      infoConfirmedAt: row.info_confirmed_at,
      webEnabled: row.store_settings?.web_enabled ?? false,
      isPublished: profile?.is_published ?? false,
      pausedSlots: (profile?.paused_slots ?? []) as ServingSlot[],
      updatedAt: profile?.updated_at ?? null,
      photos,
      menus,
    };
  }
}

const isVisiblePhone = (link: { kind: string; isHidden: boolean }) =>
  link.kind === 'phone' && !link.isHidden;

const profileKey = (restaurantId: string, storeId: string) => ({
  restaurant_id_owner_store_id: {
    restaurant_id: restaurantId,
    owner_store_id: storeId,
  },
});

const toBigInt = (amount: number | null) =>
  amount === null ? null : BigInt(amount);

function toColumns(input: Omit<PageBasic, 'phone' | 'website' | 'nameEn'>) {
  return {
    name_kana: input.nameKana,
    short_name: input.shortName,
    headline: input.headline,
    description: input.description,
    access_note: input.accessNote,
    payment_methods: [...new Set(input.paymentMethods)],
    amenities: [...new Set(input.amenities)],
    has_private_room: input.hasPrivateRoom,
    can_private_hire: input.canPrivateHire,
    has_parking: input.hasParking,
    welcomes_children: input.welcomesChildren,
    smoking: input.smoking,
    budget_lunch_amount: toBigInt(input.budgetLunchAmount),
    budget_dinner_amount: toBigInt(input.budgetDinnerAmount),
  };
}

function fromColumns(
  row: ProfileRow,
): Omit<PageBasic, 'phone' | 'website' | 'displayName'> {
  const translations = row.translations as Record<string, { name?: string }>;
  return {
    lockNo: row.lock_no,
    nameKana: row.name_kana,
    shortName: row.short_name,
    nameEn: translations.en?.name ?? null,
    headline: row.headline,
    description: row.description,
    accessNote: row.access_note,
    paymentMethods: row.payment_methods as PaymentMethod[],
    amenities: row.amenities as Amenity[],
    hasPrivateRoom: row.has_private_room,
    canPrivateHire: row.can_private_hire,
    hasParking: row.has_parking,
    welcomesChildren: row.welcomes_children,
    smoking: row.smoking as PageBasic['smoking'],
    budgetLunchAmount: toNumber(row.budget_lunch_amount),
    budgetDinnerAmount: toNumber(row.budget_dinner_amount),
  };
}
const toNumber = (amount: bigint | null) =>
  amount === null ? null : Number(amount);

/** 英語の名前だけを差し替える。ほかの言葉と、名前以外の訳は触らない */
function withEnglishName(
  current: Prisma.JsonValue | undefined,
  name: string | null,
): Prisma.InputJsonObject {
  const all = { ...(current as Record<string, Record<string, string>>) };
  const { name: _old, ...rest } = all.en ?? {};
  const en = name ? { ...rest, name } : rest;
  delete all.en;
  return Object.keys(en).length > 0 ? { ...all, en } : all;
}

export function toChangeRequest(
  row: Prisma.store_change_requestsGetPayload<object>,
): ChangeRequest {
  return {
    id: row.id,
    kind: row.kind as ChangeRequestKind,
    status: row.status as ChangeRequest['status'],
    before: row.before as Record<string, unknown>,
    after: row.after as Record<string, unknown>,
    reason: row.reason,
    rejectCode: row.reject_code,
    createdAt: row.created_at.toISOString(),
  };
}
