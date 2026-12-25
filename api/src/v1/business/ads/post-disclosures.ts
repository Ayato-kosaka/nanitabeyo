import { Injectable } from '@nestjs/common';
import type { PostCampaignInput } from '@shared/contracts/ads';
import {
  type PrReason,
  SPONSOR_KINDS,
  type SponsorKind,
} from '@shared/domain/ads/disclosure';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { hasBusinessStores } from '../../restaurants/managed-store';
import { IS_SPONSORED_NOW } from './campaign-rows';

export type PostDisclosure = {
  /** 対価を出した店舗の名前。投稿者の申告で、店舗が分からないときは null */
  sponsorName: string | null;
  /** 表示の理由。古いものから並べる */
  reasons: PrReason[];
};
type NewPost = { id: string; dishId: string; creatorUserId: string };

/**
 * #2197 投稿の «PR» の表示と、募集への参加（正本）。
 *
 * 【設計】
 * - 募集の期間中の店舗への投稿は、参加の有無・登録の有無・店舗の関係者かどうか・受け付けの停止によらず、
 *   すべて «PR» とする（IS_SPONSORED_NOW）。報酬を受け取らない投稿も、広告費を支払っている店舗の投稿であることは
 *   変わらない。判定の根拠は basis に残す。
 * - 参加と «PR» は、投稿と同じトランザクションで書く。片方だけ残ると «報酬はあるが PR と出ない投稿» になる。
 * - «PR» は募集が終わっても消さない。機能フラグでも消えない。募集の前と後の投稿には付けない。
 * - 参加できるのは、投稿の画面で募集を案内され、受け取りの登録を済ませた人だけ。
 *   店舗の関係者は参加できない（自分の店舗の広告費を、自分で受け取れてしまう）。
 * - SNS の投稿を取り込んだものは対象にしない。このアプリの利用者が、募集に応じて投稿したものではない。
 */
@Injectable()
export class PostDisclosures {
  constructor(private readonly transaction: BusinessTransaction) {}

  /** 投稿に «PR» を付け、付けた内容を返す。投稿の直後の画面も、この値で «PR» を表示する */
  async attach(
    tx: Tx,
    post: NewPost,
    input: { campaign?: PostCampaignInput; sponsorKinds?: SponsorKind[] },
  ): Promise<PostDisclosure | null> {
    if (!(await hasBusinessStores(tx))) return null;
    if (input.campaign) await this.join(tx, post, input.campaign);
    await this.markCampaign(tx, post);
    if (input.sponsorKinds?.length) {
      const basis = JSON.stringify({ kinds: input.sponsorKinds });
      await tx.$executeRaw`
        INSERT INTO ads.disclosures (dish_media_id, reason, sponsor_restaurant_id, basis)
        SELECT ${post.id}::uuid, 'self_declared', dsh.restaurant_id, ${basis}::jsonb FROM dishes dsh WHERE dsh.id = ${post.dishId}::uuid
        ON CONFLICT (dish_media_id, reason) WHERE revoked_at IS NULL DO NOTHING`;
    }
    return (await this.of([post.id], tx)).get(post.id) ?? null;
  }

  /** «PR» と表示する投稿。業務のスキーマが無い DB では空を返す */
  async of(
    ids: readonly string[],
    db: Tx = this.transaction.db,
  ): Promise<Map<string, PostDisclosure>> {
    if (ids.length === 0 || !(await hasBusinessStores(db))) return new Map();
    const rows = await db.$queryRaw<
      {
        id: string;
        reason: string;
        kinds: SponsorKind[] | null;
        sponsorName: string | null;
      }[]
    >`
      SELECT dsc.dish_media_id AS id, dsc.reason, dsc.basis -> 'kinds' AS kinds, rst.name AS "sponsorName"
      FROM ads.disclosures dsc LEFT JOIN restaurants rst ON rst.id = dsc.sponsor_restaurant_id
      WHERE dsc.dish_media_id = ANY(${[...ids]}::uuid[]) AND dsc.revoked_at IS NULL
      ORDER BY dsc.dish_media_id, dsc.created_at, dsc.reason`;
    const result = new Map<string, PostDisclosure>();
    for (const { id, reason, kinds, sponsorName } of rows) {
      const found = result.get(id);
      result.set(id, {
        sponsorName: found?.sponsorName ?? sponsorName,
        reasons: [
          ...new Set([...(found?.reasons ?? []), ...toReasons(reason, kinds)]),
        ],
      });
    }
    return result;
  }

  private async join(
    tx: Tx,
    { id, dishId, creatorUserId }: NewPost,
    { id: campaignId, isOptedOut }: PostCampaignInput,
  ): Promise<void> {
    await tx.$executeRaw`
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
      ON CONFLICT DO NOTHING`;
  }

  /** 募集の期間中の店舗への投稿に «PR» を付ける。同じ店舗の募集は期間が重ならないので、該当は 1 件以下 */
  private async markCampaign(
    tx: Tx,
    { id, dishId, creatorUserId }: NewPost,
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO ads.disclosures (dish_media_id, reason, sponsor_restaurant_id, campaign_id, basis)
      SELECT ${id}::uuid, 'campaign', cam.restaurant_id, cam.id, jsonb_build_object('participation', CASE
        WHEN EXISTS (SELECT 1 FROM business.members mem WHERE mem.organization_id = sto.organization_id
          AND mem.user_id = ${creatorUserId}::uuid AND mem.status = 'active') THEN 'store_member'
        WHEN pst.is_opted_out THEN 'opted_out'
        WHEN pst.campaign_id IS NOT NULL THEN 'joined'
        WHEN cam.status <> 'active' THEN 'not_accepting'
        WHEN EXISTS (SELECT 1 FROM ads.creator_accounts acc
          WHERE acc.user_id = ${creatorUserId}::uuid AND acc.status = 'active') THEN 'not_selected'
        ELSE 'unregistered' END)
      FROM ads.campaigns cam
      JOIN business.stores sto ON sto.id = cam.store_id
      JOIN dishes dsh ON dsh.id = ${dishId}::uuid AND dsh.restaurant_id = cam.restaurant_id
      LEFT JOIN ads.campaign_posts pst ON pst.campaign_id = cam.id AND pst.dish_media_id = ${id}::uuid
      WHERE ${IS_SPONSORED_NOW}
      ON CONFLICT (dish_media_id, reason) WHERE revoked_at IS NULL DO NOTHING`;
  }
}

function toReasons(reason: string, kinds: SponsorKind[] | null): PrReason[] {
  if (reason === 'self_declared') {
    return SPONSOR_KINDS.filter((kind) => kinds?.includes(kind));
  }
  return [reason === 'campaign' ? 'campaign' : 'operator'];
}
