import { Injectable } from '@nestjs/common';
import type {
  ChannelBooking,
  ChannelCheck,
  ChannelMismatch,
} from '@shared/contracts/channels';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import type { channel_connections } from '../../../../../shared/prisma/client';
import { BusinessTransaction } from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { isOver } from './channel-changes';
import {
  ChannelInboundService,
  INBOUND,
  LISTED,
} from './channel-inbound.service';
import { ChannelLinks, linkOf } from './channel-links.service';
import { ChannelNotices } from './channel-notices.service';
import { ChannelOutboundService } from './channel-outbound.service';

const SHOWN = 20;

type LedgerRow = {
  id: string;
  externalId: string;
  status: ReservationStatus;
  startMs: number;
  partySize: number;
  /** 照合を始めたあとに変わった。サイトの控えのほうが古いので、比べない */
  isFresh: boolean;
  /** サイトの通知の取り込みが、まだ予定に残っている */
  isTaking: boolean;
  /** 店の変更の送信が、まだ予定に残っている */
  isSending: boolean;
};
/** 次の照合まで覚えておくこと。画面に出す分と同じ所に置く */
type StoredCheck = ChannelCheck & { resentIds: readonly string[] };

/**
 * #2194 サイトの予約と台帳の予約を、毎時突き合わせる。
 *
 * 【設計】通知は失われることがあり、失われたことに気づけるのは照合だけである。
 * - サイトのほうが新しい → 届かなかった通知として、いつもの入口から取り込む
 * - 店の変更がサイトに反映されていない → 1 回だけ送り直す
 * - サイトの変更が台帳に入らないまま終わった（止まった・断られた）→ 送り直すとその変更を消すので、受信箱に出す
 * - それでも残った不一致だけを、受信箱に出す（自動で直ったものまで見せると、本当の不一致が埋もれる）
 */
@Injectable()
export class ChannelReconcileService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly links: ChannelLinks,
    private readonly inbound: ChannelInboundService,
    private readonly outbound: ChannelOutboundService,
    private readonly notices: ChannelNotices,
    private readonly logger: AppLoggerService,
  ) {}

  /** 1 時間ごとの定期から呼ぶ。1 店の失敗で、ほかの店を止めない */
  async sweep(): Promise<{ checked: number; mismatched: number }> {
    const rows = await this.transaction.db.channel_connections.findMany({
      where: {
        kind: 'site_controller',
        status: { in: ['active', 'paused', 'error'] },
      },
      orderBy: { id: 'asc' },
    });
    const result = { checked: 0, mismatched: 0 };
    for (const row of rows) {
      try {
        const check = await this.run(row);
        if (!check) continue;
        result.checked += 1;
        if (check.mismatchCount > 0) result.mismatched += 1;
      } catch (error) {
        this.logger.error('ChannelReconcileFailed', 'sweep', {
          connectionId: row.id,
          name: (error as Error).name,
        });
      }
    }
    return result;
  }

  /** 1 店ぶん。相手から一覧を取れなければ null（通信エラーとして残す） */
  async run(row: channel_connections): Promise<ChannelCheck | null> {
    const checkedMs = Date.now();
    // 一覧を受け取った時刻では遅い。一覧が作られた後に届いた店の変更より、新しい姿とみなすことになる
    const [{ listedAt }] = await this.transaction.db.$queryRaw<
      { listedAt: string }[]
    >`SELECT clock_timestamp()::text AS "listedAt"`;
    let site: readonly ChannelBooking[];
    try {
      site = await this.links.adapterOf(row).bookings(linkOf(row), checkedMs);
    } catch {
      await this.links.noteFailure(row.id, 'unreachable');
      return null;
    }
    await this.links.noteSuccess(row);
    if (row.status === 'error') await this.outbound.recover(row);

    const recovered = await this.takeMissed(row, site, listedAt);
    const ledger = await this.ledgerOf(row, site, checkedMs);
    const { mismatches, unsent } = await compare(
      site,
      ledger,
      checkedMs,
      (id) => this.inbound.isBehind(row, id),
    );
    const before = storedCheckOf(row.config)?.resentIds ?? [];
    // 前の照合で送り直しても変わらなかったものは、もう送らずに人に見せる
    const resent = unsent.filter((item) => !before.includes(item.externalId));
    const rest = [
      ...mismatches,
      ...unsent.filter((item) => before.includes(item.externalId)),
    ].sort((a, b) => a.startMs - b.startMs);
    await this.outbound.resendStatuses(
      row,
      resent.map((item) => item.reservationId!),
    );
    const check: StoredCheck = {
      checkedMs,
      siteCount: site.filter(
        ({ status, startMs }) => status === 'booked' && startMs >= checkedMs,
      ).length,
      ledgerCount: ledger.filter(
        ({ status, startMs }) => !isOver(status) && startMs >= checkedMs,
      ).length,
      recovered,
      resent: resent.length,
      mismatchCount: rest.length,
      mismatches: rest.slice(0, SHOWN),
      resentIds: unsent.map((item) => item.externalId),
    };
    await this.transaction.db.$executeRaw`
      UPDATE booking.channel_connections SET config = config || ${JSON.stringify({ check })}::jsonb
      WHERE id = ${row.id}::uuid`;
    if (rest.length === 0) {
      await this.notices.clear(row, 'channel_mismatch');
    } else {
      const { siteCount, ledgerCount, mismatchCount } = check;
      await this.notices.raise(
        row,
        'channel_mismatch',
        rest.map(({ kind, externalId }) => [kind, externalId]),
        { siteCount, ledgerCount, mismatchCount },
      );
    }
    return check;
  }

  /** サイトの姿が、届いた通知より新しいものを取り込む。入れられた件数を返す */
  private async takeMissed(
    row: channel_connections,
    site: readonly ChannelBooking[],
    listedAt: string,
  ): Promise<number> {
    const received = await this.transaction.db.$queryRaw<
      { externalId: string; revision: number }[]
    >`
      SELECT payload->>'externalId' AS "externalId", max((payload->>'revision')::float8) AS revision
      FROM booking.inbound_events
      WHERE connection_id = ${row.id}::uuid
        AND payload->>'externalId' = ANY(${site.map(({ externalId }) => externalId)})
      GROUP BY 1`;
    const known = new Map(
      received.map(({ externalId, revision }) => [externalId, revision]),
    );
    let count = 0;
    for (const booking of site) {
      const { externalId, revision, status } = booking;
      const last = known.get(externalId);
      if (last !== undefined && last >= revision) continue;
      // 予約も取り消しも、どちらも届かなかった。台帳に書くものが無い
      if (last === undefined && status === 'cancelled') continue;
      const { result } = await this.inbound.take(
        row,
        { id: `${LISTED}${externalId}:${revision}`, booking },
        listedAt,
      );
      if (result === 'processed') count += 1;
    }
    return count;
  }

  private ledgerOf(
    { id: connectionId, store_id: storeId }: channel_connections,
    site: readonly ChannelBooking[],
    checkedMs: number,
  ): Promise<LedgerRow[]> {
    const at = new Date(checkedMs);
    return this.transaction.db.$queryRaw<LedgerRow[]>`
      SELECT r.id, r.external_id AS "externalId", r.status,
        (extract(epoch FROM r.start_at) * 1000)::float8 AS "startMs", r.party_size AS "partySize",
        r.updated_at >= ${at} AS "isFresh",
        EXISTS (SELECT 1 FROM booking.outbox o WHERE o.store_id = r.store_id AND o.connection_id = ${connectionId}::uuid
          AND o.topic = 'channel.status' AND o.status IN ('pending', 'sending')
          AND o.coalesce_key = r.id::text) AS "isSending",
        EXISTS (SELECT 1 FROM booking.inbound_events i JOIN booking.outbox o ON o.payload->>'id' = i.id::text
          WHERE i.connection_id = ${connectionId}::uuid AND i.payload->>'externalId' = r.external_id AND i.status = 'received'
            AND o.store_id = r.store_id AND o.topic = ${INBOUND} AND o.status IN ('pending', 'sending')) AS "isTaking"
      FROM booking.reservations r
      WHERE r.store_id = ${storeId}::uuid AND r.source = 'site_controller' AND r.external_id IS NOT NULL
        AND (r.external_id = ANY(${site.map(({ externalId }) => externalId)})
          -- 連携より前から台帳にあった予約（前のシステムから移したもの）は、サイト側に無くて正しい
          OR (r.start_at >= ${at} AND r.status NOT IN ('cancelled', 'deleted') AND r.external_id IN (
            SELECT e.payload->>'externalId' FROM booking.inbound_events e
            WHERE e.connection_id = ${connectionId}::uuid)))`;
  }
}

