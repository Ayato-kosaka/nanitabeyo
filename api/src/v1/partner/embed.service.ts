import { Injectable } from '@nestjs/common';
import type {
  PartnerLaunch,
  PartnerLaunchInput,
} from '@shared/contracts/partner';
import type {
  EmbedContext,
  EmbedExchangeInput,
  EmbedRenewed,
  EmbedSession,
} from '@shared/contracts/posConnection';
import type { StoreStatus } from '@shared/contracts/identity';
import {
  type BusinessPermission,
  PERMISSION_RULES,
  permissionsOfRole,
  type RolePermissionOverride,
} from '@shared/domain/permissions';
import { INBOX_NOTICE_KINDS } from '@shared/domain/ledger/types';
import { addDays, toInstant, toServiceTime } from '@shared/domain/serviceDate';
import type { Prisma } from '../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessTransaction,
  forbidden,
  type StoreContext,
  type Tx,
  unauthenticated,
} from '../../core/business';
import { openFeatures } from '../../core/business/access.repository';
import { hashSecret, newSecret } from '../../core/business/secrets';
import { env } from '../../core/config/env';
import { LedgerRepository } from '../../core/ledger';
import {
  configOf,
  operatorName,
  type PartnerCaller,
  PartnerConnections,
} from './partner-connections';
import { problem } from './partner.problem';

const LAUNCH_SECONDS = 60;
const SESSION_MINUTES = 15;
/** 営業日の終わりより先でも、開いてから 12 時間で開き直してもらう */
const MAX_HOURS = 12;
export const EMBED_SESSION_PREFIX = 'nbe_';

type EmbedRole = 'staff' | 'viewer';
/** 開くまで DB に置く値。電話番号が入るので、開いた時点で消す */
type StoredContext = {
  host: 'iframe' | 'webview';
  theme?: 'light' | 'dark';
  initial: EmbedContext;
};
type SessionRow = {
  id: string;
  connection_id: string;
  api_key_id: string;
  role: EmbedRole;
  staff_name: string | null;
  connection_name: string;
  store_id: string;
  store_name: string;
  organization_id: string;
  organization_name: string;
  restaurant_id: string | null;
  timezone: string;
  day_end_hour: number;
  store_status: 'active' | 'paused' | 'closed';
  verification_status: string;
  is_demo: boolean;
  open_inbox_count: number;
  overrides: RolePermissionOverride[];
  features: { flag: string; enabled: boolean }[];
};
export type EmbedCaller = {
  launchId: string;
  store: StoreContext;
  actor: ActorContext;
};

/**
 * #2194 POS の画面の中で開く台帳。POS のサーバーが起動用の URL を作り、開いた画面が 15 分の接続に替える。
 *
 * 【設計】Cookie を使わない（別サイトの枠の中では届かないブラウザがある）。接続の値は画面のメモリーに
 * だけ置く。接続キーそのものはブラウザへ渡さない。できることは、共用端末で PIN を入れたスタッフと同じ。
 */
