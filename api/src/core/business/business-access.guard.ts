import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { ClsService } from 'nestjs-cls';
import {
  isAllowedAfterClosing,
  type BusinessPermission,
} from '@shared/domain/permissions';
import { JWT_STRATEGY } from '../auth/auth.constants';
import type { RequestUser } from '../auth/auth.types';
import { CLS_KEY_REQUEST_ID, CLS_KEY_USER_ID } from '../cls/cls.constants';
import {
  BusinessAccessRepository,
  type Login,
  type LoginState,
  type StoreAccess,
} from './access.repository';
import {
  ACCESS_RULE_KEY,
  type AccessRule,
  type BusinessRequest,
  FEATURE_KEY,
} from './access.rule';
import {
  apiError,
  conflict,
  forbidden,
  notFound,
  unauthenticated,
} from './business-error';
import type { ActorContext } from './actor';
import { AuditService } from './audit.service';
import { BackgroundWrites } from './background-writes';
import {
  BusinessContextService,
  type DeviceAccess,
  type RequestOrigin,
  type StepUpClaim,
} from './business-context';
import { contentHash } from './content-hash';
import { findMissingSecondFactor } from './second-factor';
import { API_KEY_PREFIX, hashSecret } from './secrets';

/** ログインのトークンの検証だけを借りる。断り方は下の形に揃える */
const JwtGuard = AuthGuard(JWT_STRATEGY);

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type PermissionRule = Extract<AccessRule, { kind: 'permission' }>;
type User = Login & { email: string | null };

/**
 * #2194 店向けの口の門番。順番に意味がある（早い段で断るほど、教える情報が少ない）。
 *
 * 1. 鍵そのもの        → 401 UNAUTHENTICATED
 * 2. 匿名の利用者      → 403 BUSINESS_ANONYMOUS_NOT_ALLOWED
 * 3. 切れたログイン     → 401 BUSINESS_SESSION_EXPIRED。止めたログイン → BUSINESS_SESSION_REVOKED / DEVICE_REVOKED
 * 4. その店の人か       → 404 STORE_NOT_FOUND（あることも教えない）
 * 5. 開けている機能か    → 404 NOT_FOUND
 * 6. 権限             → 403 PERMISSION_DENIED
 *    共用端末では、人が未選択なら 401 STAFF_PIN_REQUIRED、店長の許しが要るなら 403 STEP_UP_REQUIRED
 * 7. 二段階の新しさ     → 403 SECOND_FACTOR_REQUIRED / 409 SECOND_FACTOR_SETUP_REQUIRED
 * 8. 店の状態          → 409 STORE_CLOSED / STORE_NOT_VERIFIED
 */
@Injectable()
export class BusinessAccessGuard implements CanActivate {
  private readonly jwt = new JwtGuard();

  constructor(
    private readonly reflector: Reflector,
    private readonly access: BusinessAccessRepository,
    private readonly context: BusinessContextService,
    private readonly cls: ClsService,
    private readonly audit: AuditService,
    private readonly writes: BackgroundWrites,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const read = <T>(key: string) =>
      this.reflector.getAllAndOverride<T | undefined>(key, targets);
    const rule = read<AccessRule>(ACCESS_RULE_KEY);
    const feature = read<string>(FEATURE_KEY);
    if (!rule) throw new Error('BUSINESS_ACCESS_RULE_MISSING');

    const request = ctx.switchToHttp().getRequest<BusinessRequest>();
    switch (rule.kind) {
      case 'public':
        return true;
      case 'login':
        if (rule.allow.includes('device') && schemeOf(request) === 'device') {
          await this.enterAsDevice(request, feature);
        } else {
          await this.enterAsUser(ctx, request, feature);
        }
        return true;
      case 'operator':
        await this.enterAsOperator(ctx, request, rule.role, feature);
        return true;
      case 'device':
        await this.enterAsDevice(request, feature);
        return true;
      case 'permission':
        if (request.params.storeId !== undefined) {
          await this.enterStore(ctx, request, rule, feature);
        } else {
          await this.enterOrganization(ctx, request, rule);
        }
        return true;
    }
  }

  // ---- 口の種類ごと ----

