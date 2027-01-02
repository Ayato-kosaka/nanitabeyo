import { Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  type AiAccessRequest,
  type AiAnswer,
  aiAnswerInput,
  type AiConnections as AiConnectionList,
  aiRequestIdSchema,
} from '@shared/contracts/aiAccess';
import type { z } from 'zod';
import {
  type ActorContext,
  type BusinessRequest,
  CurrentActor,
  CurrentLogin,
  CurrentStore,
  IdParam,
  notFound,
  RequireBusinessLogin,
  RequireBusinessPermission,
  type StoreContext,
  ThrottleAuth,
  ZodBody,
} from '../../core/business';
import { aiServiceUrls } from '../mcp.config';
import { AiConnections } from './ai-connections.service';
import { AiConsentService } from './ai-consent.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;
type Member = Extract<ActorContext, { kind: 'member' }>;

/** #2281 AI サービスからの接続の要求への回答。要求の ID は推測できない値で、本人のログインと権限を別に確かめる */
@Controller('v1/business/me/ai-requests')
export class AiConsentController {
  constructor(private readonly consent: AiConsentService) {}

  @Get(':requestId')
  @RequireBusinessLogin()
  @ThrottleAuth()
  describe(
    @CurrentLogin() login: Login,
    @Param('requestId') requestId: string,
  ): Promise<AiAccessRequest> {
    return this.consent.describe(login, readRequestId(requestId));
  }

  @Post(':requestId/answer')
  @HttpCode(200)
  @RequireBusinessLogin()
  @ThrottleAuth()
  answer(
    @CurrentLogin() login: Login,
    @Param('requestId') requestId: string,
    @ZodBody(aiAnswerInput) input: z.output<typeof aiAnswerInput>,
  ): Promise<AiAnswer> {
    return this.consent.answer(login, readRequestId(requestId), input);
  }
}

/**
 * #2281 店舗の設定「AI サービスとの接続」。
 *
 * 【設計】接続する権限（ai_connection:create）を求めない。役割が下がった後や、二段階認証を行えないときも、
 * 自分の接続を確認して解除できるようにする。ほかの担当者の接続は ai_connection:manage を持つ人だけが扱える。
 */
@Controller('v1/business/stores/:storeId/ai-connections')
export class AiConnectionsController {
  constructor(private readonly connections: AiConnections) {}

  @Get()
  @RequireBusinessPermission('reservation:read', { allow: ['member'] })
  async list(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
  ): Promise<AiConnectionList> {
    const urls = aiServiceUrls();
    return {
      endpoint: urls && { business: urls.resource, guest: urls.guest },
      items: await this.connections.list(store, actor as Member),
    };
  }

  @Delete(':connectionId')
  @HttpCode(200)
  @RequireBusinessPermission('reservation:read', { allow: ['member'] })
  async disconnect(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('connectionId') id: string,
  ): Promise<{ id: string }> {
    await this.connections.disconnect(store, actor as Member, id);
    return { id };
  }
}

function readRequestId(value: string): string {
  if (!aiRequestIdSchema.safeParse(value).success) {
    throw notFound('AI_REQUEST_NOT_FOUND');
  }
  return value;
}
