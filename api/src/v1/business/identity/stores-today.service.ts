import { Injectable } from '@nestjs/common';
import type { Me, StoreToday } from '@shared/contracts/identity';
import { INBOX_NOTICE_KINDS } from '@shared/domain/ledger/types';
import { BusinessTransaction } from '../../../core/business';

type Row = {
  store_id: string;
  service_date: string;
  groups: number;
  covers: number;
  upcoming: number;
  unassigned: number;
  open_inbox: number;
  web_enabled: boolean;
  web_paused_until: Date | null;
  is_store_paused: boolean;
  unsent_devices: number;
};

/** #2194 複数の店を持つ人が、どの店から見ればよいかを 1 枚で決めるための「今日」 */
@Injectable()
export class StoresTodayService {
  constructor(private readonly transaction: BusinessTransaction) {}

  /** 渡すのは「自分に見える店」の一覧。予約を見られない店は落とす */
  async of(stores: Me['stores']): Promise<StoreToday[]> {
    const ids = stores
      .filter(
        (store) =>
          store.status !== 'closed' &&
          store.permissions.includes('reservation:read'),
      )
      .map((store) => store.id);
    if (ids.length === 0) return [];
    // 深夜営業の店の「今日」は、日付が変わっても前の日のまま（day_end_hour）
    const rows = await this.transaction.db.$queryRaw<Row[]>`
      SELECT t.id AS store_id, t.service_date::text AS service_date,
        x.groups, x.covers, x.upcoming, x.unassigned,
        (SELECT count(*)::int FROM booking.inbox_items i
          WHERE i.store_id = t.id AND i.status = 'open' AND i.kind <> ALL(${[...INBOX_NOTICE_KINDS]})) AS open_inbox,
        t.web_enabled, t.web_paused_until, t.is_store_paused,
        (SELECT count(*)::int FROM business.devices dev
          WHERE dev.store_id = t.id AND dev.revoked_at IS NULL AND dev.pending_count > 0) AS unsent_devices
      FROM (
        SELECT s.id, s.status = 'paused' AS is_store_paused, COALESCE(b.web_enabled, false) AS web_enabled, b.web_paused_until,
          ((now() AT TIME ZONE s.timezone) - make_interval(hours => COALESCE(b.day_end_hour, 29) - 24))::date AS service_date
        FROM business.stores s LEFT JOIN booking.store_settings b ON b.store_id = s.id
        WHERE s.id = ANY(${ids}::uuid[])
      ) t
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS groups, COALESCE(sum(v.party_size), 0)::int AS covers,
          count(*) FILTER (WHERE v.status IN ('requested', 'confirmed'))::int AS upcoming,
          count(*) FILTER (WHERE v.status = 'confirmed' AND v.is_unassigned)::int AS unassigned
        FROM booking.reservations v
        WHERE v.store_id = t.id AND v.service_date = t.service_date
          AND v.status IN ('requested', 'confirmed', 'seated', 'paid', 'left')
      ) x`;
    return rows.map((row) => {
      const isPaused =
        row.is_store_paused ||
        (row.web_paused_until !== null && row.web_paused_until > new Date());
      return {
        storeId: row.store_id,
        serviceDate: row.service_date,
        groupCount: row.groups,
        coverCount: row.covers,
        upcomingCount: row.upcoming,
        unassignedCount: row.unassigned,
        openInboxCount: row.open_inbox,
        webReception: !row.web_enabled ? 'off' : isPaused ? 'paused' : 'on',
        webPausedUntil:
          row.web_enabled && isPaused && !row.is_store_paused
            ? row.web_paused_until!.toISOString()
            : null,
        unsentDeviceCount: row.unsent_devices,
      };
    });
  }
}
