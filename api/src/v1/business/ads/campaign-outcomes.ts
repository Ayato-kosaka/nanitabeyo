import {
  judgeOutcomes,
  type JudgedOutcome,
  type Outcome,
} from '@shared/domain/ads/rewards';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';

type Row = Omit<Outcome, 'atMs'> & { campaignId: string; atMs: number };

/**
 * 募集ごとの成果を、判定つきで読む。店舗の成果の画面・運営の確認・精算が、すべてこれを使う
 * （別々に数えると、画面の来店数と精算の来店数が食い違う）。
 *
 * 【設計】
 * - 数えるのは募集の期間中の «地図» と «予約»。来店は、期間中の予約によるものを、終了後 attribution_days まで。
 * - 対象の投稿から直接開いたものはその投稿に、そうでなければ、その人が最後に見た対象の投稿に数える。
 * - 投稿より前の成果、削除した投稿、報酬を受け取らないと選んだ投稿は数えない。
 */
export async function readOutcomes(
  db: Tx,
  campaignIds: readonly string[],
): Promise<Map<string, JudgedOutcome[]>> {
  const result = new Map<string, JudgedOutcome[]>(
    campaignIds.map((id) => [id, []]),
  );
  if (campaignIds.length === 0) return result;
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
      SELECT camp.*, oev.id AS event_id, oev.kind, oev.dish_media_id, oev.occurred_at, oev.invalid_reason,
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
  for (const [id, outcomes] of grouped) result.set(id, judgeOutcomes(outcomes));
  return result;
}
