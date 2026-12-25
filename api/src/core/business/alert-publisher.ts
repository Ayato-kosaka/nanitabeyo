import {
  ALERT_OF_AUDIT,
  type AlertEvent,
  type AlertParams,
  ruleOf,
} from '@shared/domain/alerts';
import type { Prisma } from '../../../../shared/prisma/client';

type Tx = Prisma.TransactionClient;

export type AlertMessage = {
  event: AlertEvent;
  organizationId: string;
  storeId?: string | null;
  /** 受け取るメンバー */
  memberIds: readonly string[];
  /** ⚠️ お客様の情報を入れない。そのまま画面とメールに出る */
  params: AlertParams & { threadId?: string };
  /** 同じ出来事を 2 回知らせないための鍵 */
  key: string;
};

/**
 * #2194 会社とログインの通知を積む。本体の変更と同じトランザクションで呼ぶ。
 * 送信は `v1/business/alerts` が後から行うので、ここで外部を呼ばない。
 */
export async function publishAlert(
  tx: Tx,
  { event, organizationId, storeId, memberIds, params, key }: AlertMessage,
): Promise<void> {
  const ids = [...new Set(memberIds)];
  if (ids.length === 0) return;
  const rule = ruleOf(event);
  const now = new Date();
  const base = {
    organization_id: organizationId,
    store_id: storeId ?? null,
    event,
    payload: params,
  };
  await tx.alert_deliveries.createMany({
    data: ids.flatMap((memberId) => {
      const row = {
        ...base,
        member_id: memberId,
        dedupe_key: `${event}:${key}:${memberId}`,
      };
      return [
        ...(rule.screen
          ? [{ ...row, channel: 'screen', status: 'sent', sent_at: now }]
          : []),
        ...(rule.email === 'always'
          ? [{ ...row, channel: 'email', status: 'queued' }]
          : []),
      ];
    }),
    skipDuplicates: true,
  });
}

export async function findOwnerIds(
  tx: Tx,
  organizationId: string,
): Promise<string[]> {
  const owners = await tx.members.findMany({
    where: {
      organization_id: organizationId,
      status: 'active',
      member_roles: { some: { role: 'owner' } },
    },
    select: { id: true },
  });
  return owners.map(({ id }) => id);
}

type AuditedChange = {
  auditId: bigint;
  organizationId: string;
  storeId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  detail?: Readonly<Record<string, unknown>>;
  actorId: string | null;
  actorName: string | null;
};

/**
 * 履歴に残る操作のうち、本人やオーナーに知らせるもの（shared/domain/alerts.ts の ALERT_OF_AUDIT）。
 *
 * 【設計】操作する側のそれぞれで通知を書くと、新しい画面を足したときに漏れる。
 * 「履歴を残した = 通知も出た」にして、通知の書き忘れを起こせないようにする。
 */
export async function publishAuditAlert(
  tx: Tx,
  change: AuditedChange,
): Promise<void> {
  const event = ALERT_OF_AUDIT[change.action];
  if (!event) return;
  const { organizationId, detail = {} } = change;
  const { to } = ruleOf(event);
  // 移譲は、移譲元と移譲先の 2 人
  // 対象の人。AI サービスとの接続は、接続した本人
  const personId =
    change.targetType === 'ai_connection'
      ? change.actorId
      : change.targetType === 'member' && change.targetId;
  const targetIds = personId
    ? [personId]
    : [detail.toMemberId, detail.fromMemberId].filter(
        (id): id is string => typeof id === 'string',
      );
  const owners = to === 'person' ? [] : await findOwnerIds(tx, organizationId);
  const people = to === 'owners' ? [] : targetIds;
  const [target] = targetIds.length
    ? await tx.members.findMany({
        where: { id: targetIds[0], organization_id: organizationId },
        select: { display_name: true },
      })
    : [];
  await publishAlert(tx, {
    event,
    organizationId,
    storeId: change.storeId,
    // 役割の変更は、変えた本人へは送らない。お金・ログイン・書き出しは、乗っ取りに気づけるよう本人にも送る
    memberIds: [...people, ...owners].filter(
      (id) => event !== 'member.changed' || id !== change.actorId,
    ),
    params: {
      action: change.action,
      actorName: change.actorName,
      personName: target?.display_name ?? null,
      ...(typeof detail.effectiveAt === 'string'
        ? { until: detail.effectiveAt }
        : {}),
    },
    key: String(change.auditId),
  });
}
