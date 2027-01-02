import { Injectable } from '@nestjs/common';
import type { HolidayRule } from '@shared/domain/availability';
import {
  emptyWeek,
  fromTimes,
  type HoursSlot,
  hoursExceptions,
  sortSlots,
  toTimes,
  type WeekHours,
} from '@shared/domain/storeHours';
import type { ValueSource } from '@shared/contracts/stores';
import { pickPrioritySource } from '../../../../../shared/utils/openingHours';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import { enqueueOutbox } from '../../../core/ledger';
import { timeColumnToMinutes } from '../../restaurants/restaurant-opening-status';
import { publishDraftPosts, withdrawPosts } from '../content/store-posts';
import { draftSocial, publishDraftSocial } from '../content/store-social';
import {
  type DraftLinks,
  mergeDraftLinks,
  removeDraftLinks,
} from './draft-links';
import {
  calendarToday,
  fromDateColumn,
  toDateColumn,
  toTimeColumn,
  toValueSource,
} from './store-values';

/** 書き込みに要る店の姿。`readStore` で取る */
export type StoreRow = {
  id: string;
  organizationId: string;
  restaurantId: string | null;
  displayName: string | null;
  timeZone: string;
  isVerified: boolean;
  isDemo: boolean;
  status: string;
  draftHours: DraftHours | null;
  draftLinks: DraftLinks;
};
/** `stores.draft_opening_hours`。本人確認の前の値と、店舗マスターに無い店の正 */
type ExceptionRow = Prisma.restaurant_hours_exceptionsCreateManyInput;

export type DraftHours = {
  week: HoursSlot[][];
  lastOrderFoodMinutes: number | null;
  lastOrderDrinkMinutes: number | null;
};
export type SourcedWeek = {
  week: HoursSlot[][];
  source: ValueSource;
  fetchedAt: Date | null;
};

export type StoredLink = {
  kind: 'phone' | 'website';
  value: string;
  source: string;
  fetchedAt: Date;
  isHidden: boolean;
};
const LINK_SOURCES = ['owner', 'official_site'];

/** 休みの日を先まで写しておく長さ。祝日の扱いも 1 年ぶん店ページに出る */
const EXCEPTION_DAYS = 400;
/** 店の情報が変わったことを、つないでいるサイトへ送る合図。送る中身は受け手が DB から読む */
const CHANNEL_TOPIC = 'channel.store_info';

/**
 * #2194 店が入れた値を、客に見せる表（店舗マスター）へ写す、ただ 1 つの場所。
 *
 * 【設計】
 * - 本人確認の前は店舗マスターへ 1 文字も書かない。他人が本物の店の営業時間や電話を変えられるため。
 *   それまでは `stores` の下書きに置き、確かめが済んだトランザクションの中で `publishAll` がまとめて写す。
 * - 必ず、受付の規則や休みを直したのと同じトランザクションで呼ぶ。片方だけ通ると
 *   «店ページは営業中なのに予約は取れない» が残る。
 */
@Injectable()
export class StorePublisher {
  async readStore(tx: Tx, storeId: string): Promise<StoreRow> {
    const row = await tx.stores.findUniqueOrThrow({
      where: { id: storeId },
      select: {
        id: true,
        organization_id: true,
        restaurant_id: true,
        display_name: true,
        timezone: true,
        verification_status: true,
        is_demo: true,
        status: true,
        draft_opening_hours: true,
        draft_links: true,
      },
    });
    return {
      id: row.id,
      organizationId: row.organization_id,
      restaurantId: row.restaurant_id,
      displayName: row.display_name,
      timeZone: row.timezone,
      isVerified: row.verification_status === 'verified',
      isDemo: row.is_demo,
      status: row.status,
      draftHours: row.draft_opening_hours as DraftHours | null,
      draftLinks: (row.draft_links ?? {}) as DraftLinks,
    };
  }

  /** 1 週間の営業時間と、その出どころ。店がまだ入れていなければ、取り込んだ値を下書きとして返す */
  async readWeek(tx: Tx, store: StoreRow): Promise<SourcedWeek> {
    if (!store.isVerified && store.draftHours) {
      return {
        week: store.draftHours.week,
        source: 'owner',
        fetchedAt: null,
      };
    }
    const none = {
      week: emptyWeek(),
      source: 'none',
      fetchedAt: null,
    } as const;
    if (!store.restaurantId) return none;
    const rows = await tx.restaurant_opening_hours.findMany({
      where: { restaurant_id: store.restaurantId },
      select: {
        source: true,
        day_of_week: true,
        opens_at: true,
        closes_at: true,
        fetched_at: true,
      },
    });
    const source = pickPrioritySource(rows.map((row) => row.source));
    if (!source) return none;
    const week = emptyWeek();
    let fetchedAt: Date | null = null;
    for (const row of rows) {
      if (row.source !== source) continue;
      week[row.day_of_week].push(
        fromTimes(
          timeColumnToMinutes(row.opens_at),
          timeColumnToMinutes(row.closes_at),
        ),
      );
      if (!fetchedAt || row.fetched_at > fetchedAt) fetchedAt = row.fetched_at;
    }
    return {
      week: week.map(sortSlots),
      source: toValueSource(source),
      fetchedAt,
    };
  }

