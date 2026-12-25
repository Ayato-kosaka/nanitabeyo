import { Injectable } from '@nestjs/common';
import {
  BUSINESS_PERMISSIONS,
  type BusinessPermission,
  type BusinessRole,
  deviceAccess,
  type MemberRole,
  resolvePermissions,
  type RolePermissionOverride,
} from '@shared/domain/permissions';
import { OWNER_TRANSFER_PAYOUT_LOCK_DAYS } from '@shared/contracts/company';
import { aiPermissions } from '@shared/domain/aiAccess';
import { permissionsOfScopes } from '@shared/domain/partnerScopes';
import { Prisma } from '../../../../shared/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { ActorContext } from './actor';
import type {
  DeviceAccess,
  OrganizationContext,
  StepUpClaim,
  StoreContext,
} from './business-context';
import type { SecondFactorState } from './second-factor';
import { hashSecret } from './secrets';

/** 店（と事業者）について、鍵の種類によらず要る列 */
type StoreRow = {
  store_id: string;
  organization_id: string;
  organization_status: 'active' | 'suspended' | 'closed';
  require_mfa: boolean;
  restaurant_id: string | null;
  timezone: string;
  store_status: StoreContext['status'];
  verification_status: string;
  is_demo: boolean;
  overrides: RolePermissionOverride[];
  features: { flag: string; enabled: boolean }[];
};

export type StoreAccess = {
  actor: ActorContext;
  store: StoreContext;
  isOrganizationActive: boolean;
  requiresSecondFactor: boolean;
};

/** ログインのトークンから取った «誰の・どのログインか» */
export type Login = { userId: string; sessionId: string };
export type LoginState = SecondFactorState & {
  /** 期限切れ・全端末ログアウト・退職で、このログインはもう使えない */
  isEnded: boolean;
  /** 本人か管理者が止めた。期限切れと違い、画面は端末に残した台帳まで消す */
  isRevoked: boolean;
};

/** 自分の PC・スマホのログインが続く長さ。最後の操作から 14 日、最長 30 日 */
const LOGIN_IDLE = Prisma.sql`interval '14 days'`;
const LOGIN_MAX = Prisma.sql`interval '30 days'`;

type LoginRow = {
  is_ended: boolean | null;
  is_revoked: boolean | null;
  second_factor_at: Date | null;
  is_enrolled: boolean;
};
/** 初めて来たログインには行がまだ無い（touch が作る）。無いことは «切れている» ではない */
const loginColumns = (login: Login) => Prisma.sql`
  (SELECT ms.revoked_at IS NOT NULL OR ms.expires_at <= now()
       OR ms.last_seen_at < now() - ${LOGIN_IDLE} OR ms.user_id <> ${login.userId}::uuid
     FROM business.member_sessions ms WHERE ms.auth_session_id = ${login.sessionId}::uuid) AS is_ended,
  (SELECT ms.revoked_at IS NOT NULL FROM business.member_sessions ms
     WHERE ms.auth_session_id = ${login.sessionId}::uuid AND ms.user_id = ${login.userId}::uuid) AS is_revoked,
  (SELECT ms.second_factor_at FROM business.member_sessions ms
     WHERE ms.auth_session_id = ${login.sessionId}::uuid) AS second_factor_at,
  EXISTS (SELECT 1 FROM business.second_factors sf
     WHERE sf.user_id = ${login.userId}::uuid AND sf.verified_at IS NOT NULL) AS is_enrolled`;
const toLoginState = (row: LoginRow): LoginState => ({
  isEnded: row.is_ended ?? false,
  isRevoked: row.is_revoked ?? false,
  isEnrolled: row.is_enrolled,
  verifiedAt: row.second_factor_at?.getTime() ?? null,
});

const OVERRIDES = Prisma.sql`COALESCE((
    SELECT json_agg(json_build_object('role', p.role, 'permission', p.permission, 'allowed', p.allowed))
    FROM business.role_permission_overrides p WHERE p.organization_id = o.id
  ), '[]'::json) AS overrides`;
