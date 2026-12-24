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
import type { BusinessPermission } from '@shared/domain/permissions';
import {
  BusinessContextService,
  type BusinessRequest,
  forbidden,
  notFound,
  PublicBusinessRoute,
  unauthenticated,
} from '../../core/business';
import {
  EMBED_SESSION_PREFIX,
  type EmbedCaller,
  EmbedService,
} from './embed.service';

const PERMISSION_KEY = 'partner:embed-permission';
type EmbedRequest = BusinessRequest & { embed?: EmbedCaller };

/** #2194 POS の画面の中で開いた台帳の接続（`Authorization: Embed …`）だけを通す */
@Injectable()
export class EmbedSessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly embed: EmbedService,
    private readonly context: BusinessContextService,
  ) {}

  async canActivate(execution: ExecutionContext): Promise<boolean> {
    const request = execution.switchToHttp().getRequest<EmbedRequest>();
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    if (scheme !== 'Embed' || !token?.startsWith(EMBED_SESSION_PREFIX)) {
      throw unauthenticated('UNAUTHENTICATED');
    }
    const caller = await this.embed.find(token);
    if (!caller) throw unauthenticated('BUSINESS_SESSION_EXPIRED');
    const { store, actor } = caller;
    const { storeId } = request.params;
    if (storeId && storeId !== store.storeId) throw notFound('STORE_NOT_FOUND');
    const permission = this.reflector.get<BusinessPermission | null>(
      PERMISSION_KEY,
      execution.getHandler(),
    );
    if (permission && !store.permissions.has(permission)) {
      throw forbidden('PERMISSION_DENIED', 'permission is missing', {
        permission,
      });
    }
    request.business = { actor, store };
    request.embed = caller;
    this.context.enter({ actor, store });
    return true;
  }
}

export const EmbedRoute = (permission: BusinessPermission | null) =>
  applyDecorators(
    PublicBusinessRoute('埋め込みの接続を EmbedSessionGuard で確かめる'),
    SetMetadata(PERMISSION_KEY, permission),
    UseGuards(EmbedSessionGuard),
  );

export const CurrentEmbed = createParamDecorator(
  (_data: unknown, execution: ExecutionContext): EmbedCaller => {
    const { embed } = execution.switchToHttp().getRequest<EmbedRequest>();
    if (!embed) throw new Error('EMBED_CONTEXT_MISSING');
    return embed;
  },
);