  async writeWeek(tx: Tx, store: StoreRow, hours: DraftHours): Promise<void> {
    if (!store.isVerified || !store.restaurantId) {
      await tx.stores.update({
        where: { id: store.id },
        data: { draft_opening_hours: hours, updated_at: new Date() },
        select: { id: true },
      });
      return;
    }
    const { restaurantId } = store;
    await tx.restaurant_opening_hours.deleteMany({
      where: { restaurant_id: restaurantId, source: 'owner' },
    });
    const fetchedAt = new Date();
    await tx.restaurant_opening_hours.createMany({
      data: hours.week.flatMap((slots, day) =>
        slots.map((slot) => {
          const times = toTimes(slot);
          return {
            restaurant_id: restaurantId,
            source: 'owner',
            day_of_week: day,
            opens_at: toTimeColumn(times.opensAt),
            closes_at: toTimeColumn(times.closesAt),
            crosses_midnight: times.crossesMidnight,
            fetched_at: fetchedAt,
          };
        }),
      ),
    });
  }

  /**
   * 今日から先の «ふだんと違う日» を作り直す。営業時間・休み・祝日の扱いのどれを直したときも呼ぶ。
   * ネット受付だけの停止（web_stop）は店が開いているので写さない。
   */
  async writeExceptions(tx: Tx, store: StoreRow): Promise<void> {
    if (!store.isVerified || !store.restaurantId) return;
    const { restaurantId } = store;
    const from = calendarToday(store.timeZone);
    const { week, source } = await this.readWeek(tx, store);
    const settings = await tx.store_settings.findUniqueOrThrow({
      where: { store_id: store.id },
      select: { holiday_rule: true },
    });
    const overrides = await tx.calendar_overrides.findMany({
      where: { store_id: store.id, service_date: { gte: toDateColumn(from) } },
      select: {
        service_date: true,
        kind: true,
        start_minute: true,
        end_minute: true,
      },
    });
    await tx.restaurant_hours_exceptions.deleteMany({
      where: {
        restaurant_id: restaurantId,
        source: 'owner',
        exception_date: { gte: toDateColumn(from) },
      },
    });
    // 店がまだ営業時間を入れていないと、祝日の扱いを «ふだんの時間» に当てられない。入れた休みだけを写す
    const isOwnWeek = source === 'owner';
    const exceptions = hoursExceptions({
      from,
      days: EXCEPTION_DAYS,
      week: week satisfies WeekHours,
      holidayRule: isOwnWeek
        ? (settings.holiday_rule as HolidayRule)
        : 'as_weekday',
      overrides: overrides.map((row) => ({
        serviceDate: fromDateColumn(row.service_date),
        kind: row.kind as 'closed' | 'web_stop' | 'special_hours',
        startMinute: row.start_minute,
        endMinute: row.end_minute,
      })),
    });
    const fetchedAt = new Date();
    await tx.restaurant_hours_exceptions.createMany({
      data: exceptions.flatMap(({ date, slots }): ExceptionRow[] => {
        const row = {
          restaurant_id: restaurantId,
          source: 'owner',
          exception_date: toDateColumn(date),
          fetched_at: fetchedAt,
        };
        if (slots.length === 0)
          return [{ ...row, is_closed: true, slot_no: 0 }];
        return slots.map((slot, index) => {
          const times = toTimes(slot);
          return {
            ...row,
            is_closed: false,
            slot_no: index,
            opens_at: toTimeColumn(times.opensAt),
            closes_at: toTimeColumn(times.closesAt),
          };
        });
      }),
    });
  }

  /** 客が連絡できる電話と公式サイト。店の値 → 公式サイトから取った値 → ほかの取り込み、の順で 1 つ */
  async readContact(
    tx: Tx,
    store: StoreRow,
  ): Promise<{ phone: string | null; website: string | null }> {
    const links = await this.readLinks(tx, store);
    const first = (kind: 'phone' | 'website') =>
      (!store.isVerified && store.draftLinks[kind]) ||
      links.find((link) => link.kind === kind && !link.isHidden)?.value ||
      null;
    return { phone: first('phone'), website: first('website') };
  }

