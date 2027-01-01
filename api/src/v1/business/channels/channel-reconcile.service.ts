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
import { ChannelLinks, isSameSite, linkOf } from './channel-links.service';
import { ChannelNotices } from './channel-notices.service';
import { ChannelOutboundService } from './channel-outbound.service';

const SHOWN = 20;
/** 店の変更は、操作の 1 分後に送る。これだけたっても残っていれば、サイトが受け付けていない */
const LATE_MS = 5 * 60_000;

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
  /** 最後に変わってから LATE_MS が過ぎた */
  isLate: boolean;
  /** 一覧を頼んだ後に、店の変更がサイトへ届いた。一覧には、その前の姿が載っていることがある */
  isJustSent: boolean;
};
/** 次の照合まで覚えておくこと。画面に出す分と同じ所に置く */
type StoredCheck = ChannelCheck & { resentIds: readonly string[] };

/**
 * #2194 サイトの予約と台帳の予約を、毎時突き合わせる。
 *
 * 【設計】通知は失われることがあり、失われたことに気づけるのは照合だけである。
 * - サイトのほうが新しい → 届かなかった通知として、いつもの入口から取り込む
 * - サイトの取り消しが、店の取り消しの届いた結果かもしれない → 台帳は取り消さず、受信箱に出す
 * - 店の変更がサイトに反映されていない → 1 回だけ送り直す
 * - 接続をやり直す前に送れなかった店の変更がある → サイトの変更を取り込んだ後に、いまの接続で送る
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

    const { recovered, unsure } = await this.takeMissed(row, site, listedAt);
    const carried = await this.outbound.carryOver(row);
    const ledger = await this.ledgerOf(row, site, checkedMs, listedAt);
    const { mismatches, unsent, unclear } = await compare(
      site,
      ledger,
      checkedMs,
      { unsure, carried },
      (id) => this.inbound.isBehind(row, id),
    );
    const last = storedCheckOf(row.config);
    const { mismatchSinceMs: sinceMs, unclearIds = [] } = memoOf(row.config);
    // 前の照合で送り直しても変わらなかったものは、もう送らずに人に見せる
    const wasResent = ({ externalId }: ChannelMismatch) =>
      !!last?.resentIds.includes(externalId);
    // 比べられないことが続けば、次を待たずに人に見せる。前の照合で見せたものも、比べられるまで見せておく
    const isStuck = ({ externalId }: ChannelMismatch) =>
      unclearIds.includes(externalId) ||
      !!last?.mismatches.some((item) => item.externalId === externalId);
    const resent = unsent.filter((item) => !wasResent(item));
    const rest = [
      ...mismatches,
      ...unsent.filter(wasResent),
      ...unclear.filter(isStuck),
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
      resentIds: [...unsent, ...unclear.filter(wasResent)].map(
        (item) => item.externalId,
      ),
    };
    const memo: Required<Memo> = {
      mismatchSinceMs: (last?.mismatchCount && sinceMs) || checkedMs,
      unclearIds: unclear.map((item) => item.externalId),
    };
    await this.transaction.db.$executeRaw`
      UPDATE booking.channel_connections SET config = config || ${JSON.stringify({ check, ...memo })}::jsonb
      WHERE id = ${row.id}::uuid`;
    if (rest.length === 0) {
      await this.notices.clear(row, 'channel_mismatch');
    } else {
      const { siteCount, ledgerCount, mismatchCount } = check;
      await this.notices.raise(
        row,
        'channel_mismatch',
        // 一度無くなった後に同じ不一致が起きたら、前の知らせとは別に出す
        [
          memo.mismatchSinceMs,
          rest.map(({ kind, externalId }) => [kind, externalId]),
        ],
        { siteCount, ledgerCount, mismatchCount },
      );
    }
    return check;
  }

  /**
   * サイトの姿が、届いた通知より新しいものを取り込む。`recovered` は入れられた件数。
   * `unsure` は、客が取り消したか決められず、取り込まなかった予約。控えると、サイトが予約ありに戻ったときの姿も、
   * 同じ revision なので取り込めなくなる
   */
  private async takeMissed(
    row: channel_connections,
    site: readonly ChannelBooking[],
    listedAt: string,
  ): Promise<{ recovered: number; unsure: ReadonlySet<string> }> {
    const received = await this.transaction.db.$queryRaw<
      { externalId: string; revision: number | null; heard: number }[]
    >`
      SELECT e.payload->>'externalId' AS "externalId", max((e.payload->>'revision')::float8) AS heard,
        max((e.payload->>'revision')::float8) FILTER (WHERE c.id = ${row.id}::uuid) AS revision
      FROM booking.inbound_events e JOIN booking.channel_connections c ON c.id = e.connection_id
      WHERE ${isSameSite(row)}
        AND e.payload->>'externalId' = ANY(${site.map(({ externalId }) => externalId)})
      GROUP BY 1`;
    const known = new Map(received.map((item) => [item.externalId, item]));
    const missed = site.filter(({ externalId, revision, status }) => {
      const last = known.get(externalId);
      if (last && last.revision !== null) return last.revision < revision;
      // 予約も取り消しも、どちらも届かなかったものは、台帳に書くことが無い。
      // #2393 接続をやり直す前に届いていた予約は、接続していない間の取り消しを台帳に入れる
      return status === 'booked' || (!!last && last.heard < revision);
    });
    const unsure = await this.cancelledByStore(
      row,
      missed.filter(({ status }) => status === 'cancelled'),
      listedAt,
    );
    let recovered = 0;
    for (const booking of missed) {
      const { externalId, revision } = booking;
      if (unsure.has(externalId)) continue;
      const { result } = await this.inbound.take(
        row,
        { id: `${LISTED}${externalId}:${revision}`, booking },
        listedAt,
      );
      if (result === 'processed') recovered += 1;
    }
    return { recovered, unsure };
  }

  /**
   * #2366 一覧で取り消し済みの予約のうち、店の取り消しが届いた結果かもしれないもの。客の取り消しとして台帳に入れると、
   * 店が取り消しを戻した予約が消える。つなぎ直す前の接続で送った取り消しも数える。
   *
   * 一覧を頼む前に届いた最後の変更より、後の版だけを見る（サイトは古い版を捨てる）。頼んだ後に届いたものと、
   * 届いたか分からないものは、一覧に載っていることも、いないこともある。
   * 店が戻したことも届いていれば、残りは客の取り消しである
   */
  private async cancelledByStore(
    connection: channel_connections,
    bookings: readonly ChannelBooking[],
    listedAt: string,
  ): Promise<ReadonlySet<string>> {
    if (bookings.length === 0) return new Set();
    const rows = await this.transaction.db.$queryRaw<{ externalId: string }[]>`
      SELECT DISTINCT external_id AS "externalId" FROM (
        SELECT u.external_id, u.version, u.status,
          max(u.version) FILTER (WHERE u.delivered_at <= ${listedAt}::timestamptz)
            OVER (PARTITION BY u.external_id) AS arrived
        FROM booking.outbound_updates u JOIN booking.channel_connections c ON c.id = u.connection_id
        WHERE ${isSameSite(connection)} AND u.external_id = ANY(${bookings.map(({ externalId }) => externalId)})) sent
      WHERE status IN ('cancelled', 'deleted') AND version >= COALESCE(arrived, version)`;
    return new Set(rows.map(({ externalId }) => externalId));
  }

  private ledgerOf(
    { id: connectionId, store_id: storeId }: channel_connections,
    site: readonly ChannelBooking[],
    checkedMs: number,
    listedAt: string,
  ): Promise<LedgerRow[]> {
    const at = new Date(checkedMs);
    return this.transaction.db.$queryRaw<LedgerRow[]>`
      SELECT r.id, r.external_id AS "externalId", r.status,
        (extract(epoch FROM r.start_at) * 1000)::float8 AS "startMs", r.party_size AS "partySize",
        r.updated_at >= ${at} AS "isFresh", r.updated_at < ${new Date(checkedMs - LATE_MS)} AS "isLate",
        EXISTS (SELECT 1 FROM booking.outbound_updates u WHERE u.connection_id = ${connectionId}::uuid
          AND u.external_id = r.external_id AND u.delivered_at >= ${listedAt}::timestamptz) AS "isJustSent",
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
 * 食い違い。unsent は «店の変更がサイトに反映されていない» もので、送り直せば直る。
 * unclear は、一覧を頼んだ後に店の変更が届いていて、一覧が古いだけかもしれないもの。送り直すと、届いた後に
 * 客が変えた内容を消すので、次の照合で比べる。ほかは人が確かめる。
 * `carried` は、接続をやり直す前に送れなかった店の変更を、これから送る予約。届いた後の照合で比べる。
 * `unsure` は、サイトの取り消しが客によるものか決められなかった予約。`isBehind` は、サイトの変更が台帳に入っていないか
 */
async function compare(
  site: readonly ChannelBooking[],
  ledger: readonly LedgerRow[],
  checkedMs: number,
  { unsure, carried }: Record<'unsure' | 'carried', ReadonlySet<string>>,
  isBehind: (reservationId: string) => Promise<boolean>,
): Promise<Record<'mismatches' | 'unsent' | 'unclear', ChannelMismatch[]>> {
  const rows = new Map(ledger.map((row) => [row.externalId, row]));
  const mismatches: ChannelMismatch[] = [];
  const unsent: ChannelMismatch[] = [];
  const unclear: ChannelMismatch[] = [];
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
    if (carried.has(externalId)) continue;
    // 客が取り消したかもしれない。次の照合で決まるまでの間も、人に見せる
    if (unsure.has(externalId) && !isOver(row.status)) {
      mismatches.push({ kind: 'extra', ...found });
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
    // 予約ありに戻せないサイトへは、送り直しが続く。送り終わるのを待つと、知らせる機会が無い
    const isWaiting = row.isSending && !(status === 'cancelled' && row.isLate);
    if (isWaiting && !isMissed) continue;
    const isCancelled = status === 'cancelled';
    const item = {
      kind: isCancelled ? 'extra' : 'different',
      ...found,
    } as const;
    if (isMissed) mismatches.push(item);
    else if (row.isJustSent) unclear.push(item);
    else (isCancelled ? mismatches : unsent).push(item);
  }
  const known = new Set(site.map(({ externalId }) => externalId));
  for (const row of ledger) {
    if (known.has(row.externalId) || row.isFresh || row.startMs < checkedMs) {
      continue;
    }
    const { externalId, id: reservationId, startMs, partySize } = row;
    (row.isJustSent ? unclear : mismatches).push({
      kind: 'extra',
      externalId,
      reservationId,
      startMs,
      partySize,
    });
  }
  return { mismatches, unsent, unclear };
}

const storedCheckOf = (config: unknown): StoredCheck | null =>
  (config as { check?: StoredCheck } | null)?.check ?? null;
/** 次の照合まで覚えておくことのうち、画面に出す分と別に置くもの */
type Memo = {
  /** 不一致が無い状態から、不一致が見つかった照合の時刻。続いている間は変わらない */
  mismatchSinceMs?: number;
  /** 一覧が古いかもしれず、比べなかった予約 */
  unclearIds?: readonly string[];
};
const memoOf = (config: unknown) => (config ?? {}) as Memo;
/** 画面に出す直近の照合 */
export function lastCheckOf(config: unknown): ChannelCheck | null {
  const stored = storedCheckOf(config);
  if (!stored) return null;
  const { resentIds: _, ...check } = stored;
  return check;
}
