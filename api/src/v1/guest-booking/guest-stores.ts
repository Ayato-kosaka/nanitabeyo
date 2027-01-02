import { Injectable } from '@nestjs/common';
import { BusinessTransaction, notFound, type Tx } from '../../core/business';
import { buildRestaurantProfile } from '../restaurants/restaurant-profile';
import { hasBusinessStores } from '../restaurants/managed-store';

/** 客の予約の口から見た店 */
export type GuestStore = {
  storeId: string;
  organizationId: string;
  /** 予約ページの URL の末尾 */
  key: string;
  restaurantId: string | null;
  name: string;
  phone: string | null;
  /** 店舗マスターの住所。練習用の店は null */
  address: string | null;
  timeZone: string;
  isDemo: boolean;
  /** いま客が開ける店か。閉じた・確かめが取り消された店でも、前に入れた予約は見られる */
  isOpenToGuests: boolean;
  /** 店が «しばらく休む» にしている。untilMs が null なら、戻すまで */
  pause: { untilMs: number | null } | null;
};

const SELECT = {
  id: true,
  organization_id: true,
  slug: true,
  restaurant_id: true,
  display_name: true,
  timezone: true,
  is_demo: true,
  status: true,
  verification_status: true,
  paused_until: true,
  draft_links: true,
  restaurants: {
    select: {
      name: true,
      address: true,
      latitude: true,
      longitude: true,
      restaurant_links: {
        where: { kind: 'phone', hidden_at: null },
        select: { kind: true, value: true, source: true, fetched_at: true },
      },
    },
  },
} as const;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * #2194 客が指した店を引く。
 *
 * 【設計】客に見せてよいのは、店の確かめが済んだ店と、練習用の店だけ。確かめの前の店を開けると、
 * 本物の店になりすまして予約を集められる。ほかの状態の店は «無い» と同じに返す。
 */
@Injectable()
export class GuestStores {
  constructor(private readonly transaction: BusinessTransaction) {}

  /**
   * @param key 店舗マスターの ID・予約ページの名前・店の ID（練習用の店は店舗マスターに無い）
   */
  async find(key: string): Promise<GuestStore | null> {
    const { db } = this.transaction;
    if (!(await hasBusinessStores(db))) return null;
    const stores = await db.stores.findMany({
      where: {
        ...(UUID.test(key)
          ? { OR: [{ restaurant_id: key }, { id: key }] }
          : { slug: key.toLowerCase() }),
        AND: OPEN_TO_GUESTS,
      },
      select: SELECT,
      take: 2,
    });
    const store = stores.find((row) => row.restaurant_id === key) ?? stores[0];
    return store ? toGuestStore(store, Date.now()) : null;
  }

  async get(key: string): Promise<GuestStore> {
    const store = await this.find(key);
    if (!store) throw notFound('STORE_NOT_FOUND');
    return store;
  }

  /**
   * #2281 予約を受け付けている店を、店名・住所・位置から探す。
   * 練習用の店は店舗マスターに無いので、ここには出ない（店の ID を知っている人だけが開ける）
   */
  async search(input: {
    name?: string;
    area?: string;
    near?: { latitude: number; longitude: number; radiusMeters: number };
    limit: number;
  }): Promise<(GuestStore & { distanceMeters: number | null })[]> {
    const { db } = this.transaction;
    if (!(await hasBusinessStores(db))) return [];
    const { name, area, near } = input;
    const rows = await db.stores.findMany({
      where: {
        AND: OPEN_TO_GUESTS,
        status: 'active',
        store_settings: { web_enabled: true },
        restaurants: {
          ...(name ? { name: { contains: name, mode: 'insensitive' } } : {}),
          ...(area ? { address: { contains: area, mode: 'insensitive' } } : {}),
          ...(near ? boxAround(near) : {}),
        },
      },
      select: SELECT,
      orderBy: { created_at: 'asc' },
      take: 200,
    });
    return rows
      .map((row) => ({
        ...toGuestStore(row, Date.now()),
        distanceMeters:
          near && row.restaurants
            ? Math.round(distanceMeters(near, row.restaurants))
            : null,
      }))
      .filter(
        ({ distanceMeters: distance }) =>
          !near || (distance !== null && distance <= near.radiusMeters),
      )
      .sort((a, b) => (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0))
      .slice(0, input.limit);
  }