const STORE_COLUMNS = Prisma.sql`
  s.id AS store_id, s.organization_id, o.status AS organization_status, o.require_mfa,
  s.restaurant_id, s.timezone, s.status AS store_status, s.verification_status, s.is_demo, ${OVERRIDES}`;

/** 店だけ・人だけ・«その店のその人» のどれかに当たる行。同じ機能に «開ける» と «閉じる» があれば閉じる */
const featuresFor = (userId: string | null) =>
  featuresOf(Prisma.sql`${userId}::uuid`);
const featuresOf = (userId: Prisma.Sql) => Prisma.sql`
  COALESCE((
    SELECT json_agg(json_build_object('flag', f.flag, 'enabled', f.enabled))
    FROM business.feature_flags f
    WHERE (f.store_id IS NULL OR f.store_id = s.id)
      AND (f.user_id IS NULL OR f.user_id = ${userId})
  ), '[]'::json) AS features`;

export function openFeatures(
  rows: readonly { flag: string; enabled: boolean }[],
): Set<string> {
  const closed = new Set(
    rows.filter((row) => !row.enabled).map((row) => row.flag),
  );
  return new Set(
    rows.map((row) => row.flag).filter((flag) => !closed.has(flag)),
  );
}

/** 共用端末で «いまの操作者なら» できること */
const permissionsOnDevice = (
  role: BusinessRole,
  maxRole: BusinessRole,
  overrides: readonly RolePermissionOverride[],
): Set<BusinessPermission> =>
  new Set(
    BUSINESS_PERMISSIONS.filter(
      (permission) =>
        deviceAccess(permission, role, maxRole, overrides) === 'allow',
    ),
  );

/**
 * #2194 «この鍵で、この店の何ができるか» を 1 往復で引く。
 *
 * 【設計】所属・役割・店のまとまり・上書き・機能フラグを 1 本の SQL にまとめる。
 * 台帳の画面は数秒おきに読みに来るので、ここの往復がそのまま全部の口の遅さになる。
 * 控え（キャッシュ）は持たない。退職した人・外した端末が、次の 1 回目から入れなくなることを優先する。
 */
@Injectable()
export class BusinessAccessRepository {
  constructor(private readonly prismaService: PrismaService) {}

  private get db() {
    return this.prismaService.prisma;
  }

  /** ログインした人。その店（の事業者）に所属していなければ null */
  async findMember(
    login: Login,
    storeId: string,
  ): Promise<(StoreAccess & { login: LoginState }) | null> {
    const { userId } = login;
    const [row] = await this.db.$queryRaw<
      (StoreRow &
        LoginRow & {
          member_id: string;
          member_name: string;
          roles: MemberRole[];
          group_ids: string[];
        })[]
    >`
      SELECT ${STORE_COLUMNS}, ${featuresFor(userId)}, ${loginColumns(login)},
        m.id AS member_id, m.display_name AS member_name,
        ${MEMBER_ROLES} AS roles,
        ARRAY(SELECT g.group_id FROM business.store_group_members g WHERE g.store_id = s.id) AS group_ids
      FROM business.stores s
      JOIN business.organizations o ON o.id = s.organization_id
      JOIN business.members m
        ON m.organization_id = o.id AND m.user_id = ${userId}::uuid AND m.status = 'active'
      WHERE s.id = ${storeId}::uuid`;
    if (!row) return null;
    const permissions = resolvePermissions(
      row.roles,
      row.overrides,
      row.store_id,
      row.group_ids,
    );
    // 同じ事業者でも、担当でない店は見えない
    if (permissions.size === 0) return null;
    const access = this.toAccess(row, permissions, {
      kind: 'member',
      userId,
      memberId: row.member_id,
      name: row.member_name,
    });
    return { ...access, login: toLoginState(row) };
  }

