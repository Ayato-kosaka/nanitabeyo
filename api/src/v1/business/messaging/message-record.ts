import type {
  MessageRecord,
  MessageSummary,
} from '@shared/contracts/messaging';
import type { messages, Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import { isPracticeId } from './message-sender';

const SUMMARY = {
  id: true,
  reservation_id: true,
  kind: true,
  channel: true,
  recipient_masked: true,
  status: true,
  error_code: true,
  provider_id: true,
  created_at: true,
  sent_at: true,
  result_at: true,
} satisfies Prisma.messagesSelect;
type SummaryRow = Pick<messages, keyof typeof SUMMARY>;

/** 通知の種類・日時・結果。送信した文は含まない */
export const toSummary = (row: SummaryRow): MessageSummary => ({
  id: row.id,
  kind: row.kind as MessageRecord['kind'],
  channel: row.channel as MessageRecord['channel'],
  recipient: row.recipient_masked,
  status: row.status as MessageRecord['status'],
  error: row.error_code as MessageRecord['error'],
  createdMs: row.created_at.getTime(),
  sentMs: row.sent_at?.getTime() ?? null,
  resultMs: row.result_at?.getTime() ?? null,
  isPractice: isPracticeId(row.provider_id),
});

/** 予約 1 件について、詳細の画面に出す通知の数。これより古いものは、送信履歴で確認する */
const MAX_IN_DETAIL = 50;
/** 1 件の予約の通知を、新しい順に返す */
export async function readMessagesOf(
  tx: Tx,
  reservationId: string,
): Promise<MessageSummary[]> {
  const rows = await tx.messages.findMany({
    where: { reservation_id: reservationId },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: MAX_IN_DETAIL,
    select: SUMMARY,
  });
  return rows.map(toSummary);
}

export type LatestMessages = {
  last: MessageSummary | null;
  /** 最後の「来店前の確認」 */
  reminder: MessageSummary | null;
};
/** 一覧に出す分。予約ごとに、最後の通知と最後の「来店前の確認」だけを読む */
export async function readLatestMessages(
  tx: Tx,
  reservationIds: readonly string[],
): Promise<ReadonlyMap<string, LatestMessages>> {
  const latest = new Map<string, LatestMessages>();
  if (reservationIds.length === 0) return latest;
  const newestFirst = [
    { reservation_id: 'asc' },
    { created_at: 'desc' },
    { id: 'desc' },
  ] satisfies Prisma.messagesOrderByWithRelationInput[];
  const read = (kind?: 'reminder') =>
    tx.messages.findMany({
      where: { reservation_id: { in: [...reservationIds] }, kind },
      orderBy: newestFirst,
      distinct: ['reservation_id'],
      select: SUMMARY,
    });
  const [all, reminders] = [await read(), await read('reminder')];
  const reminderOf = new Map(
    reminders.map((row) => [row.reservation_id, toSummary(row)]),
  );
  for (const row of all) {
    latest.set(row.reservation_id!, {
      last: toSummary(row),
      reminder: reminderOf.get(row.reservation_id) ?? null,
    });
  }
  return latest;
}
