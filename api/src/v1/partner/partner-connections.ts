import { Injectable } from '@nestjs/common';
import type {
  PartnerPosTables,
  PartnerPosTablesInput,
} from '@shared/contracts/partner';
import { nfkc } from '@shared/domain/import/text';
import type {
  channel_connections,
  partner_apps,
} from '../../../../shared/prisma/client';
import {
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
} from '../../core/business';
import { type PartnerConfig, readPartnerConfig } from './partner-config';

export const POS_ADAPTER = 'pos_api';

export type PosLink = channel_connections & {
  partner_apps: partner_apps | null;
};
export type TableMap = Readonly<Record<string, string | undefined>>;

const withApp = { include: { partner_apps: true } } as const;

/** 表記のゆれを消して比べる（«Ｔ１» と «t-1»、«1番テーブル» と «1») */
const plain = (name: string) =>
  nfkc(name)
    .toLowerCase()
    .replace(/[\s・\-_（）()【】]/g, '')
    .replace(/(番)?(テーブル|卓|席)$/, '')
    .replace(/番$/, '');

export const configOf = (row: PosLink): PartnerConfig =>
  readPartnerConfig(row.partner_apps, row.config);

/** 店舗が付けた POS の名前 */
export const posNameOf = ({ config }: Pick<PosLink, 'config'>): string =>
  (config as { name?: string }).name ?? 'POS';
/** 予約の履歴に残す名前。だれが・どこから操作したか */
export const operatorName = (
  posName: string,
  staffName: string | null | undefined,
): string => (staffName ? `${staffName}（${posName}）` : posName);

/** #2194 店舗と POS のつながり・卓の対応表 */
@Injectable()
export class PartnerConnections {
  constructor(private readonly transaction: BusinessTransaction) {}

  find(storeId: string, db: Tx = this.transaction.db): Promise<PosLink | null> {
    return db.channel_connections.findFirst({
      where: {
        store_id: storeId,
        kind: 'pos',
        status: { not: 'disconnected' },
      },
      ...withApp,
    });
  }

  async get(storeId: string): Promise<PosLink> {
    const found = await this.find(storeId);
    if (!found) throw notFound('CHANNEL_NOT_CONNECTED');
    return found;
  }

  findById(id: string, db: Tx = this.transaction.db): Promise<PosLink | null> {
    return db.channel_connections.findUnique({ where: { id }, ...withApp });
  }

  async findByKey(apiKeyId: string): Promise<PosLink | null> {
    const row = await this.transaction.db.connection_keys.findUnique({
      where: { api_key_id: apiKeyId },
      select: { channel_connections: withApp },
    });
    return row?.channel_connections ?? null;
  }

  async tableMap(
    connectionId: string,
    db: Tx = this.transaction.db,
  ): Promise<TableMap> {
    const rows = await db.channel_mappings.findMany({
      where: { connection_id: connectionId, kind: 'table' },
      select: { external_id: true, internal_id: true },
    });
    return Object.fromEntries(
      rows.map((row) => [row.external_id, row.internal_id ?? undefined]),
    );
  }

  unmapped(connectionId: string): Promise<number> {
    return this.transaction.db.channel_mappings.count({
      where: { connection_id: connectionId, kind: 'table', internal_id: null },
    });
  }

  /**
   * POS の卓の一覧で、対応表を置き換える。同じ名前の卓が 1 つだけなら結び付ける。
   * 店舗が選んだ対応は変えない。一覧から消えた卓の行は消す。
   */
  async saveTables(
    { id: connectionId, store_id: storeId }: PosLink,
    tables: PartnerPosTablesInput['tables'],
  ): Promise<PartnerPosTables> {
    return this.transaction.run(async (tx) => {
      const saved: PartnerPosTables['data'] = [];
      const [own, known] = await Promise.all([
        tx.tables.findMany({
          where: { store_id: storeId, is_active: true },
          select: { id: true, name: true },
        }),
        tx.channel_mappings.findMany({
          where: { connection_id: connectionId, kind: 'table' },
        }),
      ]);
      const byId = new Map(known.map((row) => [row.external_id, row]));
      await tx.channel_mappings.deleteMany({
        where: {
          connection_id: connectionId,
          kind: 'table',
          external_id: { notIn: tables.map((table) => table.pos_table_id) },
        },
      });
      for (const { pos_table_id: externalId, name } of tables) {
        const row = byId.get(externalId);
        const same = own.filter((table) => plain(table.name) === plain(name));
        const internalId =
          row?.mapped_by === 'manual'
            ? row.internal_id
            : same.length === 1
              ? same[0].id
              : null;
        saved.push({
          pos_table_id: externalId,
          mapping: !internalId
            ? 'unmapped'
            : row?.mapped_by === 'manual'
              ? 'manual'
              : 'auto',
          table_id: internalId,
        });
        if (row?.external_name === name && row.internal_id === internalId) {
          continue;
        }
        const data = { external_name: name, internal_id: internalId };
        await tx.channel_mappings.upsert({
          where: {
            connection_id_kind_external_id: {
              connection_id: connectionId,
              kind: 'table',
              external_id: externalId,
            },
          },
          create: {
            connection_id: connectionId,
            kind: 'table',
            external_id: externalId,
            ...data,
          },
          update: { ...data, updated_at: new Date() },
          select: { id: true },
        });
      }
      return { data: saved };
    });
  }
}

/** 鍵を確かめた後に手に入る、呼び出した相手 */
export type PartnerCaller = {
  store: StoreContext;
  link: PosLink;
  config: PartnerConfig;
  apiKeyId: string;
  scopes: readonly string[];
};
