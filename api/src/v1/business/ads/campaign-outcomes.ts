import {
  type CountedOutcome,
  judgeOutcomes,
  type Outcome,
} from '@shared/domain/ads/rewards';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';

type Row = Outcome & { campaignId: string };
/** `confirmedReason` は、確定した時点の判定。その後に運営が除外しても変わらない */
export type SettledOutcome = CountedOutcome & {
  confirmedReason: CountedOutcome['reason'];
};

/**
 * 募集ごとの成果を、判定つきで読む。店舗の成果の画面・運営の確認・精算が、すべてこれを使う
 * （別々に数えると、画面の来店数と精算の来店数が食い違う）。
 *
 * 【設計】
 * - 精算を確定した募集は、確定したときの記録から読む。いまの投稿や予約から数え直すと、投稿の削除によって
 *   確定した報酬の根拠が消え、不正な成果の除外もできなくなる。
 * - 数えるのは募集の期間中の «地図» と «予約»。来店は、期間中の予約によるものを、終了後 attribution_days まで。
 * - 対象の投稿から直接開いたものはその投稿に、そうでなければ、その人が最後に見た対象の投稿に数える。
 * - 投稿より前の成果、確定より前に削除した投稿、報酬を受け取らないと選んだ投稿は数えない。
 * - 来店の無かった予約（no_show）は成果にしない。来店へ訂正すると、また数える。
 */
export async function readOutcomes(
  db: Tx,
  campaignIds: readonly string[],
): Promise<Map<string, CountedOutcome[]>> {
  if (campaignIds.length === 0) return new Map();
  const settled = await readSettledOutcomes(db, campaignIds);
  const counted = await countOutcomes(
    db,
    campaignIds.filter((id) => !settled.has(id)),
  );
  return new Map(
    campaignIds.map((id) => [id, settled.get(id) ?? counted.get(id) ?? []]),
  );
}

/** 精算を確定した募集の成果。確定していない募集は、結果に入らない */
export async function readSettledOutcomes(
  db: Tx,
  campaignIds: readonly string[],
): Promise<Map<string, SettledOutcome[]>> {
  const rows = await db.$queryRaw<
    { campaignId: string; outcomes: SettledOutcome[] }[]
  >`
    SELECT stl.campaign_id AS "campaignId", COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', kept.id, 'kind', kept.kind, 'postId', kept."postId", 'creatorUserId', pst.creator_user_id,
        'atMs', extract(epoch FROM oev.occurred_at) * 1000, 'confirmedReason', kept.reason,
        'reason', CASE WHEN oev.invalid_reason = 'operator' THEN 'operator' ELSE kept.reason END
      ) ORDER BY oev.occurred_at, oev.id)
      FROM jsonb_to_recordset(stl.snapshot -> 'outcomes') AS kept(id uuid, kind text, "postId" uuid, reason text)
      JOIN ads.outcome_events oev ON oev.id = kept.id
      JOIN ads.campaign_posts pst ON pst.campaign_id = stl.campaign_id AND pst.dish_media_id = kept."postId"
    ), '[]') AS outcomes
    FROM ads.settlements stl
    WHERE stl.campaign_id = ANY(${[...campaignIds]}::uuid[]) AND stl.confirmed_at IS NOT NULL`;
  return new Map(
    rows.map(({ campaignId, outcomes }) => [campaignId, outcomes]),
  );
}

