import { Injectable } from '@nestjs/common';
import type {
  ChannelBooking,
  ChannelConnection,
  ChannelEvents,
  ChannelMappings,
  ChannelOverview,
  MappingKind,
} from '@shared/contracts/channels';
import type { channel_connections } from '../../../../../shared/prisma/client';
import {
  AuditService,
  badRequest,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { OutboxDispatcher } from '../../../core/ledger';
import { ChannelLinks, linkOf } from './channel-links.service';
import { ChannelOutboundService } from './channel-outbound.service';

type PageInput = { cursor?: string; limit: number };

/** #2194 つなぐ・止める・切る・対応表・届いたものの記録 */
@Injectable()
export class ChannelsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly links: ChannelLinks,
    private readonly outbound: ChannelOutboundService,
    private readonly dispatcher: OutboxDispatcher,
    private readonly audit: AuditService,
  ) {}

  async overview(store: StoreContext): Promise<ChannelOverview> {
    const row = await this.links.find(store.storeId);
    return {
      siteController: row && (await this.describe(row)),
      adapters: this.links
        .available(store)
        .map(({ code, name, mode }) => ({ code, name, mode })),
    };
  }

  async connect(store: StoreContext, code: string): Promise<void> {
    const adapter = this.links
      .available(store)
      .find((item) => item.code === code);
    if (!adapter) throw badRequest('VALIDATION_ERROR');
    const row = await this.transaction.run(async (tx) => {
      const [created] = await tx.channel_connections.createManyAndReturn({
        data: [
          {
            store_id: store.storeId,
            kind: 'site_controller',
            adapter: code,
            mode: adapter.mode,
          },
        ],
        skipDuplicates: true,
      });
      if (!created) throw conflict('CHANNEL_ALREADY_CONNECTED');
      await this.record(tx, store, 'channel.connected', { adapter: code });
      return created;
    });
    // 在庫には相手の席の番号が要るので、対応表が先
    try {
      await this.links.saveCatalog(
        linkOf(row),
        await adapter.catalog(linkOf(row)),
      );
    } catch {
      await this.links.noteFailure(row.id, 'unreachable');
    }
    await this.syncAll(row);
  }

  async setStatus(
    store: StoreContext,
    status: 'active' | 'paused' | 'disconnected',
  ): Promise<void> {
    const row = await this.links.get(store.storeId);
    await this.transaction.run(async (tx) => {
      await tx.channel_connections.update({
        where: { id: row.id },
        data: { status, updated_at: new Date() },
        select: { id: true },
      });
      await this.record(tx, store, `channel.${status}`, {
        adapter: row.adapter,
      });
    });
    if (status === 'active') {
      try {
        const adapter = this.links.adapterOf(row);
        await this.links.saveCatalog(
          linkOf(row),
          await adapter.catalog(linkOf(row)),
        );
      } catch {
        await this.links.noteFailure(row.id, 'unreachable');
      }
    }
    await this.syncAll(row);
  }

  async mappings({ storeId }: StoreContext): Promise<ChannelMappings> {
    const row = await this.links.get(storeId);
    const [mapped, options] = await Promise.all([
      this.links.mappings(row.id),
      this.links.options(storeId),
    ]);
    return {
      items: [...mapped.values()].map((item) => ({
        id: item.id,
        kind: item.kind as MappingKind,
        externalId: item.external_id,
        externalName: item.external_name,
        internalId: item.internal_id,
        mappedBy: item.mapped_by as 'auto' | 'manual',
      })),
      options,
    };
  }

  async map(
    store: StoreContext,
    id: string,
    internalId: string | null,
  ): Promise<void> {
    const row = await this.links.get(store.storeId);
    const mapped = await this.links.mappings(row.id);
    const item = [...mapped.values()].find((one) => one.id === id);
    if (!item) throw notFound('NOT_FOUND');
    const options = await this.links.options(store.storeId);
    const isKnown = options[item.kind as MappingKind].some(
      (option) => option.id === internalId,
    );
    if (internalId && !isKnown) throw badRequest('VALIDATION_ERROR');
    await this.transaction.run(async (tx) => {
      await tx.channel_mappings.update({
        where: { id },
        data: {
          internal_id: internalId,
          mapped_by: 'manual',
          updated_at: new Date(),
        },
        select: { id: true },
      });
      await this.record(tx, store, 'channel.mapped', {
        kind: item.kind,
        externalId: item.external_id,
      });
    });
    await this.syncAll(row);
  }

  async events(
    { storeId }: StoreContext,
    { cursor, limit }: PageInput,
  ): Promise<ChannelEvents> {
    const { id: connectionId } = await this.links.get(storeId);
    const { db } = this.transaction;
    const rows = await db.inbound_events.findMany({
      where: { connection_id: connectionId },
      orderBy: [{ received_at: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, limit).map((row) => ({
      row,
      booking: row.payload as unknown as ChannelBooking,
    }));
    const externalIds = items.map(({ booking }) => booking.externalId);
    const [reservations, firsts] = await Promise.all([
      db.reservations.findMany({
        where: {
          store_id: storeId,
          source: 'site_controller',
          external_id: { in: externalIds },
        },
        select: { id: true, external_id: true },
      }),
      db.$queryRaw<{ id: string; revision: number }[]>`
        SELECT payload->>'externalId' AS id, min((payload->>'revision')::float8) AS revision
        FROM booking.inbound_events
        WHERE connection_id = ${connectionId}::uuid AND payload->>'externalId' = ANY(${externalIds})
        GROUP BY 1`,
    ]);
    const firstOf = new Map(firsts.map((row) => [row.id, row.revision]));
    const byExternal = new Map(
      reservations.map((row) => [row.external_id, row.id]),
    );
    return {
      items: items.map(({ row, booking }) => ({
        id: row.id,
        eventId: row.event_id,
        receivedMs: row.received_at.getTime(),
        result: row.status as ChannelEvents['items'][number]['result'],
        reason: row.error as ChannelEvents['items'][number]['reason'],
        externalId: booking.externalId,
        revision: booking.revision,
        status: booking.status,
        isChange:
          booking.status === 'booked' &&
          booking.revision > (firstOf.get(booking.externalId) ?? 0),
        media: booking.media,
        startMs: booking.startMs,
        partySize: booking.partySize,
        reservationId: byExternal.get(booking.externalId) ?? null,
      })),
      nextCursor: rows.length > limit ? (items.at(-1)?.row.id ?? null) : null,
    };
  }

  private async syncAll(row: channel_connections): Promise<void> {
    await this.transaction.run((tx) => this.outbound.requestAll(tx, row));
    this.dispatcher.kick();
  }

  private async describe(row: channel_connections): Promise<ChannelConnection> {
    const { db } = this.transaction;
    const [waitingInbound, waitingOutbound, unmapped] = await Promise.all([
      db.inbound_events.count({
        where: { connection_id: row.id, status: 'received' },
      }),
      // 送れなかったものだけ。積んだばかりのものは数えない
      db.outbox.count({
        where: {
          connection_id: row.id,
          topic: { startsWith: 'channel.' },
          OR: [
            { status: 'failed' },
            { status: 'pending', attempts: { gt: 0 } },
          ],
        },
      }),
      db.channel_mappings.count({
        where: { connection_id: row.id, internal_id: null, mapped_by: 'auto' },
      }),
    ]);
    return {
      id: row.id,
      adapter: row.adapter,
      adapterName: this.links.adapterOf(row).name,
      mode: row.mode as ChannelConnection['mode'],
      status: row.status as ChannelConnection['status'],
      createdMs: row.created_at.getTime(),
      lastSuccessMs: row.last_success_at?.getTime() ?? null,
      lastErrorMs: row.last_error_at?.getTime() ?? null,
      lastError: row.last_error,
      waitingInbound,
      waitingOutbound,
      unmapped,
    };
  }

  private record(
    tx: Tx,
    { organizationId, storeId }: StoreContext,
    action: string,
    detail: { [key: string]: string },
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId,
      storeId,
      action,
      targetType: 'channel_connection',
      detail,
    });
  }
}
