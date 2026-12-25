import type { Reservation } from '@shared/domain/ledger/types';
import type { Tx } from '../../../core/business';
import type { LedgerWritten, OutboxEntry } from '../../../core/ledger';

const VISITED: ReadonlySet<string> = new Set(['seated', 'paid', 'left']);

/** «なに食べよ» から入った予約か。店のサイトのボタンと電話は入れない */
export const isFromApp = (row: Reservation) =>
  row.source === 'store_page' ||
  row.source === 'ai_chat' ||
  row.sourceDishMediaId !== null;

type Outcome = {
  kind: 'reservation' | 'visit';
  atMs: number;
  invalidReason: string | null;
};
/** いまの予約から «残すべき結果» を決める。何度呼んでも同じ答えになる */
export function outcomesOf(
  was: Reservation | undefined,
  now: Reservation,
): Outcome[] {
  const isVisited = VISITED.has(now.status);
  const wasVisited = was !== undefined && VISITED.has(was.status);
  return [
    ...(now.confirmedMs === null
      ? []
      : [
          {
            kind: 'reservation' as const,
            atMs: now.confirmedMs,
            invalidReason:
              now.status === 'cancelled' || now.status === 'deleted'
                ? now.status
                : null,
          },
        ]),
    ...(isVisited || wasVisited
      ? [
          {
            kind: 'visit' as const,
            atMs: now.seatedMs ?? now.startMs,
            // 押し間違いの取り消し。もう一度 «来店» にすると、同じ行が有効に戻る
            invalidReason: isVisited ? null : 'undone',
          },
        ]
      : []),
  ];
}

/**
 * #2194 «なに食べよ» から入った予約と来店を、表示や地図と同じ表に残す。
 *
 * 【設計】台帳の変更と同じトランザクションで書く。画面・電話・POS のどこから «来店» にしても同じように残り、
 * 取り消しや押し間違いの取り消しにも追従する。入口ごとに書くと、書き忘れた入口の来店だけが数から消える。
 */
export async function recordOutcomes(
  { storeId, before, after, patch, actor }: LedgerWritten,
  tx: Tx,
): Promise<OutboxEntry[]> {
  const ids = new Set(
    patch.flatMap((op) =>
      op.table === 'reservations'
        ? [op.op === 'insert' ? op.row.id : op.id]
        : [],
    ),
  );
  for (const id of ids) {
    const [was, now] = [before.reservations[id], after.reservations[id]];
    if (!now || was?.status === now.status || !isFromApp(now)) continue;
    const userId = actor.kind === 'guest' ? actor.userId : null;
    for (const { kind, atMs, invalidReason } of outcomesOf(was, now)) {
      await tx.$executeRaw`
        INSERT INTO ads.outcome_events AS old
          (kind, restaurant_id, dish_media_id, reservation_id, actor_user_id, source, dedupe_key, occurred_at, invalid_reason)
        SELECT ${kind}, sto.restaurant_id, med.id, ${id}::uuid, ${userId}::uuid, ${now.source},
          ${`${kind}:${id}`}, to_timestamp(${atMs}::double precision / 1000),
          CASE WHEN EXISTS (
            SELECT 1 FROM business.members mem
            WHERE mem.organization_id = sto.organization_id AND mem.status = 'active'
              AND mem.user_id = COALESCE(${userId}::uuid, (
                SELECT booked.actor_user_id FROM ads.outcome_events booked
                WHERE booked.dedupe_key = ${`reservation:${id}`}))
          ) THEN 'own_store' ELSE ${invalidReason}::text END
        FROM business.stores sto
        LEFT JOIN dish_media med ON med.id = ${now.sourceDishMediaId}::uuid
        WHERE sto.id = ${storeId}::uuid AND sto.restaurant_id IS NOT NULL
        ON CONFLICT (dedupe_key) DO UPDATE SET
          occurred_at = EXCLUDED.occurred_at,
          invalid_reason = CASE WHEN old.invalid_reason IN ('own_store', 'operator') THEN old.invalid_reason ELSE EXCLUDED.invalid_reason END`;
    }
  }
  return [];
}
