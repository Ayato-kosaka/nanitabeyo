import { Injectable } from '@nestjs/common';
import {
  type addAccountInput,
  isSameAccount,
  MAX_SOCIAL_ACCOUNTS,
  parseSocialAccount,
  type removeAccountInput,
  SOCIAL_PLATFORMS,
  type SocialAccount,
  type SocialPlatform,
} from '@shared/contracts/storeVideos';
import type { z } from 'zod';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { linkedRestaurant } from '../media/photos.service';
import type { DraftSocial } from '../stores/draft-links';
import { lockActiveStore, type LockedStore } from '../stores/store-lock';
import { isSameSocial, readSocial, writeSocial } from './store-social';

/**
 * #2197 / #2377 店舗の SNS のアカウント。保存する場所は store-social.ts。
 *
 * 【設計】
 * - 運営者の一覧には、公開データから取り込んだ SNS も含める。店舗が外せるようにするため。
 * - 認証済みの店舗が操作した後、鍵を待つ間に運営者が替わった場合は拒否する。下書きに保存すると、登録・取り外しが
 *   済んだと伝えたのに、店舗のページには反映されない。
 */
@Injectable()
export class SocialAccountsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async list(store: StoreContext): Promise<SocialAccount[]> {
    const social = await readSocial(this.transaction.db, {
      storeId: store.storeId,
      restaurantId: store.restaurantId,
      isOperator: store.isVerified,
    });
    return social.filter(isShown).map(toAccount);
  }

  async add(
    store: StoreContext,
    input: z.output<typeof addAccountInput>,
  ): Promise<SocialAccount> {
    linkedRestaurant(store);
    const { platform } = input;
    const account = parseSocialAccount(platform, input.account);
    if (!account) throw unprocessable('SOCIAL_ACCOUNT_INVALID');
    return this.transaction.run(async (tx) => {
      const locked = await this.lock(tx, store);
      const social = await readSocial(tx, locked);
      // 同じアカウントは 1 件にする。外したものを登録し直した場合は、表示に戻す
      const same = social.find(
        ({ kind, url }) =>
          kind === platform &&
          isSameAccount({ platform, handle: account.handle }, url),
      );
      if (same && !same.hidden) return toAccount(same);
      if (social.filter(isShown).length >= MAX_SOCIAL_ACCOUNTS)
        throw unprocessable('TOO_MANY_ROWS', 'too many accounts', {
          max: MAX_SOCIAL_ACCOUNTS,
        });
      const added = { kind: platform, url: same?.url ?? account.url };
      await writeSocial(tx, locked, added);
      await this.record(tx, store, 'social_account.added', platform);
      return toAccount(added);
    });
  }

  async remove(
    store: StoreContext,
    { platform, url }: z.output<typeof removeAccountInput>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const locked = await this.lock(tx, store);
      const account = { kind: platform, url };
      const social = await readSocial(tx, locked);
      if (!social.some((one) => !one.hidden && isSameSocial(one, account)))
        throw notFound('NOT_FOUND');
      await writeSocial(tx, locked, { ...account, hidden: true });
      await this.record(tx, store, 'social_account.removed', platform);
    });
  }

  private async lock(tx: Tx, store: StoreContext): Promise<LockedStore> {
    const locked = await lockActiveStore(tx, store.storeId);
    if (store.isVerified && !locked.isOperator)
      throw conflict('STORE_NOT_VERIFIED');
    return locked;
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    platform: SocialPlatform,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'social_account',
      detail: { platform },
    });
}

/** 画面に出す SNS。対応していない種類（LINE など）は、登録済みでも出さない */
const isShown = ({ kind, hidden }: DraftSocial): boolean =>
  !hidden && (SOCIAL_PLATFORMS as readonly string[]).includes(kind);

const toAccount = ({ kind, url }: DraftSocial): SocialAccount => {
  const platform = kind as SocialPlatform;
  return {
    platform,
    handle: parseSocialAccount(platform, url)?.handle ?? url,
    url,
  };
};
