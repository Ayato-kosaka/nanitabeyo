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

/**
 * 共用端末で、ある操作が «そのままできる / だれかが PIN を入れればできる /
 * 店長が 1 回だけ許せばできる / 端末ではできない» のどれか
 */
export type DeviceAccess = (
  permission: BusinessPermission,
) => 'allow' | 'ask_operator' | 'ask_manager' | 'deny';

/** 店長の «この 1 回だけ» の許しの鍵と、いま来ている要求の中身 */
export type StepUpClaim = { tokenHash: string; bodyHash: string };

/** どこから来た要求か。監査にだけ残す */
export type RequestOrigin = {
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  sessionId: string | null;
};

const CLS_KEY_ACTOR = 'businessActor';
const CLS_KEY_STORE = 'businessStore';
const CLS_KEY_ORGANIZATION = 'businessOrganization';
const CLS_KEY_DEVICE = 'businessDeviceAccess';
const CLS_KEY_STEP_UP = 'businessStepUp';
const CLS_KEY_APPROVAL = 'businessApprovalId';
const CLS_KEY_ORIGIN = 'businessOrigin';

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
    deviceAccess?: DeviceAccess;
    stepUp?: StepUpClaim;
    approvalId?: string;
    origin?: RequestOrigin;
  }): void {
    this.cls.set(CLS_KEY_ACTOR, context.actor);
    this.cls.set(CLS_KEY_STORE, context.store);
    this.cls.set(CLS_KEY_ORGANIZATION, context.organization ?? context.store);
    this.cls.set(CLS_KEY_DEVICE, context.deviceAccess);
    this.cls.set(CLS_KEY_STEP_UP, context.stepUp);
    this.cls.set(CLS_KEY_APPROVAL, context.approvalId);
    this.cls.set(CLS_KEY_ORIGIN, context.origin);
  }

  /** 共用端末から来た要求でなければ undefined */
  deviceAccess(permission: BusinessPermission) {
    return this.find<DeviceAccess>(CLS_KEY_DEVICE)?.(permission);
  }

  stepUpClaim = () => this.find<StepUpClaim>(CLS_KEY_STEP_UP);
  approvalId = () => this.find<string>(CLS_KEY_APPROVAL);
  origin = () => this.find<RequestOrigin>(CLS_KEY_ORIGIN);

  currentActor(): ActorContext {
    const actor = this.findActor();
    if (!actor) throw new Error('BUSINESS_ACTOR_MISSING');
    return actor;
  }

  findActor(): ActorContext | undefined {
    return this.find<ActorContext>(CLS_KEY_ACTOR);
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
    return this.runIn({ actor }, fn);
  }

  /** 権限を確認した店舗ごと切り替える。同じ要求の中で複数の店舗を扱っても、互いに影響しない */
  runIn<T>(
    context: Parameters<BusinessContextService['enter']>[0],
    fn: () => Promise<T>,
  ): Promise<T> {
    return this.cls.run({ ifNested: 'inherit' }, () => {
      this.enter(context);
      return fn();
    });
  }

  private find<T>(key: string): T | undefined {
    return this.cls.isActive()
      ? (this.cls.get(key) as T | undefined)
      : undefined;
  }
}