  /** 事業者そのものへの操作（店を足す・人を招く・請求） */
  async findOrganizationMember(
    login: Login,
    organizationId: string,
  ): Promise<{
    login: LoginState;
    actor: ActorContext;
    organization: OrganizationContext;
    isOrganizationActive: boolean;
    requiresSecondFactor: boolean;
  } | null> {
    const { userId } = login;
    const [row] = await this.db.$queryRaw<
      (LoginRow & {
        organization_status: string;
        require_mfa: boolean;
        member_id: string;
        member_name: string;
        roles: MemberRole[];
        overrides: RolePermissionOverride[];
      })[]
    >`
      SELECT ${loginColumns(login)}, o.status AS organization_status, o.require_mfa, ${OVERRIDES},
        m.id AS member_id, m.display_name AS member_name, ${MEMBER_ROLES} AS roles
      FROM business.organizations o
      JOIN business.members m
        ON m.organization_id = o.id AND m.user_id = ${userId}::uuid AND m.status = 'active'
      WHERE o.id = ${organizationId}::uuid`;
    if (!row) return null;
    return {
      login: toLoginState(row),
      actor: {
        kind: 'member',
        userId,
        memberId: row.member_id,
        name: row.member_name,
      },
      organization: {
        organizationId,
        permissions: resolvePermissions(row.roles, row.overrides, null),
      },
      isOrganizationActive: row.organization_status === 'active',
      requiresSecondFactor: row.require_mfa,
    };
  }

  /** どの店にも結び付かない口（自分の一覧・事業者の登録・運営）で要る、ログインの状態 */
  async findLogin(login: Login): Promise<LoginState> {
    const [row] = await this.db.$queryRaw<LoginRow[]>`
      SELECT ${loginColumns(login)}`;
    return toLoginState(row);
  }

  /**
   * 共用端末。操作者の鍵（PIN を通した印）が生きていれば、その人の役割で動く。
   * 生きていない間は «見るだけ»。どちらも端末に許した上限（max_role）を超えない。
   */
  async findDevice(
    token: string,
    staffSession: string | null,
  ): Promise<
    | (StoreAccess & {
        deviceAccess: DeviceAccess;
        isRevoked: boolean;
      })
    | null
  > {
    const hash = hashSecret(token);
    const [row] = await this.db.$queryRaw<
      (StoreRow & {
        device_id: string;
        device_name: string;
        max_role: BusinessRole;
        is_revoked: boolean;
        is_stale_key: boolean;
        pin_scope: 'every_write' | 'manager_only';
        staff_id: string | null;
        staff_name: string | null;
        staff_role: BusinessRole | null;
      })[]
    >`
      SELECT ${STORE_COLUMNS}, ${featuresFor(null)}, s.pin_scope,
        dev.id AS device_id, dev.name AS device_name, dev.max_role,
        dev.revoked_at IS NOT NULL OR COALESCE(dev.last_seen_at, dev.created_at) < now() - interval '90 days' AS is_revoked,
        dev.token_hash <> ${hash} AND dev.previous_valid_until <= now() AS is_stale_key,
        f.id AS staff_id, f.name AS staff_name, f.role AS staff_role
      FROM business.devices dev
      JOIN business.stores s ON s.id = dev.store_id
      JOIN business.organizations o ON o.id = s.organization_id
      LEFT JOIN business.staff_sessions ss
        ON ss.token_hash = ${staffSession ? hashSecret(staffSession) : null} AND ss.device_id = dev.id
        AND ss.ended_at IS NULL AND ss.expires_at > now()
        AND ss.last_seen_at > now() - make_interval(mins => s.pin_idle_minutes)
      LEFT JOIN business.staff f ON f.id = ss.staff_id AND f.store_id = dev.store_id AND f.is_active
      WHERE dev.token_hash = ${hash} OR dev.previous_token_hash = ${hash}`;
    if (!row) return null;
    if (row.is_stale_key && !row.is_revoked) {
      // 入れ替えたはずの旧い鍵が後から来た = 鍵の複製がある。どちらが本物か分からないので両方止める
      await this.db.$executeRaw`
        UPDATE business.devices SET revoked_at = now() WHERE id = ${row.device_id}::uuid AND revoked_at IS NULL`;
    }
    const { max_role, overrides } = row;
    // 店が «PIN は店長の操作だけ» にしていれば、スタッフの操作は端末の名前で残す
    const role =
      row.staff_role ?? (row.pin_scope === 'manager_only' ? 'staff' : 'viewer');
    const permissions = permissionsOnDevice(role, max_role, overrides);
    const access = this.toAccess(
      row,
      permissions,
      row.staff_id
        ? {
            kind: 'staff',
            deviceId: row.device_id,
            staffId: row.staff_id,
            name: row.staff_name!,
          }
        : { kind: 'device', deviceId: row.device_id, name: row.device_name },
    );
    return {
      ...access,
      deviceAccess: (permission) =>
        permissions.has(permission)
          ? 'allow'
          : deviceAccess(permission, row.staff_role, max_role, overrides),
      isRevoked: row.is_revoked || row.is_stale_key,
    };
  }

