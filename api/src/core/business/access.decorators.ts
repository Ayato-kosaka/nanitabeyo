import {
  applyDecorators,
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import type { BusinessPermission } from '@shared/domain/permissions';
import { BusinessAccessGuard } from './business-access.guard';
import {
  ACCESS_RULE_KEY,
  type AccessRule,
  type BusinessRequest,
  type CredentialKind,
  FEATURE_KEY,
} from './access.rule';

const access = (rule: AccessRule) =>
  applyDecorators(
    SetMetadata(ACCESS_RULE_KEY, rule),
    UseGuards(BusinessAccessGuard),
  );

/**
 * 店（`:storeId`）か事業者（`:organizationId`）の口。その範囲での権限を求める。
 *
 * 既定で通すのは «ログインした人» と «共用端末»。外部のシステムを通す口だけ
 * `{ allow: ['api_key'] }` を明示する。
 */
export const RequireBusinessPermission = (
  permission: BusinessPermission,
  options: {
    allow?: readonly CredentialKind[];
    /** 店舗認証の済んだ店だけ（公開・広告・決済など）。練習用の店は通す */
    verifiedStoreOnly?: boolean;
    /** 閉店した店舗にも許可する。営業再開の申請と、その画面の表示に必要なエンドポイントだけに付ける */
    allowsClosedStore?: boolean;
  } = {},
) =>
  access({
    kind: 'permission',
    permission,
    allow: options.allow ?? ['member', 'device'],
    verifiedStoreOnly: options.verifiedStoreOnly ?? false,
    allowsClosedStore: options.allowsClosedStore ?? false,
  });

/**
 * 店向けのログインだけを求める口（自分の一覧・事業者の登録）。匿名の利用者は通さない。
 * 共用端末からも開く口だけ `'device'` を足す。
 */
export const RequireBusinessLogin = (
  ...allow: readonly ('member' | 'device')[]
) => access({ kind: 'login', allow: allow.length > 0 ? allow : ['member'] });

/** 登録済みの共用端末だけを通す口（PIN・生存の知らせ） */
export const RequireDevice = () => access({ kind: 'device' });

/** 当社の運営だけを通す口。ほかの人には 404 */
export const RequireOperator = (role: 'admin' | 'support' = 'support') =>
  access({ kind: 'operator', role });

/**
 * 店向けのパスにあるが、鍵を求めない口（webhook・招待の表示など）。理由を必ず書く。
 * 何も付いていない口があると、起動時に落ちる（route-access.check.ts）
 */
export const PublicBusinessRoute = (reason: string) =>
  SetMetadata(ACCESS_RULE_KEY, { kind: 'public', reason } satisfies AccessRule);

/**
 * まだ全員に開けていない機能。`business.feature_flags` に行が無い人・店には 404 を返す
 * （403 だと、そういう機能があることを教えてしまう）。
 * `@RequireBusinessPermission` などと一緒に付ける。
 */
export const RequireFeature = (flag: string) => SetMetadata(FEATURE_KEY, flag);

const pick = <K extends 'actor' | 'store' | 'organization' | 'login'>(key: K) =>
  createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
    const found = ctx.switchToHttp().getRequest<BusinessRequest>().business?.[
      key
    ];
    if (!found) throw new Error(`BUSINESS_CONTEXT_MISSING:${key}`);
    return found;
  });

export const CurrentActor = pick('actor');
export const CurrentStore = pick('store');
export const CurrentOrganization = pick('organization');
export const CurrentLogin = pick('login');
