import { Injectable } from '@nestjs/common';
import type {
  ConnectPosInput,
  IssuedPosKey,
  IssuePosKeyInput,
  PosConnection,
  PosConnectionOverview,
  PosDelivery,
  PosKey,
  UpdatePosInput,
} from '@shared/contracts/posConnection';
import type { PartnerScope } from '@shared/domain/partnerScopes';
import type { api_keys, Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  badRequest,
  BusinessContextService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import {
  API_KEY_PREFIX,
  hashSecret,
  newSecret,
} from '../../../core/business/secrets';
import { LedgerRepository, OutboxDispatcher } from '../../../core/ledger';
import {
  configOf,
  PartnerConnections,
  POS_ADAPTER,
  type PosLink,
  posNameOf,
} from '../../partner/partner-connections';
import {
  PARTNER_TOPIC,
  PartnerWebhooks,
} from '../../partner/partner-webhooks.service';

/** 入れ替えの間だけ 2 本。3 本目は、どれが使われているか分からなくなる */
const MAX_KEYS = 2;
const DELIVERIES = 10;

/** #2194 POS との接続の設定（接続・停止・解除・接続キー・卓の対応・通知の試し送信） */
@Injectable()
export class PosConnectionService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly connections: PartnerConnections,
    private readonly webhooks: PartnerWebhooks,
    private readonly ledger: LedgerRepository,
    private readonly dispatcher: OutboxDispatcher,
    private readonly context: BusinessContextService,
    private readonly audit: AuditService,
  ) {}

  async overview(store: StoreContext): Promise<PosConnectionOverview> {
    const { db } = this.transaction;
    const [link, tables, { settings }] = await Promise.all([
      this.connections.find(store.storeId),
      db.tables.findMany({
        where: { store_id: store.storeId, is_active: true },
        select: { id: true, name: true, areas: { select: { name: true } } },
        orderBy: { sort_order: 'asc' },
      }),
      this.ledger.readHead(db, store.storeId),
    ]);
    return {
      connection: link && (await this.describe(store, link)),
      tables: tables.map(({ id, name, areas }) => ({
        id,
        name,
        area: areas?.name ?? null,
      })),
      autoLeaveMinutes: settings.autoLeaveMinutesAfterPaid,
    };
  }

  async connect(store: StoreContext, { name }: ConnectPosInput): Promise<void> {
    await this.transaction.run(async (tx) => {
      const [created] = await tx.channel_connections.createManyAndReturn({
        data: [
          {
            store_id: store.storeId,
            kind: 'pos',
            adapter: POS_ADAPTER,
            mode: store.isDemo ? 'mock' : 'live',
            config: { name },
          },
        ],
        skipDuplicates: true,
        select: { id: true },
      });
      if (!created) throw conflict('CHANNEL_ALREADY_CONNECTED');
      await this.record(tx, store, 'pos.connected', created.id);
    });
  }

  async update(store: StoreContext, input: UpdatePosInput): Promise<void> {
    const link = await this.connections.get(store.storeId);
    const config = link.config as Prisma.JsonObject;
    const layer = (name: string) =>
      (config[name] ?? {}) as Prisma.InputJsonObject;
    const next = {
      ...config,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.webhookUrl !== undefined
        ? { webhook: { ...layer('webhook'), url: input.webhookUrl } }
        : {}),
      ...(input.embedOrigins !== undefined
        ? { embed: { ...layer('embed'), origins: input.embedOrigins } }
        : {}),
      ...(input.showsGuestName !== undefined
        ? { guest: { ...layer('guest'), showsName: input.showsGuestName } }
        : {}),
    } as Prisma.InputJsonObject;
    await this.transaction.run(async (tx) => {
      await tx.channel_connections.update({
        where: { id: link.id },
        data: {
          config: next,
          // 通信エラーの間に «利用する» を押しても、届いたことが確かめられるまでエラーのまま
          ...(input.status === 'paused' ||
          (input.status === 'active' && link.status === 'paused')
            ? { status: input.status }
            : {}),
          updated_at: new Date(),
        },
        select: { id: true },
      });
      if (input.status && input.status !== link.status) {
        await this.webhooks.request(tx, link, 'connection');
      }
      await this.record(tx, store, 'pos.updated', link.id, {
        fields: Object.keys(input),
        ...(input.status ? { status: input.status } : {}),
      });
    });
    this.dispatcher.kick();
  }

  /** 接続を解除する。接続キーと、開いたままの台帳の画面もその場で使えなくする */
  async disconnect(store: StoreContext): Promise<void> {
    const link = await this.connections.get(store.storeId);
    await this.transaction.run(async (tx) => {
      await tx.channel_connections.update({
        where: { id: link.id },
        data: { status: 'disconnected', updated_at: new Date() },
        select: { id: true },
      });
      await this.revokeKeys(tx, link.id, 'disconnected');
      await this.webhooks.request(tx, link, 'connection');
      await this.record(tx, store, 'pos.disconnected', link.id);
    });
    this.dispatcher.kick();
  }

  async issueKey(
    store: StoreContext,
    { name, scopes }: IssuePosKeyInput,
  ): Promise<IssuedPosKey> {
    const link = await this.connections.get(store.storeId);
    const actor = this.context.currentActor();
    if (actor.kind !== 'member') throw badRequest('VALIDATION_ERROR');
    const environment = store.isDemo ? 'test' : 'live';
    // 取り違えて貼ったときに、見て分かるように環境の名前を入れる
    const secret = newSecret(`${API_KEY_PREFIX}${environment}_`);
    return this.transaction.run(async (tx) => {
      await tx.$queryRaw`
        SELECT 1 FROM booking.channel_connections WHERE id = ${link.id}::uuid FOR UPDATE`;
      const active = await tx.connection_keys.count({
        where: { connection_id: link.id, api_keys: { revoked_at: null } },
      });
      if (active >= MAX_KEYS) throw conflict('API_KEY_LIMIT');
      const row = await tx.api_keys.create({
        data: {
          store_id: store.storeId,
          name,
          kind: 'partner',
          environment,
          key_prefix: secret.slice(0, 13),
          key_hash: hashSecret(secret),
          scopes: [...new Set(scopes)],
          created_by: actor.userId,
          connection_keys: { create: { connection_id: link.id } },
        },
      });
      await this.record(tx, store, 'pos.key_issued', row.id, {
        scopes: [...new Set(scopes)],
      });
      return { key: toKey(row), secret };
    });
  }

  async revokeKey(store: StoreContext, id: string): Promise<void> {
    const link = await this.connections.get(store.storeId);
    await this.transaction.run(async (tx) => {
      const count = await this.revokeKeys(tx, link.id, 'revoked_by_store', id);
      if (count === 0) throw notFound('NOT_FOUND');
      await this.record(tx, store, 'pos.key_revoked', id);
    });
  }

  async webhookSecret(store: StoreContext): Promise<string> {
    return this.webhooks.secretOf(await this.connections.get(store.storeId));
  }

  /** 前の値はその場で使えなくなる。POS に新しい値を入れるまでの通知は、送り直しで届く */
  async rotateWebhookSecret(store: StoreContext): Promise<string> {
    const link = await this.connections.get(store.storeId);
    const config = link.config as Prisma.JsonObject;
    const { secretVersion } = configOf(link).webhook;
    await this.transaction.run(async (tx) => {
      await tx.channel_connections.update({
        where: { id: link.id },
        data: {
          config: {
            ...config,
            webhook: {
              ...((config.webhook ?? {}) as Prisma.JsonObject),
              secretVersion: secretVersion + 1,
            },
          } as Prisma.InputJsonObject,
          updated_at: new Date(),
        },
        select: { id: true },
      });
      await this.record(tx, store, 'pos.webhook_secret_rotated', link.id);
    });
    return this.webhookSecret(store);
  }

  async ping(store: StoreContext): Promise<void> {
    const link = await this.connections.get(store.storeId);
    if (!configOf(link).webhook.url) {
      throw badRequest('VALIDATION_ERROR', 'webhook url is not set');
    }
    await this.transaction.run((tx) => this.webhooks.request(tx, link, 'ping'));
    this.dispatcher.kick();
  }

  async map(
    store: StoreContext,
    id: string,
    tableId: string | null,
  ): Promise<void> {
    const link = await this.connections.get(store.storeId);
    await this.transaction.run(async (tx) => {
      if (tableId) {
        const known = await tx.tables.count({
          where: { id: tableId, store_id: store.storeId, is_active: true },
        });
        if (known === 0) throw badRequest('VALIDATION_ERROR');
      }
      const { count } = await tx.channel_mappings.updateMany({
        where: { id, connection_id: link.id, kind: 'table' },
        data: {
          internal_id: tableId,
          mapped_by: 'manual',
          updated_at: new Date(),
        },
      });
      if (count === 0) throw notFound('NOT_FOUND');
      await this.record(tx, store, 'pos.table_mapped', link.id, {
        mappingId: id,
        tableId,
      });
    });
  }

  private async revokeKeys(
    tx: Tx,
    connectionId: string,
    reason: string,
    id?: string,
  ): Promise<number> {
    const actor = this.context.currentActor();
    const { count } = await tx.api_keys.updateMany({
      where: {
        ...(id ? { id } : {}),
        revoked_at: null,
        connection_keys: { connection_id: connectionId },
      },
      data: {
        revoked_at: new Date(),
        revoked_by: actor.kind === 'member' ? actor.userId : null,
        revoke_reason: reason,
      },
    });
    await tx.embed_launches.updateMany({
      where: {
        connection_id: connectionId,
        revoked_at: null,
        ...(id ? { api_key_id: id } : {}),
      },
      data: { revoked_at: new Date() },
    });
    return count;
  }

  private async describe(
    store: StoreContext,
    link: PosLink,
  ): Promise<PosConnection> {
    const { db } = this.transaction;
    const config = configOf(link);
    const [keys, mappings, openTickets, needsReview, outbox] =
      await Promise.all([
        db.api_keys.findMany({
          where: {
            revoked_at: null,
            connection_keys: { connection_id: link.id },
          },
          orderBy: { created_at: 'asc' },
        }),
        db.channel_mappings.findMany({
          where: { connection_id: link.id, kind: 'table' },
          orderBy: { external_name: 'asc' },
        }),
        db.pos_tickets.count({
          where: { connection_id: link.id, status: 'open' },
        }),
        db.inbox_items.count({
          where: { store_id: store.storeId, kind: 'pos_match', status: 'open' },
        }),
        db.outbox.findMany({
          where: {
            connection_id: link.id,
            topic: PARTNER_TOPIC,
            status: { not: 'superseded' },
          },
          orderBy: { id: 'desc' },
          take: DELIVERIES,
        }),
      ]);
    const lastUsed = keys
      .map((key) => key.last_used_at?.getTime() ?? 0)
      .reduce((a, b) => Math.max(a, b), 0);
    return {
      id: link.id,
      name: posNameOf(link),
      environment: store.isDemo ? 'test' : 'live',
      status: link.status as PosConnection['status'],
      createdMs: link.created_at.getTime(),
      lastCalledMs: lastUsed || null,
      lastDeliveredMs: link.last_success_at?.getTime() ?? null,
      lastFailedMs: link.last_error_at?.getTime() ?? null,
      lastError: link.last_error,
      webhookUrl: config.webhook.url,
      embedOrigins: config.embed.origins,
      showsGuestName: config.guest.showsName,
      keys: keys.map(toKey),
      mappings: mappings.map((row) => ({
        id: row.id,
        posTableId: row.external_id,
        posName: row.external_name,
        tableId: row.internal_id,
        mappedBy: row.mapped_by as 'auto' | 'manual',
      })),
      openTickets,
      needsReview,
      deliveries: outbox.map((row) => ({
        id: String(row.id),
        kind: (row.payload as { kind: PosDelivery['kind'] }).kind,
        status:
          row.status === 'sent' || row.status === 'failed'
            ? row.status
            : 'pending',
        attempts: row.attempts,
        statusCode: row.last_status_code,
        error: row.last_error,
        createdMs: row.created_at.getTime(),
        sentMs: row.sent_at?.getTime() ?? null,
        nextAttemptMs:
          row.status === 'pending' ? row.next_attempt_at.getTime() : null,
      })),
    };
  }

  private record(
    tx: Tx,
    { organizationId, storeId }: StoreContext,
    action: string,
    targetId: string,
    detail?: { [key: string]: string | string[] | null },
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId,
      storeId,
      action,
      targetType: 'pos_connection',
      targetId,
      detail,
    });
  }
}

const toKey = (row: api_keys): PosKey => ({
  id: row.id,
  name: row.name,
  prefix: row.key_prefix,
  environment: row.environment as PosKey['environment'],
  scopes: row.scopes as PartnerScope[],
  createdMs: row.created_at.getTime(),
  lastUsedMs: row.last_used_at?.getTime() ?? null,
});