  /**
   * 後から届いた操作を «その時刻に押した人» として扱うための、人と権限。
   * その時刻に PIN を通していた記録があれば本人。無ければ（切れている間に端末の中で交代した）
   * 端末の名前に申告の名前を添え、スタッフの権限までに留める。この店の人でなければ null。
   */
  async findPastOperator(
    deviceId: string,
    claimedStaffId: string,
    at: Date,
  ): Promise<{
    actor: ActorContext;
    permissions: ReadonlySet<BusinessPermission>;
  } | null> {
    const [row] = await this.db.$queryRaw<
      {
        device_name: string;
        max_role: BusinessRole;
        staff_id: string;
        staff_name: string;
        staff_role: BusinessRole;
        is_active: boolean;
        is_known: boolean;
        overrides: RolePermissionOverride[];
      }[]
    >`
      SELECT dev.name AS device_name, dev.max_role, f.id AS staff_id, f.name AS staff_name,
        f.role AS staff_role, f.is_active,
        EXISTS (SELECT 1 FROM business.staff_sessions ss
          WHERE ss.device_id = dev.id AND ss.staff_id = f.id
            AND ss.started_at <= ${at} AND COALESCE(ss.ended_at, ss.expires_at) >= ${at}) AS is_known,
        COALESCE((
          SELECT json_agg(json_build_object('role', p.role, 'permission', p.permission, 'allowed', p.allowed))
          FROM business.role_permission_overrides p WHERE p.organization_id = s.organization_id
        ), '[]'::json) AS overrides
      FROM business.devices dev
      JOIN business.stores s ON s.id = dev.store_id
      JOIN business.staff f ON f.store_id = dev.store_id AND f.id::text = ${claimedStaffId}
      WHERE dev.id = ${deviceId}::uuid`;
    if (!row || (!row.is_known && !row.is_active)) return null;
    const role = row.is_known ? row.staff_role : 'staff';
    return {
      actor: row.is_known
        ? {
            kind: 'staff',
            deviceId,
            staffId: row.staff_id,
            name: row.staff_name,
          }
        : {
            kind: 'device',
            deviceId,
            name: `${row.device_name} / ${row.staff_name}`,
          },
      permissions: permissionsOnDevice(role, row.max_role, row.overrides),
    };
  }

  /**
   * 店長の «この 1 回だけ» の許しを使う。中身の違う要求・別の権限・使ったあとには効かない。
   * @param isRepeatable 同じ要求を 2 回送っても 1 回しか効かない口（台帳の操作）だけ true。
   *   返事が届かずに送り直したときに、許しを取り直させないため
   */
  async redeemApproval(input: {
    storeId: string;
    permission: BusinessPermission;
    claim: StepUpClaim;
    isRepeatable?: boolean;
  }): Promise<{ id: string } | null> {
    const { storeId, permission, claim, isRepeatable = false } = input;
    const [approval] = await this.db.$queryRaw<{ id: string }[]>`
      UPDATE business.step_up_approvals a SET used_at = COALESCE(a.used_at, now())
      FROM business.staff f
      WHERE a.token_hash = ${claim.tokenHash} AND a.body_hash = ${claim.bodyHash}
        AND a.store_id = ${storeId}::uuid AND a.permission = ${permission}
        AND a.expires_at > now() AND (a.used_at IS NULL OR ${isRepeatable})
        AND f.id = a.approver_staff_id AND f.is_active
      RETURNING a.id`;
    return approval ?? null;
  }