  private async enterAsUser(
    ctx: ExecutionContext,
    request: BusinessRequest,
    feature: string | undefined,
  ): Promise<void> {
    const user = await this.authenticateUser(ctx);
    const state = await this.access.findLogin(user);
    assertAlive(state);
    await this.assertUserFeature(user, feature);
    this.enter(request, {
      actor: { kind: 'user', userId: user.userId, email: user.email },
      login: { ...user, state },
    });
  }

  private async enterAsOperator(
    ctx: ExecutionContext,
    request: BusinessRequest,
    required: 'admin' | 'support',
    feature: string | undefined,
  ): Promise<void> {
    const user = await this.authenticateUser(ctx);
    const [role, state] = await Promise.all([
      this.access.findOperator(user.userId),
      this.access.findLogin(user),
    ]);
    if (!role || (required === 'admin' && role !== 'admin')) {
      throw notFound('NOT_FOUND');
    }
    assertAlive(state);
    assertSecondFactor(state, null, true);
    await this.assertUserFeature(user, feature);
    this.enter(request, {
      actor: { kind: 'operator', userId: user.userId, role },
      login: { ...user, state },
    });
  }

  private async enterAsDevice(
    request: BusinessRequest,
    feature: string | undefined,
  ): Promise<void> {
    const found = await this.authenticateDevice(request);
    const { storeId } = request.params;
    if (storeId !== undefined && !isSameId(storeId, found.store.storeId)) {
      throw notFound('STORE_NOT_FOUND');
    }
    if (!found.isOrganizationActive) throw forbidden('ORGANIZATION_SUSPENDED');
    assertFeature(found.store.features, feature);
    this.enter(request, found);
  }

  private async enterStore(
    ctx: ExecutionContext,
    request: BusinessRequest,
    rule: PermissionRule,
    feature: string | undefined,
  ): Promise<void> {
    const storeId = String(request.params.storeId);
    const found = await this.findStoreAccess(ctx, request, rule, storeId);
    // 鍵が指す店と URL の店が違う・担当でない・そもそも無い は、どれも «無い» と返す
    if (!found || !isSameId(found.access.store.storeId, storeId)) {
      throw notFound('STORE_NOT_FOUND');
    }
    const { access, login, deviceAccess } = found;
    if (!access.isOrganizationActive) throw forbidden('ORGANIZATION_SUSPENDED');
    assertFeature(access.store.features, feature);

    let approvalId: string | undefined;
    if (!access.store.permissions.has(rule.permission)) {
      const way = deviceAccess?.(rule.permission);
      if (way === 'ask_operator') throw unauthenticated('STAFF_PIN_REQUIRED');
      if (way === 'ask_manager') {
        approvalId = await this.redeemStepUp(request, storeId, rule.permission);
      } else {
        this.recordDenied(
          request,
          { actor: access.actor, login },
          access.store,
          rule.permission,
        );
        throw permissionDenied(rule.permission);
      }
    }
    if (login) {
      assertSecondFactor(
        login.state,
        rule.permission,
        access.requiresSecondFactor,
      );
    }
    if (
      access.store.status === 'closed' &&
      !rule.allowsClosedStore &&
      !isAllowedAfterClosing(rule.permission)
    ) {
      throw conflict('STORE_CLOSED');
    }
    if (
      rule.verifiedStoreOnly &&
      !access.store.isVerified &&
      !access.store.isDemo
    ) {
      throw conflict('STORE_NOT_VERIFIED');
    }
    this.enter(request, { ...access, login, deviceAccess }, approvalId);
  }

  private async enterOrganization(
    ctx: ExecutionContext,
    request: BusinessRequest,
    rule: PermissionRule,
  ): Promise<void> {
    const organizationId = String(request.params.organizationId ?? '');
    const user = await this.authenticateUser(ctx);
    const found = UUID.test(organizationId)
      ? await this.access.findOrganizationMember(user, organizationId)
      : null;
    if (!found) throw notFound('ORGANIZATION_NOT_FOUND');
    assertAlive(found.login);
    if (!found.isOrganizationActive) throw forbidden('ORGANIZATION_SUSPENDED');
    if (!found.organization.permissions.has(rule.permission)) {
      this.recordDenied(
        request,
        { actor: found.actor, login: user },
        found.organization,
        rule.permission,
      );
      throw permissionDenied(rule.permission);
    }
    assertSecondFactor(
      found.login,
      rule.permission,
      found.requiresSecondFactor,
    );
    if (rule.permission === 'payout_account:write') {
      // 乗っ取った人が、オーナーになった直後に売上の受取先を変えられないように（どの口から来ても同じ）
      const until = await this.access.findPayoutLock(organizationId);
      if (until) {
        throw conflict('PAYOUT_LOCKED', undefined, {
          until: until.toISOString(),
        });
      }
    }
    this.enter(request, {
      actor: found.actor,
      organization: found.organization,
      login: { ...user, state: found.login },
    });
  }

