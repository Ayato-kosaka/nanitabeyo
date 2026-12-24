import { Injectable } from '@nestjs/common';
import {
  type addAccountInput,
  CONFIRMABLE_PLATFORMS,
  isSameAccount,
  MAX_SOCIAL_ACCOUNTS,
  parseSocialAccount,
  type SocialAccount,
  type SocialPlatform,
} from '@shared/contracts/storeVideos';
import type { z } from 'zod';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { DishMediaImportsService } from '../../dish-media-imports/dish-media-imports.service';
import { linkedRestaurant, personOf } from '../media/photos.service';
import { writeOwnerLink } from '../stores/store-publisher';

type Row = Prisma.restaurant_social_accountsGetPayload<object>;

/**
 * #2197 店の SNS のアカウント。
 *
 * 【設計】ここに書いたものは、店舗認証が済んだ店なら同じトランザクションで `restaurant_links` に写す
 * （一般向けの店のページのリンクはそちらを読む）。認証の前に登録した分は、認証が通ったときに
 * StorePublisher がまとめて写す。
 */
@Injectable()
export class SocialAccountsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly importer: DishMediaImportsService,
    private readonly audit: AuditService,
  ) {}

  async list(store: StoreContext): Promise<SocialAccount[]> {
    const rows = await this.transaction.db.restaurant_social_accounts.findMany({
      where: { owner_store_id: store.storeId, platform: { not: 'line' } },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toAccount);
  }

  async add(
    store: StoreContext,
    actor: ActorContext,
    input: z.output<typeof addAccountInput>,
  ): Promise<SocialAccount> {
    const restaurantId = linkedRestaurant(store);
    const account = parseSocialAccount(input.platform, input.account);
    if (!account) throw unprocessable('SOCIAL_ACCOUNT_INVALID');
    return this.transaction.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`social:${store.storeId}`}, 0))`;
      const rows = await tx.restaurant_social_accounts.findMany({
        where: { owner_store_id: store.storeId },
      });
      const same = rows.find(
        (row) =>
          row.platform === input.platform &&
          row.handle.toLowerCase() === account.handle.toLowerCase(),
      );
      if (same) return toAccount(same);
      if (rows.length >= MAX_SOCIAL_ACCOUNTS)
        throw unprocessable('TOO_MANY_ROWS', 'too many accounts', {
          max: MAX_SOCIAL_ACCOUNTS,
        });
      const row = await tx.restaurant_social_accounts.create({
        data: {
          restaurant_id: restaurantId,
          owner_store_id: store.storeId,
          platform: input.platform,
          handle: account.handle,
          url: account.url,
          created_by: personOf(actor),
        },
      });
      if (store.isVerified)
        await writeOwnerLink(tx, restaurantId, input.platform, account.url);
      await this.record(tx, store, 'social_account.added', row);
      return toAccount(row);
    });
  }

  /** 確認用コードを書いた投稿を読み、このアカウントの投稿なら «店舗のもの» と記録する */
  async confirm(
    store: StoreContext,
    accountId: string,
    url: string,
  ): Promise<SocialAccount> {
    const account = await this.find(this.transaction.db, store, accountId);
    const code = confirmCodeOf(account);
    if (account.verified_at || !code) return toAccount(account);
    // 投稿先への問い合わせは数秒かかる。トランザクションの外で行う
    const { response } = await this.importer.read(url);
    const refuse = (reason: string) =>
      unprocessable('SOCIAL_ACCOUNT_NOT_CONFIRMED', reason, { reason });
    if (response.status === 'unsupported') throw refuse('unsupported');
    if (response.status !== 'ok') throw refuse('unreadable');
    const { title, description, authorUrl } = response.metadata;
    if (!isSameAccount(toAccount(account), authorUrl))
      throw refuse('other_account');
    if (!`${title ?? ''}\n${description ?? ''}`.toUpperCase().includes(code))
      throw refuse('no_code');
    return this.transaction.run(async (tx) => {
      const row = await tx.restaurant_social_accounts.update({
        where: { id: accountId },
        data: {
          verified_at: new Date(),
          verified_by: 'profile_code',
          updated_at: new Date(),
        },
      });
      await this.record(tx, store, 'social_account.confirmed', row);
      return toAccount(row);
    });
  }

  async remove(store: StoreContext, accountId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const row = await this.find(tx, store, accountId);
      await tx.restaurant_social_accounts.delete({ where: { id: accountId } });
      if (store.isVerified)
        await tx.restaurant_links.deleteMany({
          where: {
            restaurant_id: row.restaurant_id,
            kind: row.platform,
            value: row.url,
            source: 'owner',
          },
        });
      await this.record(tx, store, 'social_account.removed', row);
    });
  }

  private async find(tx: Tx, store: StoreContext, id: string): Promise<Row> {
    const row = await tx.restaurant_social_accounts.findFirst({
      where: { id, owner_store_id: store.storeId },
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }

  private record = (tx: Tx, store: StoreContext, action: string, row: Row) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'social_account',
      targetId: row.id,
      detail: { platform: row.platform },
    });
}

/** 行の ID から作る。店舗が値を選べないので、ほかの人の投稿にたまたま含まれる言葉を使えない */
const confirmCodeOf = (row: Row): string | null =>
  (CONFIRMABLE_PLATFORMS as readonly string[]).includes(row.platform)
    ? `NB-${row.id.replaceAll('-', '').slice(0, 8).toUpperCase()}`
    : null;

const toAccount = (row: Row): SocialAccount => ({
  id: row.id,
  platform: row.platform as SocialPlatform,
  handle: row.handle,
  url: row.url,
  isConfirmed: row.verified_at !== null,
  confirmCode: row.verified_at ? null : confirmCodeOf(row),
});