  /**
   * 外部のシステムの鍵。できることは、鍵を作るときに選んだ範囲だけ。
   * @param ip 鍵に接続元が決めてあれば、そこから来たときだけ通す
   */
  async findApiKey(
    key: string,
    ip: string | null,
  ): Promise<StoreAccess | null> {
    const [row] = await this.db.$queryRaw<
      (StoreRow & { key_id: string; key_name: string; scopes: string[] })[]
    >`
      SELECT ${STORE_COLUMNS}, ${featuresFor(null)},
        k.id AS key_id, k.name AS key_name, k.scopes
      FROM business.api_keys k
      JOIN business.stores s ON s.id = k.store_id
      JOIN business.organizations o ON o.id = s.organization_id
      WHERE k.key_hash = ${hashSecret(key)}
        AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())
        AND (k.allowed_cidrs = '{}' OR ${ip}::inet <<= ANY(k.allowed_cidrs::cidr[]))`;
    if (!row) return null;
    return this.toAccess(row, permissionsOfScopes(row.scopes), {
      kind: 'api_key',
      apiKeyId: row.key_id,
      name: row.key_name,
      scopes: row.scopes,
    });
  }

  /**
   * #2281 AI サービスとの接続で操作できる店舗。`storeId` を指定すれば、その 1 店舗だけ。
   * 接続の解除・期限・担当者の停止・役割の変更は、次の呼び出しから反映される（控えを持たない）。
   */
  async findAiStores(
    connectionId: string,
    storeId: string | null = null,
  ): Promise<StoreAccess[]> {
    const rows = await this.db.$queryRaw<
      (StoreRow & {
        user_id: string;
        member_id: string;
        member_name: string;
        client_name: string;
        scopes: string[];
        roles: MemberRole[];
        group_ids: string[];
      })[]
    >`
      SELECT ${STORE_COLUMNS}, ${featuresOf(Prisma.sql`m.user_id`)}, c.scopes,
        m.user_id, m.id AS member_id, m.display_name AS member_name, k.display_name AS client_name,
        ${MEMBER_ROLES} AS roles,
        ARRAY(SELECT g.group_id FROM business.store_group_members g WHERE g.store_id = s.id) AS group_ids
      FROM business.ai_connections c
      JOIN business.oauth_clients k ON k.id = c.oauth_client_id AND k.blocked_at IS NULL
      JOIN business.members m ON m.id = c.member_id AND m.status = 'active' AND m.user_id IS NOT NULL
      JOIN business.ai_connection_stores cs ON cs.ai_connection_id = c.id
      JOIN business.stores s ON s.id = cs.store_id AND s.organization_id = c.organization_id
      JOIN business.organizations o ON o.id = s.organization_id
      WHERE c.id = ${connectionId}::uuid AND c.revoked_at IS NULL AND c.expires_at > now()
        AND (${storeId}::uuid IS NULL OR s.id = ${storeId}::uuid)
      ORDER BY s.created_at, s.id`;
    return rows.flatMap((row) => {
      const permissions = aiPermissions(
        resolvePermissions(
          row.roles,
          row.overrides,
          row.store_id,
          row.group_ids,
        ),
        row.scopes,
      );
      if (permissions.size === 0) return [];
      return this.toAccess(row, permissions, {
        kind: 'store_ai',
        userId: row.user_id,
        memberId: row.member_id,
        connectionId,
        name: `${row.member_name}（${row.client_name}）`,
      });
    });
  }