  // ---- 鍵の確かめ ----

  /** 1 つの口が受ける鍵の種類は決め打ち。ほかの種類は «鍵が無い» と同じに断る */
  private async findStoreAccess(
    ctx: ExecutionContext,
    request: BusinessRequest,
    rule: PermissionRule,
    storeId: string,
  ): Promise<{
    access: StoreAccess;
    login?: User & { state: LoginState };
    deviceAccess?: DeviceAccess;
  } | null> {
    const [scheme, credential] = readAuthorization(request);
    if (scheme === 'device' && rule.allow.includes('device')) {
      const access = await this.authenticateDevice(request);
      return { access, deviceAccess: access.deviceAccess };
    }
    if (scheme === 'bearer' && credential.startsWith(API_KEY_PREFIX)) {
      const access = rule.allow.includes('api_key')
        ? await this.access.findApiKey(credential, request.ip ?? null)
        : null;
      if (!access) throw unauthenticated('UNAUTHENTICATED');
      return { access };
    }
    if (!rule.allow.includes('member')) {
      throw unauthenticated('UNAUTHENTICATED');
    }
    const user = await this.authenticateUser(ctx);
    const access = UUID.test(storeId)
      ? await this.access.findMember(user, storeId)
      : null;
    if (!access) return null;
    assertAlive(access.login);
    return { access, login: { ...user, state: access.login } };
  }

  private async authenticateUser(ctx: ExecutionContext): Promise<User> {
    const request = ctx
      .switchToHttp()
      .getRequest<BusinessRequest & { user?: RequestUser }>();
    if (schemeOf(request) !== 'bearer') {
      throw unauthenticated('UNAUTHENTICATED');
    }
    try {
      await this.jwt.canActivate(ctx);
    } catch {
      throw unauthenticated('UNAUTHENTICATED');
    }
    const user = request.user;
    const sessionId = user?.rawClaims?.session_id ?? '';
    if (!user?.isFromTrustedIssuer || !UUID.test(sessionId)) {
      throw unauthenticated('UNAUTHENTICATED');
    }
    // 印そのものが無いトークンも匿名として断る（«匿名でない» と言い切れたときだけ通す）
    if (user.isAnonymous !== false) {
      throw forbidden('BUSINESS_ANONYMOUS_NOT_ALLOWED');
    }
    this.cls.set(CLS_KEY_USER_ID, user.id);
    return { userId: user.id, sessionId, email: user.email ?? null };
  }

  private async authenticateDevice(request: BusinessRequest) {
    const [scheme, token] = readAuthorization(request);
    if (scheme !== 'device') throw unauthenticated('UNAUTHENTICATED');
    const found = await this.access.findDevice(token, staffSessionOf(request));
    if (!found) throw unauthenticated('UNAUTHENTICATED');
    // 外された端末は、中に残した控えを消してから «登録し直し» へ進む。だから 401 の中で見分ける
    if (found.isRevoked) throw unauthenticated('DEVICE_REVOKED');
    return found;
  }

  private async assertUserFeature(
    user: User,
    feature: string | undefined,
  ): Promise<void> {
    if (!feature) return;
    assertFeature(await this.access.findUserFeatures(user.userId), feature);
  }

  /** 店長の «この 1 回だけ» の許しを使う。無ければ、画面は店長の PIN を聞いて同じ要求を送り直す */
  private async redeemStepUp(
    request: BusinessRequest,
    storeId: string,
    permission: BusinessPermission,
  ): Promise<string> {
    const claim = stepUpClaimOf(request);
    const approval =
      claim &&
      (await this.access.redeemApproval({ storeId, permission, claim }));
    if (!approval) {
      throw forbidden('STEP_UP_REQUIRED', 'ask the manager', { permission });
    }
    return approval.id;
  }