@Injectable()
export class EmbedService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly connections: PartnerConnections,
    private readonly ledger: LedgerRepository,
  ) {}

  async launch(
    caller: PartnerCaller,
    input: PartnerLaunchInput,
  ): Promise<PartnerLaunch> {
    const { store, link, config, apiKeyId } = caller;
    const { params, actor } = input;
    if (!env.BUSINESS_WEB_BASE_URL) throw problem('maintenance');
    if (input.host === 'iframe' && config.embed.origins.length === 0) {
      throw problem('launch_not_allowed', {
        detail: '店舗の設定に、埋め込みを許可するサイトが登録されていません',
      });
    }
    const role: EmbedRole = config.roles[actor.role ?? ''] ?? 'viewer';
    if (input.view === 'reservation_new' && role === 'viewer') {
      throw problem('launch_not_allowed', {
        detail: 'この役割では予約を登録できません',
      });
    }
    const target = await this.targetOf(caller, input);
    const tableMap = params.pos_table_id
      ? await this.connections.tableMap(link.id)
      : {};
    const tableId = params.pos_table_id && tableMap[params.pos_table_id];
    const context: StoredContext = {
      host: input.host,
      theme: input.theme,
      initial: {
        ...target,
        ...(tableId ? { tableIds: [tableId] } : {}),
        ...(params.party_size ? { partySize: params.party_size } : {}),
        ...(params.phone ? { phone: params.phone } : {}),
        ...(params.starts_at ? { startMs: Date.parse(params.starts_at) } : {}),
      },
    };
    const token = newSecret('lt_');
    const expiresAt = new Date(Date.now() + LAUNCH_SECONDS * 1000);
    await this.transaction.db.embed_launches.create({
      data: {
        store_id: store.storeId,
        connection_id: link.id,
        api_key_id: apiKeyId,
        role,
        token_hash: hashSecret(token),
        view: input.view,
        context: context as unknown as Prisma.InputJsonObject,
        staff_name: actor.name || null,
        expires_at: expiresAt,
      },
      select: { id: true },
    });
    const url = new URL(`/embed/c/${link.id}`, env.BUSINESS_WEB_BASE_URL);
    if (input.theme) url.searchParams.set('theme', input.theme);
    // # より後ろはサーバーへ送られないので、アクセスログに残らない
    url.hash = `launch=${token}`;
    return { launch_url: url.toString(), expires_at: expiresAt.toISOString() };
  }

  /** 起動用の URL を 1 回だけ、画面の接続に替える */
  async exchange(
    connectionId: string,
    { launch, parentOrigin }: EmbedExchangeInput,
  ): Promise<EmbedSession> {
    const token = newSecret(EMBED_SESSION_PREFIX);
    return this.transaction.run(async (tx) => {
      const row = await tx.embed_launches.findUnique({
        where: { token_hash: hashSecret(launch) },
      });
      const link = row && (await this.connections.findById(connectionId, tx));
      if (!row || !link || row.connection_id !== link.id) throw expired();
      const { host, initial } = row.context as unknown as StoredContext;
      const { origins } = configOf(link).embed;
      // 許していないサイトに貼られていたら、起動用の URL を使わせない
      const isAllowed =
        host === 'webview'
          ? parentOrigin === null
          : parentOrigin !== null && origins.includes(parentOrigin);
      if (!isAllowed) {
        throw forbidden('EMBED_SITE_NOT_ALLOWED');
      }
      const { count } = await tx.embed_launches.updateMany({
        where: {
          id: row.id,
          used_at: null,
          revoked_at: null,
          expires_at: { gt: new Date() },
        },
        data: {
          used_at: new Date(),
          session_hash: hashSecret(token),
          session_expires_at: await this.nextExpiry(
            tx,
            row.store_id,
            new Date(),
          ),
          context: { host },
        },
      });
      if (count === 0) throw expired();
      const session = await this.read(hashSecret(token), tx);
      if (!session) throw expired();
      const { session_expires_at: expiresAt } =
        await tx.embed_launches.findUniqueOrThrow({
          where: { id: row.id },
          select: { session_expires_at: true },
        });
      const view = row.view as EmbedSession['view'];
      return {
        token,
        expiresMs: expiresAt!.getTime(),
        view,
        path: pathOf(view, initial),
        context: initial,
        store: summaryOf(session),
        staffName: session.staff_name,
        posName: session.connection_name,
        host,
        parentOrigin,
      };
    });
  }

  /** 使っている間だけ延ばす。POS のスタッフが閉じ忘れた画面は 15 分で使えなくなる */
  async renew({ launchId, store }: EmbedCaller): Promise<EmbedRenewed> {
    const { db } = this.transaction;
    const row = await db.embed_launches.findUniqueOrThrow({
      where: { id: launchId },
      select: { used_at: true },
    });
    const expiresAt = await this.nextExpiry(db, store.storeId, row.used_at!);
    if (expiresAt.getTime() <= Date.now()) throw expired();
    await db.embed_launches.update({
      where: { id: launchId },
      data: { session_expires_at: expiresAt },
      select: { id: true },
    });
    return { expiresMs: expiresAt.getTime() };
  }

  async end({ launchId }: EmbedCaller): Promise<void> {
    await this.transaction.db.embed_launches.update({
      where: { id: launchId },
      data: { revoked_at: new Date() },
      select: { id: true },
    });
  }

  /** 使えない接続なら null */
  async find(token: string): Promise<EmbedCaller | null> {
    const row = await this.read(hashSecret(token), this.transaction.db);
    if (!row) return null;
    return {
      launchId: row.id,
      store: contextOf(row),
      actor: {
        kind: 'api_key',
        apiKeyId: row.api_key_id,
        name: operatorName(row.connection_name, row.staff_name),
        // 伝票の送信とは別の範囲。画面で変えた予約は POS へ知らせる
        scopes: ['embed:launch'],
      },
    };
  }

  /** 伝票から開くときは、結び付いている予約とお客様に読み替える */
  private async targetOf(
    { store, link }: PartnerCaller,
    { view, params }: PartnerLaunchInput,
  ): Promise<Pick<EmbedContext, 'reservationId' | 'guestId'>> {
    if (view !== 'reservation_detail' && view !== 'guest') return {};
    const { db } = this.transaction;
    const ticket = params.pos_ticket_id
      ? await db.pos_tickets.findUnique({
          where: {
            connection_id_external_id: {
              connection_id: link.id,
              external_id: params.pos_ticket_id,
            },
          },
          select: { reservation_id: true },
        })
      : null;
    const id = params.reservation_id ?? ticket?.reservation_id;
    const row =
      id &&
      (await db.reservations.findFirst({
        where: { id, store_id: store.storeId, status: { not: 'deleted' } },
        select: { id: true, guest_id: true },
      }));
    if (!row) throw problem('not_found');
    if (view === 'guest' && !row.guest_id) {
      throw problem('not_found', {
        detail: 'お客様が登録されていない予約です',
      });
    }
    return {
      reservationId: row.id,
      ...(row.guest_id ? { guestId: row.guest_id } : {}),
    };
  }

  /** 15 分後・営業日の終わり・開いてから 12 時間のうち、一番早い時刻 */
  private async nextExpiry(tx: Tx, storeId: string, openedAt: Date) {
    const { timeZone, settings } = await this.ledger.readHead(tx, storeId);
    const { serviceDate } = toServiceTime(
      openedAt,
      timeZone,
      settings.dayEndHour,
    );
    const dayEnd = toInstant(
      addDays(serviceDate, 1),
      (settings.dayEndHour - 24) * 60,
      timeZone,
    );
    return new Date(
      Math.min(
        Date.now() + SESSION_MINUTES * 60_000,
        openedAt.getTime() + MAX_HOURS * 3_600_000,
        dayEnd.getTime(),
      ),
    );
  }

  private async read(hash: string, tx: Tx): Promise<SessionRow | null> {
    // restaurants は search_path で解決する（既存の表。環境でスキーマ名が違う）
    const [row] = await tx.$queryRaw<SessionRow[]>`
      SELECT e.id, e.connection_id, e.api_key_id, e.role, e.staff_name,
        COALESCE(c.config->>'name', 'POS') AS connection_name,
        s.id AS store_id, COALESCE(s.display_name, rest.name) AS store_name, s.organization_id,
        o.name AS organization_name, s.restaurant_id, s.timezone, COALESCE(b.day_end_hour, 29) AS day_end_hour,
        s.status AS store_status, s.verification_status, s.is_demo,
        (SELECT count(*)::int FROM booking.inbox_items i
          WHERE i.store_id = s.id AND i.status = 'open' AND i.kind <> ALL(${[...INBOX_NOTICE_KINDS]})) AS open_inbox_count,
        COALESCE((SELECT json_agg(json_build_object('role', p.role, 'permission', p.permission, 'allowed', p.allowed))
          FROM business.role_permission_overrides p WHERE p.organization_id = o.id), '[]'::json) AS overrides,
        COALESCE((SELECT json_agg(json_build_object('flag', f.flag, 'enabled', f.enabled))
          FROM business.feature_flags f
          WHERE (f.store_id IS NULL OR f.store_id = s.id) AND f.user_id IS NULL), '[]'::json) AS features
      FROM booking.embed_launches e
      JOIN booking.channel_connections c ON c.id = e.connection_id AND c.status IN ('active', 'error')
      JOIN business.api_keys k ON k.id = e.api_key_id AND k.revoked_at IS NULL
        AND (k.expires_at IS NULL OR k.expires_at > now())
      JOIN business.stores s ON s.id = e.store_id AND s.status <> 'closed'
      JOIN business.organizations o ON o.id = s.organization_id AND o.status = 'active'
      LEFT JOIN restaurants rest ON rest.id = s.restaurant_id
      LEFT JOIN booking.store_settings b ON b.store_id = s.id
      WHERE e.session_hash = ${hash} AND e.revoked_at IS NULL AND e.session_expires_at > now()`;
    return row ?? null;
  }
}