  /** 当社の運営か。違えば null */
  async findOperator(userId: string): Promise<'admin' | 'support' | null> {
    const operator = await this.db.operators.findUnique({
      where: { user_id: userId },
      select: { role: true },
    });
    return (operator?.role as 'admin' | 'support' | undefined) ?? null;
  }

  /** 店を選ぶ前から効く、その人に開いている機能 */
  async findUserFeatures(userId: string): Promise<Set<string>> {
    const rows = await this.db.feature_flags.findMany({
      where: { user_id: userId, store_id: null },
      select: { flag: true, enabled: true },
    });
    return openFeatures(rows);
  }

  /** オーナーが替わった直後の会社。受取口座を変えられるようになる日時 */
  async findPayoutLock(organizationId: string): Promise<Date | null> {
    const [row] = await this.db.$queryRaw<{ until: Date | null }[]>`
      SELECT max(ot.completed_at) + make_interval(days => ${OWNER_TRANSFER_PAYOUT_LOCK_DAYS}::int) AS until
      FROM business.owner_transfers ot
      WHERE ot.organization_id = ${organizationId}::uuid AND ot.status = 'completed'`;
    return row?.until && row.until.getTime() > Date.now() ? row.until : null;
  }

  /** 最後に使った時刻。台帳は数秒おきに来るので、書くのは間を空ける */
  async touch(
    actor: ActorContext,
    credential: { login?: Login; staffSession?: string | null },
  ): Promise<void> {
    if (credential.login) {
      await this.db.$executeRaw`
        INSERT INTO business.member_sessions AS ms (auth_session_id, user_id, expires_at)
        VALUES (${credential.login.sessionId}::uuid, ${credential.login.userId}::uuid, now() + ${LOGIN_MAX})
        ON CONFLICT (auth_session_id) DO UPDATE SET last_seen_at = now()
        WHERE ms.revoked_at IS NULL AND ms.last_seen_at < now() - interval '1 minute'`;
    }
    if (actor.kind === 'staff' || actor.kind === 'device') {
      await this.db.$executeRaw`
        UPDATE business.devices SET last_seen_at = now()
        WHERE id = ${actor.deviceId}::uuid
          AND (last_seen_at IS NULL OR last_seen_at < now() - interval '1 minute')`;
    }
    if (actor.kind === 'staff' && credential.staffSession) {
      // 店が決めた «触らないまま何分» は 1 分から。15 秒より粗いと、使っている人が追い出される
      await this.db.$executeRaw`
        UPDATE business.staff_sessions SET last_seen_at = now()
        WHERE token_hash = ${hashSecret(credential.staffSession)} AND ended_at IS NULL
          AND last_seen_at < now() - interval '15 seconds'`;
    }
    if (actor.kind === 'store_ai') {
      await this.db.$executeRaw`
        UPDATE business.ai_connections SET last_used_at = now()
        WHERE id = ${actor.connectionId}::uuid
          AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`;
    }
    if (actor.kind === 'api_key') {
      await this.db.$executeRaw`
        UPDATE business.api_keys SET last_used_at = now()
        WHERE id = ${actor.apiKeyId}::uuid
          AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`;
    }
  }

  private toAccess(
    row: StoreRow,
    permissions: ReadonlySet<BusinessPermission>,
    actor: ActorContext,
  ): StoreAccess {
    return {
      actor,
      isOrganizationActive: row.organization_status === 'active',
      requiresSecondFactor: row.require_mfa,
      store: {
        storeId: row.store_id,
        organizationId: row.organization_id,
        restaurantId: row.restaurant_id,
        timezone: row.timezone,
        isDemo: row.is_demo,
        isVerified: row.verification_status === 'verified',
        status: row.store_status,
        features: openFeatures(row.features),
        permissions,
      },
    };
  }
}

const MEMBER_ROLES = Prisma.sql`COALESCE((
  SELECT json_agg(json_build_object('role', r.role, 'storeId', r.store_id, 'groupId', r.group_id))
  FROM business.member_roles r WHERE r.member_id = m.id
), '[]'::json)`;