async function countOutcomes(
  db: Tx,
  campaignIds: readonly string[],
): Promise<Map<string, CountedOutcome[]>> {
  if (campaignIds.length === 0) return new Map();
  const rows = await db.$queryRaw<Row[]>`
    WITH camp AS (
      SELECT cam.id, cam.restaurant_id, cam.starts_at, cam.ends_at, sto.organization_id, sto.timezone,
        make_interval(days => rul.attribution_days) AS lookback
      FROM ads.campaigns cam
      JOIN ads.rule_versions rul ON rul.id = cam.rule_version_id
      JOIN business.stores sto ON sto.id = cam.store_id
      WHERE cam.id IN (${Prisma.join(campaignIds.map((id) => Prisma.sql`${id}::uuid`))})
    ), post AS (
      SELECT pst.campaign_id, pst.dish_media_id, pst.creator_user_id, pst.created_at
      FROM ads.campaign_posts pst JOIN dish_media med ON med.id = pst.dish_media_id
      WHERE pst.campaign_id IN (SELECT id FROM camp) AND NOT pst.is_opted_out AND med.deleted_at IS NULL
    ), happened AS (
      SELECT camp.*, oev.id AS event_id, oev.kind, oev.dish_media_id, oev.occurred_at,
        COALESCE(oev.invalid_reason, CASE WHEN oev.kind = 'reservation' AND res.status = 'no_show' THEN 'cancelled' END) AS invalid_reason,
        COALESCE(oev.actor_user_id, bkd.actor_user_id) AS actor_id, res.guest_id
      FROM camp
      JOIN ads.outcome_events oev ON oev.restaurant_id = camp.restaurant_id AND oev.occurred_at >= camp.starts_at
      LEFT JOIN ads.outcome_events bkd ON oev.kind = 'visit' AND bkd.dedupe_key = 'reservation:' || oev.reservation_id
      LEFT JOIN booking.reservations res ON res.id = oev.reservation_id
      WHERE (oev.kind IN ('map_open', 'reservation') AND oev.occurred_at < camp.ends_at)
        OR (oev.kind = 'visit' AND oev.occurred_at < camp.ends_at + camp.lookback
          AND bkd.occurred_at >= camp.starts_at AND bkd.occurred_at < camp.ends_at)
    )
    SELECT hap.id AS "campaignId", hap.event_id AS id, hap.kind, own.dish_media_id AS "postId",
      own.creator_user_id AS "creatorUserId", COALESCE(hap.actor_id, hap.guest_id)::text AS "actorKey",
      EXISTS (SELECT 1 FROM business.members mem WHERE mem.organization_id = hap.organization_id
        AND mem.user_id = hap.actor_id AND mem.status = 'active') AS "isStoreMember",
      hap.actor_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users usr WHERE usr.id = hap.actor_id)
        AND NOT EXISTS (SELECT 1 FROM dish_media_impressions old
          WHERE old.user_id = hap.actor_id AND old.created_at < hap.occurred_at - interval '1 day') AS "isNewAccount",
      extract(epoch FROM hap.occurred_at)::double precision * 1000 AS "atMs",
      (hap.occurred_at AT TIME ZONE hap.timezone)::date::text AS date, hap.invalid_reason AS "invalidReason"
    FROM happened hap
    CROSS JOIN LATERAL (
      SELECT pst.dish_media_id, pst.creator_user_id FROM post pst
      LEFT JOIN LATERAL (
        SELECT max(imp.created_at) AS seen_at FROM dish_media_impressions imp
        WHERE imp.dish_media_id = pst.dish_media_id AND imp.user_id = hap.actor_id
          AND imp.created_at <= hap.occurred_at AND imp.created_at >= hap.occurred_at - hap.lookback
      ) saw ON true
      WHERE pst.campaign_id = hap.id AND pst.created_at <= hap.occurred_at
        AND (pst.dish_media_id = hap.dish_media_id OR saw.seen_at IS NOT NULL)
      ORDER BY (pst.dish_media_id IS NOT DISTINCT FROM hap.dish_media_id) DESC, saw.seen_at DESC, pst.dish_media_id
      LIMIT 1
    ) own`;
  const grouped = new Map<string, Outcome[]>();
  for (const { campaignId, ...outcome } of rows) {
    grouped.set(campaignId, [...(grouped.get(campaignId) ?? []), outcome]);
  }
  return new Map(
    [...grouped].map(([id, outcomes]) => [id, judgeOutcomes(outcomes)]),
  );
}