const expired = () => unauthenticated('BUSINESS_SESSION_EXPIRED');

/** 共用端末で «操作者の PIN があればできる» 範囲だけ。店長の許可が要る操作は、台帳の画面でする */
const permissionsOf = (row: SessionRow): Set<BusinessPermission> =>
  new Set(
    [...permissionsOfRole(row.role, row.overrides)].filter(
      (permission) => PERMISSION_RULES[permission].device === 'own',
    ),
  );

const contextOf = (row: SessionRow): StoreContext => ({
  storeId: row.store_id,
  organizationId: row.organization_id,
  restaurantId: row.restaurant_id,
  timezone: row.timezone,
  isDemo: row.is_demo,
  isVerified: row.verification_status === 'verified',
  status: row.store_status,
  features: openFeatures(row.features),
  permissions: permissionsOf(row),
});

function statusOf(row: SessionRow): StoreStatus {
  if (row.store_status !== 'active') return row.store_status;
  if (row.is_demo) return 'practice';
  return row.verification_status === 'verified' ? 'active' : 'unverified';
}
const summaryOf = (row: SessionRow): EmbedSession['store'] => ({
  id: row.store_id,
  name: row.store_name,
  organizationId: row.organization_id,
  organizationName: row.organization_name,
  status: statusOf(row),
  role: row.role,
  permissions: [...permissionsOf(row)],
  features: [...openFeatures(row.features)],
  timeZone: row.timezone,
  dayEndHour: row.day_end_hour,
  openInboxCount: row.open_inbox_count,
});

function pathOf(view: EmbedSession['view'], context: EmbedContext): string {
  switch (view) {
    case 'ledger':
      return '/embed/ledger';
    case 'reservation_new':
      return '/embed/reservations/new';
    case 'reservation_detail':
      return `/embed/reservations/${context.reservationId}`;
    case 'guest':
      return `/embed/guests/${context.guestId}`;
  }
}
