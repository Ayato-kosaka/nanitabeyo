import { Injectable } from '@nestjs/common';
import type { PostCampaignInput } from '@shared/contracts/ads';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { hasBusinessStores } from '../../restaurants/managed-store';

export type PostDisclosure = {
  /** 対価を出した店舗の名前。投稿者の申告で、店舗が分からないときは null */
  sponsorName: string | null;
};
type NewPost = { id: string; dishId: string; creatorUserId: string };

/**
 * #2197 投稿の «PR» の表示と、募集への参加（正本）。
 *
 * 【設計】
 * - 参加と «PR» は、投稿と同じトランザクションで書く。片方だけ残ると «報酬はあるが PR と出ない投稿» になる。
 * - «PR» は募集が終わっても消さない。機能フラグでも消えない。
 * - 参加できるのは、投稿の画面で募集を案内され、受け取りの登録を済ませた人だけ。
 *   店舗の関係者は対象にしない（自分の店舗の広告費を、自分で受け取れてしまう）。
 */
@Injectable()
export class PostDisclosures {
  constructor(private readonly transaction: BusinessTransaction) {}

  async attach(
    tx: Tx,
    post: NewPost,
    input: { campaign?: PostCampaignInput; isSponsored?: boolean },
  ): Promise<void> {
    if (!input.campaign && !input.isSponsored) return;
    if (!(await hasBusinessStores(tx))) return;
    if (input.campaign) await this.join(tx, post, input.campaign);
    if (!input.isSponsored) return;
    await tx.$executeRaw`
      INSERT INTO ads.disclosures (dish_media_id, reason, sponsor_restaurant_id)
      SELECT ${post.id}::uuid, 'self_declared', dsh.restaurant_id FROM dishes dsh WHERE dsh.id = ${post.dishId}::uuid
      ON CONFLICT (dish_media_id, reason) WHERE revoked_at IS NULL DO NOTHING`;
  }

  /** «PR» と表示する投稿。業務のスキーマが無い DB では空を返す */
  async of(ids: readonly string[]): Promise<Map<string, PostDisclosure>> {
    const { db } = this.transaction;
    if (ids.length === 0 || !(await hasBusinessStores(db))) return new Map();
    const rows = await db.$queryRaw<(PostDisclosure & { id: string })[]>`
      SELECT DISTINCT ON (dsc.dish_media_id) dsc.dish_media_id AS id, rst.name AS "sponsorName"
      FROM ads.disclosures dsc LEFT JOIN restaurants rst ON rst.id = dsc.sponsor_restaurant_id
      WHERE dsc.dish_media_id = ANY(${[...ids]}::uuid[]) AND dsc.revoked_at IS NULL
      ORDER BY dsc.dish_media_id, dsc.created_at`;
    return new Map(rows.map(({ id, sponsorName }) => [id, { sponsorName }]));
  }

  private async join(
    tx: Tx,
    { id, dishId, creatorUserId }: NewPost,
    { id: campaignId, isOptedOut }: PostCampaignInput,
  ): Promise<void> {
    await tx.$executeRaw`
      WITH joined AS (
        INSERT INTO ads.campaign_posts (campaign_id, dish_media_id, creator_user_id, is_opted_out, notified_at)
        SELECT cam.id, ${id}::uuid, ${creatorUserId}::uuid, ${isOptedOut}, now()
        FROM ads.campaigns cam
        JOIN business.stores sto ON sto.id = cam.store_id
        JOIN dishes dsh ON dsh.id = ${dishId}::uuid AND dsh.restaurant_id = cam.restaurant_id
        WHERE cam.id = ${campaignId}::uuid AND cam.status = 'active' AND now() >= cam.starts_at AND now() < cam.ends_at
          AND (${isOptedOut} OR EXISTS (SELECT 1 FROM ads.creator_accounts acc
            WHERE acc.user_id = ${creatorUserId}::uuid AND acc.status = 'active'))
          AND NOT EXISTS (SELECT 1 FROM business.members mem
            WHERE mem.organization_id = sto.organization_id AND mem.user_id = ${creatorUserId}::uuid AND mem.status = 'active')
        ON CONFLICT DO NOTHING
        RETURNING campaign_id, dish_media_id, is_opted_out
      )
      INSERT INTO ads.disclosures (dish_media_id, reason, sponsor_restaurant_id, campaign_id)
      SELECT jnd.dish_media_id, 'campaign', cam.restaurant_id, cam.id
      FROM joined jnd JOIN ads.campaigns cam ON cam.id = jnd.campaign_id
      WHERE NOT jnd.is_opted_out
      ON CONFLICT (dish_media_id, reason) WHERE revoked_at IS NULL DO NOTHING`;
  }
}
