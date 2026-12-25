import { Injectable } from '@nestjs/common';
import type {
  AiAccessRequest,
  AiAnswer,
  aiAnswerInput,
} from '@shared/contracts/aiAccess';
import type { z } from 'zod';
import {
  type ActorContext,
  badRequest,
  type BusinessRequest,
  BusinessTransaction,
  forbidden,
  notFound,
} from '../../core/business';
import { BusinessAccessRepository } from '../../core/business/access.repository';
import { assertSecondFactorFor } from '../../v1/business/identity/login-factor';
import { MeService } from '../../v1/business/identity/me.service';
import { AuthorizationService } from '../oauth/authorization.service';
import { OAuthClients, toAiClient } from '../oauth/oauth-clients.service';
import { isLoopback } from '../oauth/redirect-uri';
import { AiConnections } from './ai-connections.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;
type Member = Extract<ActorContext, { kind: 'member' }>;
const PERMISSION = 'ai_connection:create';

/** #2281 AI サービスからの接続の要求に、店舗の担当者が答える */
@Injectable()
export class AiConsentService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly access: BusinessAccessRepository,
    private readonly me: MeService,
    private readonly authorization: AuthorizationService,
    private readonly clients: OAuthClients,
    private readonly connections: AiConnections,
  ) {}

  async describe(login: Login, requestId: string): Promise<AiAccessRequest> {
    const request = await this.find(requestId);
    const [client, { stores }] = await Promise.all([
      this.clients.findUsable(request.clientId),
      this.me.ofUser(login),
    ]);
    const redirect = new URL(request.redirectUri);
    return {
      client: toAiClient(client),
      redirectHost: redirect.hostname,
      isLocalRedirect: isLoopback(redirect),
      requestedScopes: request.scopes,
      expiresMs: request.expiresAt.getTime(),
      stores: stores
        .filter(
          (store) =>
            store.status !== 'closed' && store.permissions.includes(PERMISSION),
        )
        .map(({ id, name, organizationId, organizationName }) => ({
          id,
          name,
          organizationId,
          organizationName,
        })),
    };
  }

  async answer(
    login: Login,
    requestId: string,
    input: z.output<typeof aiAnswerInput>,
  ): Promise<AiAnswer> {
    const request = await this.find(requestId);
    if (!input.accept) {
      await this.transaction.run((tx) => this.close(tx, requestId));
      return { redirectTo: this.authorization.decline(request) };
    }
    if (input.scopes.some((scope) => !request.scopes.includes(scope))) {
      throw badRequest('VALIDATION_ERROR', 'scope was not requested');
    }
    const storeIds = [...new Set(input.storeIds)];
    const { member, organizationId } = await this.assertStores(login, storeIds);
    assertSecondFactorFor(login, PERMISSION);
    const client = await this.clients.findUsable(request.clientId);
    const redirectTo = await this.transaction.run(async (tx) => {
      await this.close(tx, requestId);
      const connectionId = await this.connections.create(tx, {
        member,
        organizationId,
        client: { id: client.id, name: client.display_name },
        storeIds,
        scopes: input.scopes,
      });
      return this.authorization.approve(tx, request, connectionId);
    });
    return { redirectTo };
  }

  /** 選択された店舗のすべてで、接続する権限を持つこと。1 つの接続は 1 つの会社の中だけ */
  private async assertStores(login: Login, storeIds: readonly string[]) {
    const found = await Promise.all(
      storeIds.map((storeId) => this.access.findMember(login, storeId)),
    );
    const stores = found.map((access) => {
      if (!access) throw notFound('STORE_NOT_FOUND');
      if (!access.isOrganizationActive) {
        throw forbidden('ORGANIZATION_SUSPENDED');
      }
      if (!access.store.permissions.has(PERMISSION)) {
        throw forbidden('PERMISSION_DENIED', undefined, {
          permission: PERMISSION,
        });
      }
      return access;
    });
    const [{ actor, store }] = stores;
    if (stores.some((a) => a.store.organizationId !== store.organizationId)) {
      throw badRequest('VALIDATION_ERROR', 'stores of one company only');
    }
    return { member: actor as Member, organizationId: store.organizationId };
  }

  private async find(requestId: string) {
    const request = await this.authorization.findRequest(
      this.transaction.db,
      requestId,
    );
    if (!request) throw notFound('AI_REQUEST_NOT_FOUND');
    return request;
  }

  private async close(
    tx: Parameters<AuthorizationService['close']>[0],
    requestId: string,
  ): Promise<void> {
    if (!(await this.authorization.close(tx, requestId))) {
      throw notFound('AI_REQUEST_NOT_FOUND');
    }
  }
}
