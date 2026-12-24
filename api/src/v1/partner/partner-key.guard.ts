import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { PartnerScope } from '@shared/domain/partnerScopes';
import {
  BusinessContextService,
  PublicBusinessRoute,
} from '../../core/business';
import { BusinessAccessRepository } from '../../core/business/access.repository';
import { API_KEY_PREFIX } from '../../core/business/secrets';
import { clientIp } from '../../core/business/throttle';
import {
  configOf,
  type PartnerCaller,
  PartnerConnections,
} from './partner-connections';
import { problem } from './partner.problem';
import { RateLimiter } from './rate-limit';

const SCOPE_KEY = 'partner:scope';
type PartnerRequest = Request & { partner?: PartnerCaller };

/**
 * #2194 POS の接続キーだけを通す。順番: キー → 接続（停止・店舗の閉店）→ 範囲 → 回数。
 *
 * 【設計】店舗のログイン・共用端末と同じ判定（BusinessAccessGuard）に混ぜない。
 * 接続キーで開けるのは /v1/partner だけ、と 1 か所で言い切れる形にする。
 */
@Injectable()
export class PartnerKeyGuard implements CanActivate {
  private readonly limiter = new RateLimiter();

  constructor(
    private readonly reflector: Reflector,
    private readonly access: BusinessAccessRepository,
    private readonly connections: PartnerConnections,
    private readonly context: BusinessContextService,
  ) {}

  async canActivate(execution: ExecutionContext): Promise<boolean> {
    const request = execution.switchToHttp().getRequest<PartnerRequest>();
    const [scheme, key] = (request.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !key?.startsWith(API_KEY_PREFIX)) {
      throw problem('invalid_key');
    }
    const found = await this.access.findApiKey(key, clientIp(request));
    if (!found || found.actor.kind !== 'api_key') throw problem('invalid_key');
    const { actor, store } = found;
    const link = await this.connections.findByKey(actor.apiKeyId);
    if (!link) throw problem('invalid_key');
    const isOpen =
      found.isOrganizationActive &&
      store.status !== 'closed' &&
      (link.status === 'active' || link.status === 'error');
    if (!isOpen) throw problem('connection_disabled');

    const scope = this.reflector.get<PartnerScope | null>(
      SCOPE_KEY,
      execution.getHandler(),
    );
    if (scope && !actor.scopes.includes(scope)) {
      throw problem('scope_missing', { detail: scope });
    }
    const config = configOf(link);
    const wait = this.limiter.take(link.id, config.limits);
    if (wait !== null) {
      throw problem('rate_limited', { retryAfterSeconds: wait });
    }
    this.context.enter({ actor, store });
    request.partner = {
      store,
      link,
      config,
      apiKeyId: actor.apiKeyId,
      scopes: actor.scopes,
    };
    void this.access.touch(actor, {}).catch(() => undefined);
    return true;
  }
}

/** POS の接続キーで呼ぶ API。scope が null なら、どの接続キーでもよい */
export const PartnerRoute = (scope: PartnerScope | null) =>
  applyDecorators(
    PublicBusinessRoute('POS の接続キーを PartnerKeyGuard で確かめる'),
    SetMetadata(SCOPE_KEY, scope),
    UseGuards(PartnerKeyGuard),
  );

export const CurrentPartner = createParamDecorator(
  (_data: unknown, execution: ExecutionContext): PartnerCaller => {
    const { partner } = execution.switchToHttp().getRequest<PartnerRequest>();
    if (!partner) throw new Error('PARTNER_CONTEXT_MISSING');
    return partner;
  },
);