  /** 店舗マスターが持っている電話と公式サイト。隠したものも含む（画面で戻せるように） */
  async readLinks(tx: Tx, store: StoreRow): Promise<StoredLink[]> {
    if (!store.restaurantId) return [];
    const rows = await tx.restaurant_links.findMany({
      where: {
        restaurant_id: store.restaurantId,
        kind: { in: ['phone', 'website'] },
      },
      orderBy: [{ fetched_at: 'desc' }, { value: 'asc' }],
      select: {
        kind: true,
        value: true,
        source: true,
        fetched_at: true,
        hidden_at: true,
      },
    });
    const rank = (source: string) => {
      const index = LINK_SOURCES.indexOf(source);
      return index < 0 ? LINK_SOURCES.length : index;
    };
    return rows
      .map((row) => ({
        kind: row.kind as 'phone' | 'website',
        value: row.value,
        source: row.source,
        fetchedAt: row.fetched_at,
        isHidden: row.hidden_at !== null,
      }))
      .sort((a, b) => rank(a.source) - rank(b.source));
  }

  /**
   * 電話と公式サイト。店が入れた値は 1 種類に 1 つだけにし、前に入れた値は消す。
   * null は «店が消した»。取り込んだ値は残る（要らなければ画面で隠す）
   */
  async writeLinks(
    tx: Tx,
    store: StoreRow,
    links: { phone?: string | null; website?: string | null },
  ): Promise<void> {
    if (!store.isVerified || !store.restaurantId) {
      await mergeDraftLinks(tx, store.id, links);
      return;
    }
    for (const kind of ['phone', 'website'] as const) {
      const value = links[kind];
      if (value === undefined) continue;
      await tx.restaurant_links.deleteMany({
        where: {
          restaurant_id: store.restaurantId,
          kind,
          source: 'owner',
          value: { not: value ?? '' },
        },
      });
      if (value) await writeOwnerLink(tx, store.restaurantId, kind, value);
    }
  }

  /**
   * 認証の完了と、解約した店舗の再開で呼ぶ。下書きをまとめて客に見せる。
   *
   * 【設計】解約済みの店舗を認証した場合は何もしない。閉店中の店舗のページと投稿を表示しないため。下書きは残し、
   * 再開のときに、この関数が登録する
   */
  async publishAll(
    tx: Tx,
    storeId: string,
    userId: string,
    { isPublished = true }: { isPublished?: boolean } = {},
  ): Promise<void> {
    const store = await this.readStore(tx, storeId);
    const { restaurantId } = store;
    if (!store.isVerified || !restaurantId) {
      throw new Error('STORE_NOT_VERIFIED');
    }
    if (store.status === 'closed') return;
    if (store.draftHours) await this.writeWeek(tx, store, store.draftHours);
    await this.writeLinks(tx, store, {
      phone: store.draftLinks.phone ?? undefined,
      website: store.draftLinks.website ?? undefined,
    });
    await tx.stores.update({
      where: { id: storeId },
      data: { draft_opening_hours: Prisma.DbNull },
      select: { id: true },
    });
    await removeDraftLinks(tx, storeId, ['phone', 'website', 'profile']);
    await this.writeExceptions(tx, store);
    // 前の持ち主の紹介文を先に下げる。公開できるのは 1 つの店に 1 つだけ（DB が守る）
    await tx.restaurant_profiles.updateMany({
      where: {
        restaurant_id: restaurantId,
        owner_store_id: { not: storeId },
        is_published: true,
      },
      data: { is_published: false },
    });
    await tx.restaurant_profiles.upsert({
      where: {
        restaurant_id_owner_store_id: {
          restaurant_id: restaurantId,
          owner_store_id: storeId,
        },
      },
      create: {
        restaurant_id: restaurantId,
        owner_store_id: storeId,
        is_published: isPublished,
        updated_by: userId,
      },
      update: { is_published: isPublished, updated_at: new Date() },
      select: { restaurant_id: true },
    });
    if (store.draftHours) {
      await tx.restaurant_profiles.updateMany({
        where: { restaurant_id: restaurantId, owner_store_id: storeId },
        data: {
          last_order_food_minutes: store.draftHours.lastOrderFoodMinutes,
          last_order_drink_minutes: store.draftHours.lastOrderDrinkMinutes,
        },
      });
    }
    // ページを公開した後に登録する。公開していない店舗が追加した投稿は、表示の対象にならない
    await publishDraftSocial(tx, restaurantId, storeId);
    await publishDraftPosts(
      tx,
      { storeId, restaurantId, isOperator: true },
      userId,
    );
    await this.notifyChannels(tx, storeId);
  }

