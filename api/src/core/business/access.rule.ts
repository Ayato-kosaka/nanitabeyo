import type { Request } from 'express';
import type { BusinessPermission } from '@shared/domain/permissions';
import type { Login, LoginState } from './access.repository';
import type { ActorContext } from './actor';
import type {
  DeviceAccess,
  OrganizationContext,
  StoreContext,
} from './business-context';

/** その口に来てよい鍵の種類。1 つの口が何でも受けない（POS の鍵で設定を変えられる、を防ぐ） */
export type CredentialKind = 'member' | 'device' | 'api_key';

export type AccessRule =
  | {
      kind: 'permission';
      permission: BusinessPermission;
      allow: readonly CredentialKind[];
      verifiedStoreOnly: boolean;
      allowsClosedStore: boolean;
    }
  | { kind: 'login'; allow: readonly ('member' | 'device')[] }
  | { kind: 'device' }
  | { kind: 'operator'; role: 'admin' | 'support' }
  | { kind: 'public'; reason: string };

export const ACCESS_RULE_KEY = 'business:access';
export const FEATURE_KEY = 'business:feature';

export type BusinessRequest = Request & {
  business?: {
    actor: ActorContext;
    store?: StoreContext;
    organization?: OrganizationContext;
    /** ログインした人の口だけ。二段階の登録と確認が使う */
    login?: Login & { state: LoginState; email: string | null };
    /** 共用端末から来たときだけ */
    deviceAccess?: DeviceAccess;
  };
};
