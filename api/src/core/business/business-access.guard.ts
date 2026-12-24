import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { ClsService } from 'nestjs-cls';
import type { BusinessPermission } from '@shared/domain/permissions';
import { JWT_STRATEGY } from '../auth/auth.constants';
import type { RequestUser } from '../auth/auth.types';
import { CLS_KEY_USER_ID } from '../cls/cls.constants';
import { AppLoggerService } from '../logger/logger.service';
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
  conflict,
  forbidden,
  notFound,
  unauthenticated,
} from './business-error';
import { BusinessContextService } from './business-context';
import { findMissingSecondFactor } from './second-factor';
import { API_KEY_PREFIX } from './secrets';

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
 * 3. 切れたログイン     → 401 BUSINESS_SESSION_EXPIRED / DEVICE_REVOKED
 * 4. その店の人か       → 404 STORE_NOT_FOUND（あることも教えない）
 * 5. 開けている機能か    → 404 NOT_FOUND
 * 6. 権限             → 403 PERMISSION_DENIED（端末で人が未選択なら 401 STAFF_PIN_REQUIRED）
 * 7. 二段階の新しさ     → 403 SECOND_FACTOR_REQUIRED / SECOND_FACTOR_SETUP_REQUIRED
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
    private readonly logger: AppLoggerService,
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
    const { access, login, devicePermissions } = found;
    if (!access.isOrganizationActive) throw forbidden('ORGANIZATION_SUSPENDED');
    assertFeature(access.store.features, feature);

    if (!access.store.permissions.has(rule.permission)) {
      // «だれ？» を出せば通るかもしれない操作だけ、PIN を求める
      if (
        access.actor.kind === 'device' &&
        devicePermissions?.has(rule.permission)
      ) {
        throw unauthenticated('STAFF_PIN_REQUIRED');
      }
      throw permissionDenied(rule.permission);
    }
    if (login) {
      assertSecondFactor(
        login.state,
        rule.permission,
        access.requiresSecondFactor,
      );
    }
    if (access.store.status === 'closed' && !isReading(rule.permission)) {
      throw conflict('STORE_CLOSED');
    }
    if (
      rule.verifiedStoreOnly &&
      !access.store.isVerified &&
      !access.store.isDemo
    ) {
      throw conflict('STORE_NOT_VERIFIED');
    }
    this.enter(request, { ...access, login, devicePermissions });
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
      throw permissionDenied(rule.permission);
    }
    assertSecondFactor(
      found.login,
      rule.permission,
      found.requiresSecondFactor,
    );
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
    devicePermissions?: ReadonlySet<BusinessPermission>;
  } | null> {
    const [scheme, credential] = readAuthorization(request);
    if (scheme === 'device' && rule.allow.includes('device')) {
      const access = await this.authenticateDevice(request);
      return { access, devicePermissions: access.devicePermissions };
    }
    if (scheme === 'bearer' && credential.startsWith(API_KEY_PREFIX)) {
      const access = rule.allow.includes('api_key')
        ? await this.access.findApiKey(credential)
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

  private enter(
    request: BusinessRequest,
    found: NonNullable<BusinessRequest['business']>,
  ): void {
    const { actor, store, organization = store, login } = found;
    const { devicePermissions } = found;
    request.business = {
      actor,
      store,
      organization,
      login,
      devicePermissions,
    };
    this.context.enter({ actor, store, organization, devicePermissions });
    // 使った時刻は控え。書けなくても、本来の操作を止めない
    this.access
      .touch(actor, { login, staffSession: staffSessionOf(request) })
      .catch((error: Error) =>
        this.logger.warn('LastSeenUpdateFailed', 'BusinessAccessGuard', {
          name: error.name,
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

const isSameId = (a: unknown, b: string) =>
  String(a).toLowerCase() === b.toLowerCase();
const isReading = (permission: BusinessPermission) =>
  /:read(_|$)/.test(permission);

const permissionDenied = (permission: BusinessPermission) =>
  forbidden('PERMISSION_DENIED', 'permission is missing', { permission });

function assertAlive(login: LoginState): void {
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
  if (code) throw forbidden(code, 'second factor is required', { permission });
}
