import { Injectable } from '@nestjs/common';
import {
  BROADCAST_AUDIENCES,
  type BroadcastAudience,
  type BroadcastCount,
  type BroadcastDraft,
  type BroadcastList,
  type SaveBroadcastInput,
} from '@shared/contracts/messaging';
import { broadcastFooter, missingForBroadcast } from '@shared/domain/messaging';
import type { messages } from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
} from '../../../core/business';
import { GuestsService } from '../guests/guests.service';
import { linkOf, MessageComposer } from './message-composer';

export const BROADCAST = 'broadcast';
const MAX_DRAFTS = 50;
/** 送信の仕組み（宛先ごとの停止のリンク・送る量の調整・届かない宛先の除外）が整うまで、必ず false */
const IS_SENDABLE = false;

/**
 * #2194 お知らせの一斉送信の下書きと、送信先の人数。
 *
 * 【設計】下書きは booking.messages の «送っていない 1 行» に置く（kind = broadcast・status = skipped・
 * error_code = draft）。宛先の欄には人ではなく送信先の条件を入れる。送った記録の一覧には出さない。
 * 送る口は作らない。切り替えの設定だけを置くと、同意の無い客へ送る事故が 1 回の押し間違いで起きる。
 */
@Injectable()
export class BroadcastsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly composer: MessageComposer,
    private readonly guests: GuestsService,
    private readonly audit: AuditService,
  ) {}

  async list(store: StoreContext): Promise<BroadcastList> {
    const { db } = this.transaction;
    const [rows, tags, info, stores] = await Promise.all([
      db.messages.findMany({
        where: { store_id: store.storeId, kind: BROADCAST },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: MAX_DRAFTS,
      }),
      this.guests.tags(store),
      this.composer.readStore(store.storeId),
      db.stores.count({ where: { organization_id: store.organizationId } }),
    ]);
    const sender = {
      name: info.name,
      address: info.address,
      contact: info.replyTo ?? info.phone,
    };
    return {
      items: rows.map(toDraft),
      tags,
      footer: broadcastFooter(sender, linkOf('sample')),
      missing: missingForBroadcast(sender),
      isStoreOnly: stores > 1,
      isSendable: IS_SENDABLE,
    };
  }

  count(
    store: StoreContext,
    input: BroadcastAudience,
  ): Promise<BroadcastCount> {
    return this.guests.countAudience(store, input);
  }

  async save(
    store: StoreContext,
    id: string,
    input: SaveBroadcastInput,
  ): Promise<BroadcastDraft> {
    const { storeId } = store;
    const data = {
      recipient_masked: audienceText(input),
      subject: input.subject,
      body: input.body,
      created_at: new Date(),
    };
    return this.transaction.run(async (tx) => {
      const known = await tx.messages.findUnique({ where: { id } });
      if (known && (known.store_id !== storeId || known.kind !== BROADCAST)) {
        throw notFound('NOT_FOUND');
      }
      if (!known) {
        const count = await tx.messages.count({
          where: { store_id: storeId, kind: BROADCAST },
        });
        if (count >= MAX_DRAFTS) throw conflict('BROADCAST_LIMIT_REACHED');
        // 最初の保存が同時に届くことがある。先に登録された方があれば、下の更新で内容だけを合わせる
        await tx.messages.createMany({
          data: {
            ...data,
            id,
            batch_id: id,
            store_id: storeId,
            kind: BROADCAST,
            channel: 'email',
            status: 'skipped',
            error_code: 'draft',
          },
          skipDuplicates: true,
        });
      }
      const row = await tx.messages.update({
        where: { id, store_id: storeId, kind: BROADCAST },
        data,
      });
      await this.record(tx, store, 'broadcast_saved', id);
      return toDraft(row);
    });
  }

  async remove(store: StoreContext, id: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.messages.deleteMany({
        where: {
          id,
          store_id: store.storeId,
          kind: BROADCAST,
          error_code: 'draft',
        },
      });
      if (count > 0) await this.record(tx, store, 'broadcast_deleted', id);
    });
  }

  private record(
    tx: Parameters<AuditService['record']>[0],
    { organizationId, storeId }: StoreContext,
    verb: string,
    id: string,
  ) {
    return this.audit.record(tx, {
      organizationId,
      storeId,
      action: `message_template.${verb}`,
      targetType: 'message_template',
      targetId: id,
    });
  }
}

const audienceText = ({ audience, tag }: BroadcastAudience) =>
  tag === null ? audience : `tag:${tag}`;
function toDraft(row: messages): BroadcastDraft {
  const text = row.recipient_masked ?? '';
  const isTag = text.startsWith('tag:');
  return {
    id: row.id,
    audience: isTag
      ? 'tag'
      : (BROADCAST_AUDIENCES.find((name) => name === text) ?? 'all'),
    tag: isTag ? text.slice(4) : null,
    subject: row.subject ?? '',
    body: row.body ?? '',
    savedMs: row.created_at.getTime(),
  };
}
