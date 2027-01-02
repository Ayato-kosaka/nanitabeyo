import { Inject, Injectable } from '@nestjs/common';
import type { MappingKind } from '@shared/contracts/channels';
import { nfkc } from '@shared/domain/import/text';
import {
  type channel_connections,
  type channel_mappings,
  Prisma,
} from '../../../../../shared/prisma/client';
import {
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { uuidFrom } from '../../../core/business/content-hash';
import {
  SITE_ADAPTERS,
  type SiteCatalog,
  type SiteControllerAdapter,
  type SiteLink,
} from './site-controller.adapter';

/** 台帳の側の選択肢 */
export type MappingOptions = Record<
  MappingKind,
  { id: string; name: string }[]
>;
export type Mapped = ReadonlyMap<string, channel_mappings>;
export const mappingKey = (kind: MappingKind, code: string) =>
  `${kind}|${code}`;

/** 表記のゆれを消して比べる（«テーブル席» と «テーブル»） */
const plain = (name: string) =>
  nfkc(name)
    .toLowerCase()
    .replace(/[\s・（）()【】［］[\]]/g, '')
    .replace(/(席|コース|プラン)$/, '');

/** 店と、同じサイトとの接続の全部。つなぎ直す前の接続で届いた通知・送った変更・対応表も、続きとして読む */
const sameSite = ({
  store_id,
  adapter,
}: Pick<channel_connections, 'store_id' | 'adapter'>) => ({
  store_id,
  kind: 'site_controller',
  adapter,
});
/** `sameSite` と同じ条件の SQL。接続の表を `c` として結合したところで使う */
export const isSameSite = (row: Parameters<typeof sameSite>[0]) => {
  const { store_id: storeId, kind, adapter } = sameSite(row);
  return Prisma.sql`(c.store_id = ${storeId}::uuid AND c.kind = ${kind} AND c.adapter = ${adapter})`;
};

/** サイトから届いた予約の ID。受け付けた接続とサイトの番号から決まるので、同じ通知が 2 回届いても 1 件になる */
export const bookingIdOf = (connectionId: string, externalId: string) =>
  uuidFrom('channel', connectionId, externalId);

/**
 * #2405 予約を受け付けたサイトの、最後の接続。店が別のサイトに切り替えた後に、いまのサイトへ前のサイトの予約を
 * 送らない。受け付けた接続を確かめられない予約（前のシステムから移した予約など）は、いまの接続とみなす
 * @param history `ChannelLinks.history` の結果
 */
export function siteOf(
  history: readonly channel_connections[],
  { id, externalId }: { id: string; externalId: string },
): channel_connections {
  const accepted = history.find(
    (row) => bookingIdOf(row.id, externalId) === id,
  );
  return (
    history.find(({ adapter }) => adapter === accepted?.adapter) ?? history[0]
  );
}

/** #2194 店と相手のつながり・対応表 */
@Injectable()
export class ChannelLinks {
  constructor(
    private readonly transaction: BusinessTransaction,
    @Inject(SITE_ADAPTERS)
    private readonly adapters: readonly SiteControllerAdapter[],
  ) {}

  /** お試しの相手は、練習用の店だけ。本物の台帳に作り物の客を入れない */
  available({ isDemo }: Pick<StoreContext, 'isDemo'>) {
    return this.adapters.filter(({ mode }) => mode === 'live' || isDemo);
  }

  adapterOf({ adapter }: Pick<channel_connections, 'adapter'>) {
    const found = this.adapters.find(({ code }) => code === adapter);
    if (!found) throw new Error('CHANNEL_ADAPTER_MISSING');
    return found;
  }

  find(
    storeId: string,
    db: Tx = this.transaction.db,
  ): Promise<channel_connections | null> {
    return db.channel_connections.findFirst({
      where: {
        store_id: storeId,
        kind: 'site_controller',
        status: { not: 'disconnected' },
      },
    });
  }

  /** 店の接続の全部。先頭が、いまの接続（解除した後なら、最後の接続） */
  history(storeId: string, db: Tx): Promise<channel_connections[]> {
    return db.channel_connections.findMany({
      where: { store_id: storeId, kind: 'site_controller' },
      orderBy: { created_at: 'desc' },
    });
  }

  async get(storeId: string): Promise<channel_connections> {
    const found = await this.find(storeId);
    if (!found) throw notFound('CHANNEL_NOT_CONNECTED');
    return found;
  }

  async mappings(
    connectionId: string,
    db: Tx = this.transaction.db,
  ): Promise<Mapped> {
    const rows = await db.channel_mappings.findMany({
      where: { connection_id: connectionId },
      orderBy: [{ kind: 'desc' }, { external_id: 'asc' }],
    });
    return toMapped(rows);
  }

  /** 前の接続で受信した通知を読むための対応表。同じ番号が両方にあれば、新しい接続のものを使う */
  async allMappings(row: channel_connections, db: Tx): Promise<Mapped> {
    const rows = await db.channel_mappings.findMany({
      where: { channel_connections: sameSite(row) },
      orderBy: { channel_connections: { created_at: 'asc' } },
    });
    return toMapped(rows);
  }

  async options(
    storeId: string,
    db: Tx = this.transaction.db,
  ): Promise<MappingOptions> {
    const [seatTypes, courses] = await Promise.all([
      db.seat_types.findMany({
        where: { store_id: storeId },
        orderBy: { sort_order: 'asc' },
        select: { id: true, name: true },
      }),
      db.courses.findMany({
        where: { store_id: storeId, is_active: true },
        orderBy: { sort_order: 'asc' },
        select: { id: true, name: true },
      }),
    ]);
    return { seat_type: seatTypes, course: courses };
  }

  /** 相手の一覧を対応表に写し、同じ名前のものを結び付ける。人が選んだものは変えない */
  async saveCatalog(
    link: Pick<SiteLink, 'connectionId' | 'storeId'>,
    catalog: SiteCatalog,
    db: Tx = this.transaction.db,
  ): Promise<void> {
    const options = await this.options(link.storeId, db);
    const known = await this.mappings(link.connectionId, db);
    const items = [
      ...catalog.seatTypes.map((item) => ({
        ...item,
        kind: 'seat_type' as const,
      })),
      ...catalog.courses.map((item) => ({ ...item, kind: 'course' as const })),
    ];
    // 書いた行は、呼んだ側のトランザクションの終わりまでロックされる。届いた順に書くと、
    // 同じコースを別の順で含む 2 通が互いに待ち続ける。いつも同じ順に書く
    const keyOf = ({ kind, code }: (typeof items)[number]) =>
      mappingKey(kind, code);
    items.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
    for (const { kind, code, name } of items) {
      const row = known.get(mappingKey(kind, code));
      if (row?.mapped_by === 'manual') continue;
      const same = options[kind].filter(
        (option) => plain(option.name) === plain(name),
      );
      const internalId = same.length === 1 ? same[0].id : null;
      if (row?.internal_id === internalId && row.external_name === name) {
        continue;
      }
      // 読んだ後に、店の人が選んでいることがある。自動で結び付けたものだけを書き換える
      await db.$executeRaw`
        INSERT INTO booking.channel_mappings AS m (connection_id, kind, external_id, external_name, internal_id)
        VALUES (${link.connectionId}::uuid, ${kind}, ${code}, ${name}, ${internalId}::uuid)
        ON CONFLICT (connection_id, kind, external_id) DO UPDATE
        SET external_name = EXCLUDED.external_name, internal_id = EXCLUDED.internal_id, updated_at = now()
        WHERE m.mapped_by = 'auto'`;
    }
  }

  async noteSuccess(row: Pick<channel_connections, 'id'>): Promise<void> {
    await this.transaction.db.channel_connections.update({
      where: { id: row.id },
      data: { last_success_at: new Date() },
      select: { id: true },
    });
  }

  /** 失敗し始めた時刻（config.downSinceMs）は、通信が戻るまで動かさない。長く続いたら店の人に知らせる */
  async noteFailure(id: string, code: string): Promise<void> {
    await this.transaction.db.$executeRaw`
      UPDATE booking.channel_connections SET last_error = ${code}, last_error_at = now(), updated_at = now(),
        config = CASE WHEN status = 'active' THEN config || ${JSON.stringify({ downSinceMs: Date.now() })}::jsonb ELSE config END,
        status = CASE WHEN status = 'active' THEN 'error' ELSE status END
      WHERE id = ${id}::uuid`;
  }
}

const toMapped = (rows: readonly channel_mappings[]): Mapped =>
  new Map(
    rows.map((row) => [
      mappingKey(row.kind as MappingKind, row.external_id),
      row,
    ]),
  );

export const linkOf = (row: channel_connections): SiteLink => ({
  connectionId: row.id,
  storeId: row.store_id,
  config: row.config as Record<string, unknown>,
});
