import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import type { BusinessPermission } from '@shared/domain/permissions';
import type { ActorContext } from './actor';

export type OrganizationContext = {
  organizationId: string;
  permissions: ReadonlySet<BusinessPermission>;
};

/** `:storeId` の口で、権限を確かめた後に手に入る店 */
export type StoreContext = OrganizationContext & {
  storeId: string;
  /** 店舗マスターの ID。練習用の店・申請中の店は null */
  restaurantId: string | null;
  timezone: string;
  /** 練習用の店。客への連絡・決済・外部連携を実際には動かさない */
  isDemo: boolean;
  isVerified: boolean;
  status: 'active' | 'paused' | 'closed';
  /** この人・この店に開いている機能（business.feature_flags） */
  features: ReadonlySet<string>;
};

const CLS_KEY_ACTOR = 'businessActor';
const CLS_KEY_STORE = 'businessStore';
const CLS_KEY_ORGANIZATION = 'businessOrganization';
const CLS_KEY_DEVICE = 'businessDevicePermissions';

/**
 * #2194 いまの操作の «誰が・どの店で»。どの Service からも引ける。
 *
 * HTTP ではガードが入れる。定期処理・Cloud Tasks・AI の口のようにガードを通らない入口は、
 * `runAs(actor, fn)` で包む（包み忘れは `current()` が落とす。黙って «不明» で書かない）。
 */
@Injectable()
export class BusinessContextService {
  constructor(private readonly cls: ClsService) {}

  enter(context: {
    actor: ActorContext;
    store?: StoreContext;
    organization?: OrganizationContext;
    devicePermissions?: ReadonlySet<BusinessPermission>;
  }): void {
    this.cls.set(CLS_KEY_ACTOR, context.actor);
    this.cls.set(CLS_KEY_STORE, context.store);
    this.cls.set(CLS_KEY_ORGANIZATION, context.organization ?? context.store);
    this.cls.set(CLS_KEY_DEVICE, context.devicePermissions);
  }

  /** 共用端末で、PIN を入れればできる操作か（入れていないことだけが理由で断られているか） */
  needsPinFor(permission: BusinessPermission): boolean {
    return (
      this.currentActor().kind === 'device' &&
      !this.currentStore().permissions.has(permission) &&
      (this.cls
        .get<ReadonlySet<BusinessPermission> | undefined>(CLS_KEY_DEVICE)
        ?.has(permission) ??
        false)
    );
  }

  currentActor(): ActorContext {
    const actor = this.findActor();
    if (!actor) throw new Error('BUSINESS_ACTOR_MISSING');
    return actor;
  }

  findActor(): ActorContext | undefined {
    return this.cls.isActive()
      ? this.cls.get<ActorContext | undefined>(CLS_KEY_ACTOR)
      : undefined;
  }

  currentStore(): StoreContext {
    const store = this.cls.get<StoreContext | undefined>(CLS_KEY_STORE);
    if (!store) throw new Error('BUSINESS_STORE_MISSING');
    return store;
  }

  currentOrganization(): OrganizationContext {
    const organization = this.cls.get<OrganizationContext | undefined>(
      CLS_KEY_ORGANIZATION,
    );
    if (!organization) throw new Error('BUSINESS_ORGANIZATION_MISSING');
    return organization;
  }

  runAs<T>(actor: ActorContext, fn: () => Promise<T>): Promise<T> {
    return this.cls.run({ ifNested: 'inherit' }, () => {
      this.enter({ actor });
      return fn();
    });
  }
}
