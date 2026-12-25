import type { ServerContext } from '@modelcontextprotocol/server';
import { Injectable } from '@nestjs/common';
import type { BusinessPermission } from '@shared/domain/permissions';
import {
  type ActorContext,
  AuditService,
  BusinessContextService,
  conflict,
  forbidden,
  notFound,
  type RequestOrigin,
  type StoreContext,
} from '../../core/business';
import {
  BusinessAccessRepository,
  type StoreAccess,
} from '../../core/business/access.repository';
import { BackgroundWrites } from '../../core/business/background-writes';
import { RateLimits } from '../server/rate-limits';
import { ToolRefusal } from '../server/tool-kit';

export type StoreSession = {
  store: StoreContext;
  actor: Extract<ActorContext, { kind: 'store_ai' }>;
};
type Need = { permission: BusinessPermission; writes?: boolean };

/**
 * #2281 道具 1 回ごとに、担当者の現在の権限と店舗の範囲を確かめ、その店舗として操作する。
 *
 * 【設計】店舗管理画面の @RequireBusinessPermission と同じ順で確かめる（店舗が見えるか → 事業者の停止 → 権限）。
 * 属していない店舗は «見つからない» と返し、断った操作は同じ監査に残す。
 */
@Injectable()
export class StoreSessions {
  constructor(
    private readonly access: BusinessAccessRepository,
    private readonly context: BusinessContextService,
    private readonly audit: AuditService,
    private readonly writes: BackgroundWrites,
    private readonly limits: RateLimits,
  ) {}

  async list(context: ServerContext): Promise<StoreAccess[]> {
    const { connectionId } = grantOf(context);
    await this.limits.take('read', connectionId);
    return this.access.findAiStores(connectionId);
  }

  async run<T>(
    context: ServerContext,
    storeId: string | undefined,
    need: Need,
    work: (session: StoreSession) => Promise<T>,
  ): Promise<T> {
    const { connectionId, origin } = grantOf(context);
    await this.limits.take(need.writes ? 'write' : 'read', connectionId);
    const found = await this.find(connectionId, storeId);
    const { store, isOrganizationActive } = found;
    const actor = found.actor as StoreSession['actor'];
    if (!isOrganizationActive) throw forbidden('ORGANIZATION_SUSPENDED');
    if (!store.permissions.has(need.permission)) {
      if (need.writes) {
        await this.audit.recordDenied(
          {
            organizationId: store.organizationId,
            storeId: store.storeId,
            permission: need.permission,
            actor,
          },
          origin,
        );
      }
      throw forbidden('PERMISSION_DENIED');
    }
    if (need.writes && store.status === 'closed') {
      throw conflict('STORE_CLOSED');
    }
    this.writes.start('LastSeenUpdateFailed', this.access.touch(actor, {}));
    return this.context.runIn(
      { actor, store, organization: store, origin },
      () => work({ store, actor }),
    );
  }

  /** 店舗の指定は、操作できる店舗が 1 つだけの場合に省略できる */
  private async find(
    connectionId: string,
    storeId: string | undefined,
  ): Promise<StoreAccess> {
    const stores = await this.access.findAiStores(connectionId, storeId);
    if (stores.length === 1) return stores[0];
    if (stores.length === 0) throw notFound('STORE_NOT_FOUND');
    throw new ToolRefusal(
      'store_required',
      '操作できる店舗が複数あります。list_stores で店舗を確認し、store_id を指定してください。',
    );
  }
}

type Grant = { connectionId: string; origin: RequestOrigin };
/** 接続の ID と要求の記録は、入口（business-mcp.controller.ts）が鍵を確かめたあとに付ける */
function grantOf(context: ServerContext): Grant {
  const extra = context.http?.authInfo?.extra as Partial<Grant> | undefined;
  if (!extra?.connectionId || !extra.origin) throw new Error('NO_AUTH_INFO');
  return { connectionId: extra.connectionId, origin: extra.origin };
}