  /** 予約・待ちが指している店。もう受けていない店でも、客は自分の予約を見られる */
  async ofReservation(tx: Tx, storeId: string): Promise<GuestStore> {
    const row = await tx.stores.findUniqueOrThrow({
      where: { id: storeId },
      select: SELECT,
    });
    return toGuestStore(row, Date.now());
  }

  /**
   * 満席のときに案内してよい、同じ事業者のほかの店。
   * 店のまとまりで «ほかの店も案内する» を選んだものだけ
   */
  async sisters(storeId: string): Promise<GuestStore[]> {
    const rows = await this.transaction.db.stores.findMany({
      where: {
        id: { not: storeId },
        status: 'active',
        AND: OPEN_TO_GUESTS,
        store_group_members: {
          some: {
            store_groups: {
              shares_availability: true,
              store_group_members: { some: { store_id: storeId } },
            },
          },
        },
      },
      select: SELECT,
      orderBy: { created_at: 'asc' },
      take: 10,
    });
    return rows.map((row) => toGuestStore(row, Date.now()));
  }
}

type Point = { latitude: number; longitude: number };
const METERS_PER_DEGREE = 111_320;
/** 索引の効く四角で先に絞り、正しい距離は distanceMeters で決める */
function boxAround({
  latitude,
  longitude,
  radiusMeters,
}: Point & { radiusMeters: number }) {
  const dLat = radiusMeters / METERS_PER_DEGREE;
  const dLng =
    dLat / Math.max(0.01, Math.cos((Math.abs(latitude) * Math.PI) / 180));
  return {
    latitude: { gte: latitude - dLat, lte: latitude + dLat },
    longitude: { gte: longitude - dLng, lte: longitude + dLng },
  };
}
/** 数 km の範囲で使う近似（誤差は 0.5% 未満） */
function distanceMeters(from: Point, to: Point): number {
  const middle = (((from.latitude + to.latitude) / 2) * Math.PI) / 180;
  return (
    Math.hypot(
      to.latitude - from.latitude,
      (to.longitude - from.longitude) * Math.cos(middle),
    ) * METERS_PER_DEGREE
  );
}

const OPEN_TO_GUESTS = {
  status: { not: 'closed' },
  OR: [{ verification_status: 'verified' }, { is_demo: true }],
};

type Row = {
  id: string;
  organization_id: string;
  slug: string | null;
  restaurant_id: string | null;
  display_name: string | null;
  timezone: string;
  is_demo: boolean;
  status: string;
  verification_status: string;
  paused_until: Date | null;
  draft_links: unknown;
  restaurants:
    | (Parameters<typeof buildRestaurantProfile>[0] & Point & { name: string })
    | null;
};
function toGuestStore(row: Row, nowMs: number): GuestStore {
  const master = row.restaurants;
  const draft = (row.draft_links ?? {}) as { phone?: string | null };
  const untilMs = row.paused_until?.getTime() ?? null;
  const isPaused =
    row.status === 'paused' && (untilMs === null || nowMs < untilMs);
  return {
    storeId: row.id,
    organizationId: row.organization_id,
    key: row.slug ?? row.restaurant_id ?? row.id,
    restaurantId: row.restaurant_id,
    name: master?.name ?? row.display_name ?? '',
    phone: master
      ? (buildRestaurantProfile(master).phone?.e164 ?? null)
      : (draft.phone ?? null),
    address: master?.address ?? null,
    timeZone: row.timezone,
    isDemo: row.is_demo,
    isOpenToGuests:
      row.status !== 'closed' &&
      (row.is_demo || row.verification_status === 'verified'),
    pause: isPaused ? { untilMs } : null,
  };
}