/**
 * 食い違い。unsent は «店の変更がサイトに反映されていない» もので、送り直せば直る。ほかは人が確かめる。
 * `isBehind` は、サイトの変更が台帳に入っていないか
 */
async function compare(
  site: readonly ChannelBooking[],
  ledger: readonly LedgerRow[],
  checkedMs: number,
  isBehind: (reservationId: string) => Promise<boolean>,
): Promise<{ mismatches: ChannelMismatch[]; unsent: ChannelMismatch[] }> {
  const rows = new Map(ledger.map((row) => [row.externalId, row]));
  const mismatches: ChannelMismatch[] = [];
  const unsent: ChannelMismatch[] = [];
  for (const { externalId, status, startMs, partySize } of site) {
    if (startMs < checkedMs) continue;
    const row = rows.get(externalId);
    const found = {
      externalId,
      reservationId: row?.id ?? null,
      startMs,
      partySize,
    };
    if (!row) {
      if (status === 'booked') mismatches.push({ kind: 'missing', ...found });
      continue;
    }
    if (row.isFresh || row.isTaking) continue;
    const isSame =
      status === 'cancelled'
        ? isOver(row.status)
        : !isOver(row.status) &&
          row.startMs === startMs &&
          row.partySize === partySize;
    if (isSame) continue;
    const isMissed = await isBehind(row.id);
    // 入らなかった通知がある間は、店の変更の送信も待たせている（channel-outbound の catchUp）。知らせは閉じない
    if (row.isSending && !isMissed) continue;
    if (status === 'cancelled') mismatches.push({ kind: 'extra', ...found });
    else (isMissed ? mismatches : unsent).push({ kind: 'different', ...found });
  }
  const known = new Set(site.map(({ externalId }) => externalId));
  for (const row of ledger) {
    if (known.has(row.externalId) || row.isFresh || row.startMs < checkedMs) {
      continue;
    }
    const { externalId, id: reservationId, startMs, partySize } = row;
    mismatches.push({
      kind: 'extra',
      externalId,
      reservationId,
      startMs,
      partySize,
    });
  }
  return { mismatches, unsent };
}

const storedCheckOf = (config: unknown): StoredCheck | null =>
  (config as { check?: StoredCheck } | null)?.check ?? null;
/** 画面に出す直近の照合 */
export function lastCheckOf(config: unknown): ChannelCheck | null {
  const stored = storedCheckOf(config);
  if (!stored) return null;
  const { resentIds: _, ...check } = stored;
  return check;
}