  /**
   * 店が持ち主でなくなった（解約・運営が別の事業者を認めた）。店が入れた値を客から見えなくする。
   * 店舗の鍵を取った後に読んだ `store` を渡す。
   *
   * 【設計】
   * - 店舗の SNS と、店舗が追加した投稿は、外す前に下書きへ移す。再開したとき、または再び認証されたときに登録し直すため。
   * - 運営者が替わった後に、前の運営者について呼ばれた場合は何もしない。店が入れた値の行には店舗の列が無く、
   *   新しい運営者の値を削除するため。
   * - 公開データにもある値を店が上書きしていた場合に、次の取り込みで戻るよう、取り込みのハッシュを消す
   */
  async withdrawAll(tx: Tx, store: StoreRow): Promise<void> {
    const { id: storeId, restaurantId } = store;
    if (!restaurantId || !store.isVerified) return;
    await withdrawPosts(tx, restaurantId, storeId);
    await draftSocial(tx, restaurantId, storeId);
    const mine = { restaurant_id: restaurantId, source: 'owner' };
    await tx.restaurant_opening_hours.deleteMany({ where: mine });
    await tx.restaurant_hours_exceptions.deleteMany({ where: mine });
    await tx.restaurant_links.deleteMany({ where: mine });
    await tx.$executeRaw`UPDATE restaurants SET source_row_hash = NULL WHERE id = ${restaurantId}::uuid`;
    await tx.restaurant_profiles.updateMany({
      where: { restaurant_id: restaurantId, owner_store_id: storeId },
      data: { is_published: false },
    });
  }

  /** つないでいるサイトがある店だけ積む。同じ店のまだ送っていない分は 1 件にまとまる */
  async notifyChannels(tx: Tx, storeId: string): Promise<void> {
    const connections = await tx.channel_connections.findMany({
      where: {
        store_id: storeId,
        kind: 'site_controller',
        status: { in: ['active', 'error'] },
      },
      select: { id: true },
    });
    await enqueueOutbox(
      tx,
      storeId,
      connections.map(({ id }) => ({
        topic: CHANNEL_TOPIC,
        payload: { storeId },
        connectionId: id,
        coalesceKey: id,
      })),
    );
  }

  /**
   * 店か運営が決めた列に鍵を掛ける。取り込みと一般の利用者の入力は、鍵の掛かった列を書かない。
   * 位置と、店名とその言葉は組で掛ける（片方だけ取り込みの値に戻ると、別の場所・別の店になる）。
   */
  async lockColumns(
    tx: Tx,
    restaurantId: string,
    fields: readonly LockedField[],
  ): Promise<void> {
    const columns = fields.flatMap((field) => LOCKED_COLUMNS[field]);
    await tx.$executeRaw`
      UPDATE restaurants SET locked_columns = ARRAY(
        SELECT DISTINCT name FROM unnest(locked_columns || ${columns}::text[]) AS name ORDER BY name)
      WHERE id = ${restaurantId}::uuid`;
  }

  /** 鍵を外す。取り込みのハッシュも消す。残すと «変わっていない» と読まれ、元の値に戻らない */
  async unlockColumns(
    tx: Tx,
    restaurantId: string,
    fields: readonly LockedField[],
  ): Promise<void> {
    const columns = fields.flatMap((field) => LOCKED_COLUMNS[field]);
    await tx.$executeRaw`
      UPDATE restaurants SET source_row_hash = NULL, locked_columns = ARRAY(
        SELECT name FROM unnest(locked_columns) AS name WHERE name <> ALL(${columns}::text[]) ORDER BY name)
      WHERE id = ${restaurantId}::uuid`;
  }
}

export type LockedField = 'name' | 'address' | 'location';
export const LOCKED_COLUMNS: Readonly<Record<LockedField, readonly string[]>> =
  {
    name: ['name', 'name_language_code'],
    address: ['address'],
    location: ['latitude', 'longitude'],
  };

/** 同じ値を取り込みが先に入れていても、店の値として上書きする（店が確かめた値なので、非表示のフラグも外す） */
async function writeOwnerLink(
  tx: Tx,
  restaurantId: string,
  kind: string,
  value: string,
): Promise<void> {
  const row = {
    source: 'owner',
    fetched_at: new Date(),
    hidden_at: null,
  };
  await tx.restaurant_links.upsert({
    where: {
      restaurant_id_kind_value: { restaurant_id: restaurantId, kind, value },
    },
    create: { restaurant_id: restaurantId, kind, value, ...row },
    update: row,
    select: { restaurant_id: true },
  });
}
