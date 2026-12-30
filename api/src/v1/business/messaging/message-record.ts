import type {
  MessageRecord,
  MessageSummary,
} from '@shared/contracts/messaging';
import type { messages, Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import { readToldInApp } from '../../guest-notices/notice-outbox';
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

const toSummary = (row: SummaryRow, isToldInApp: boolean): MessageSummary => ({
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
  isToldInApp,
});
/** 通知の種類・日時・結果を、行と同じ順に返す。送信した文は含まない */
export async function toSummaries(
  tx: Tx,
  rows: readonly SummaryRow[],
): Promise<MessageSummary[]> {
  const told = await readToldInApp(
    tx,
    rows.map((row) => row.id),
  );
  return rows.map((row) => toSummary(row, told.has(row.id)));
}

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
  return toSummaries(tx, rows);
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
  const summaries = await toSummaries(tx, [...all, ...reminders]);
  const summaryOf = new Map(summaries.map((summary) => [summary.id, summary]));
  const reminderOf = new Map(
    reminders.map((row) => [row.reservation_id, summaryOf.get(row.id)!]),
  );
  for (const row of all) {
    latest.set(row.reservation_id!, {
      last: summaryOf.get(row.id)!,
      reminder: reminderOf.get(row.reservation_id) ?? null,
    });
  }
  return latest;
}
