import { Injectable } from '@nestjs/common';
import type {
  channel_connections,
  Prisma,
} from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { contentHash, uuidFrom } from '../../../core/business/content-hash';
import { LedgerRepository, LedgerWriter } from '../../../core/ledger';

/** channel_down: 通信できない状態が続いている / channel_mismatch: 照合で予約の不一致が残った */
export type ChannelNoticeCode = 'channel_down' | 'channel_mismatch';
type Connection = Pick<channel_connections, 'id' | 'store_id'>;

/**
 * #2194 連携の不具合を受信箱に出し、解消したら自動で «対応済み» にする。
 *
 * 【設計】同じ種類の知らせは、接続ごとに 1 件だけ開いておき、中身を書き換える。毎時の照合のたびに
 * 積み増すと、店の人が受信箱を見なくなる。店の人が確認済みにしたものは、状況が変わるまで出し直さない。
 */
@Injectable()
export class ChannelNotices {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
  ) {}

  /** `occasion` が同じあいだは、確認済みにされたあとに出し直さない。始まった時刻を含めて渡す */
  async raise(
    { id: connectionId, store_id: storeId }: Connection,
    code: ChannelNoticeCode,
    occasion: unknown,
    detail: Prisma.JsonObject,
  ): Promise<void> {
    const payload = { code, connectionId, ...detail };
    const seq = await this.transaction.run(async (tx) => {
      // 店の行を先に取る。照合と見回りが同時に動いても 1 件
      await this.ledger.lockStore(tx, storeId);
      // 照合の間に解除された接続の知らせは、閉じる機会が無い。解除と同時なら、解除の側を待たせて閉じさせる
      const [live] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM booking.channel_connections
        WHERE id = ${connectionId}::uuid AND status <> 'disconnected' FOR SHARE`;
      if (!live) return null;
      const [open] = await this.findOpen(tx, storeId, connectionId, code);
      if (open) {
        return contentHash(open.payload) === contentHash(payload)
          ? null
          : this.writer.changeInboxItem(tx, storeId, open.id, () => ({
              payload,
            }));
      }
      const id = uuidFrom(connectionId, code, occasion);
      const known = await tx.inbox_items.findUnique({
        where: { id },
        select: { id: true },
      });
      if (known) return null;
      return this.writer.addInboxItem(tx, storeId, {
        id,
        kind: 'correction',
        payload,
      });
    });
    if (seq !== null) this.writer.announce(storeId, seq);
  }

  async clear(
    { id: connectionId, store_id: storeId }: Connection,
    code: ChannelNoticeCode,
  ): Promise<void> {
    const { db } = this.transaction;
    if ((await this.findOpen(db, storeId, connectionId, code)).length === 0) {
      return;
    }
    const seq = await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, storeId);
      let last: number | null = null;
      for (const { id } of await this.findOpen(
        tx,
        storeId,
        connectionId,
        code,
      )) {
        last = await this.writer.changeInboxItem(tx, storeId, id, () => ({
          status: 'done',
          handledMs: Date.now(),
        }));
      }
      return last;
    });
    if (seq !== null) this.writer.announce(storeId, seq);
  }

  private findOpen(
    tx: Tx,
    storeId: string,
    connectionId: string,
    code: ChannelNoticeCode,
  ): Promise<{ id: string; payload: Prisma.JsonObject }[]> {
    return tx.$queryRaw`
      SELECT id, payload FROM booking.inbox_items
      WHERE store_id = ${storeId}::uuid AND status = 'open'
        AND payload->>'code' = ${code} AND payload->>'connectionId' = ${connectionId}
      ORDER BY created_at`;
  }
}