  /** 権限の無い操作が続いていることに気づけるように残す。書けなくても、断ることは変わらない */
  private recordDenied(
    request: BusinessRequest,
    { actor, login }: { actor: ActorContext; login?: Login },
    target: { organizationId: string; storeId?: string },
    permission: BusinessPermission,
  ): void {
    if (isReading(permission)) return;
    this.writes.start(
      'AuditWriteFailed',
      this.audit.recordDenied(
        { ...target, permission, actor },
        originOf(request, login?.sessionId ?? null, this.cls),
      ),
    );
  }

  private enter(
    request: BusinessRequest,
    found: NonNullable<BusinessRequest['business']>,
    approvalId?: string,
  ): void {
    const { actor, store, organization = store, login, deviceAccess } = found;
    request.business = { actor, store, organization, login, deviceAccess };
    this.context.enter({
      actor,
      store,
      organization,
      deviceAccess,
      approvalId,
      stepUp: deviceAccess && stepUpClaimOf(request),
      origin: originOf(request, login?.sessionId ?? null, this.cls),
    });
    // 使った時刻は控え。書けなくても、本来の操作を止めない
    this.writes.start(
      'LastSeenUpdateFailed',
      this.access.touch(actor, {
        login,
        staffSession: staffSessionOf(request),
      }),
    );
  }
}

/** `Authorization: Bearer <...>` / `Authorization: Device <...>` */
function readAuthorization(request: BusinessRequest): [string, string] {
  const [scheme = '', credential = ''] = (request.headers.authorization ?? '')
    .trim()
    .split(/\s+/);
  return [credential ? scheme.toLowerCase() : '', credential];
}
const schemeOf = (request: BusinessRequest) => readAuthorization(request)[0];
const staffSessionOf = (request: BusinessRequest) => {
  const header = request.headers['x-staff-session'];
  return typeof header === 'string' && header !== '' ? header : null;
};

/** 許しは «この要求そのもの» に付く。中身を差し替えて使い回せない */
export const stepUpHash = (method: string, path: string, body: unknown) =>
  contentHash([method.toUpperCase(), path, body ?? null]);
const stepUpClaimOf = (request: BusinessRequest): StepUpClaim | undefined => {
  const token = request.headers['x-step-up'];
  if (typeof token !== 'string' || token === '') return undefined;
  return {
    tokenHash: hashSecret(token),
    bodyHash: stepUpHash(request.method, request.originalUrl, request.body),
  };
};

/** 監査に残す «どこから»。AI サービスの入口（mcp）も、同じ形で残す */
export const originOf = (
  request: BusinessRequest,
  sessionId: string | null,
  cls: ClsService,
): RequestOrigin => ({
  requestId: cls.get<string | undefined>(CLS_KEY_REQUEST_ID) ?? null,
  ip: request.ip ?? null,
  userAgent: request.headers['user-agent']?.slice(0, 300) ?? null,
  sessionId,
});

const isSameId = (a: unknown, b: string) =>
  String(a).toLowerCase() === b.toLowerCase();
const isReading = (permission: BusinessPermission) =>
  /:read(_|$)/.test(permission);

const permissionDenied = (permission: BusinessPermission) =>
  forbidden('PERMISSION_DENIED', 'permission is missing', { permission });

function assertAlive(login: LoginState): void {
  if (login.isRevoked) throw unauthenticated('BUSINESS_SESSION_REVOKED');
  if (login.isEnded) throw unauthenticated('BUSINESS_SESSION_EXPIRED');
}
function assertFeature(
  features: ReadonlySet<string>,
  feature: string | undefined,
): void {
  if (feature && !features.has(feature)) throw notFound('NOT_FOUND');
}
function assertSecondFactor(
  login: LoginState,
  permission: BusinessPermission | null,
  isRequiredForAll: boolean,
): void {
  const code = findMissingSecondFactor(login, { permission, isRequiredForAll });
  if (code) throw apiError(code, 'second factor is required', { permission });
}
