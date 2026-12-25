import type { VoiceCorrectionView } from '@shared/contracts/voice';
import type { BusinessPermission } from '@shared/domain/permissions';
import type { CourseLine, FieldChange } from '@shared/domain/ledger/types';
import type { Tx } from '../../../core/business';
import { hideFromChanges, toEvent } from '../../../core/ledger';

/** 台帳の項目 → 画面で «直した所» として見せる項目。卓の割り当ては聞き取りと関係が無いので含めない */
const FIELDS: Readonly<Record<string, VoiceCorrectionView['field']>> = {
  status: 'status',
  startMs: 'startMs',
  partySize: 'partySize',
  childCount: 'childCount',
  seatTypeId: 'seatType',
  courseLines: 'courses',
  guestName: 'guestName',
  guestPhoneE164: 'guestPhone',
  allergies: 'allergies',
  guestRequest: 'guestRequest',
};

/**
 * #2194 AI が取った予約を、店の人があとから直した所。
 *
 * 【設計】直した記録を別に持たない。予約の履歴がもう全部を持っているので、そこから読む。
 * 聞き取りの誤りがどの項目に多いかを、店と一緒に確かめるために見せる。
 */
export async function readCorrections(
  db: Tx,
  store: { storeId: string; permissions: ReadonlySet<BusinessPermission> },
  reservationIds: readonly string[],
  since: Date,
): Promise<VoiceCorrectionView[]> {
  if (reservationIds.length === 0) return [];
  const rows = await db.reservation_events.findMany({
    where: {
      store_id: store.storeId,
      reservation_id: { in: [...reservationIds] },
      entity: 'reservation',
      actor_kind: { in: ['member', 'staff'] },
      occurred_at: { gte: since },
    },
    orderBy: { id: 'asc' },
    take: 200,
  });
  const events = rows.map(toEvent);
  const seatTypeIds = events.flatMap(({ changes }) =>
    [changes.seatTypeId?.from, changes.seatTypeId?.to].filter(
      (id): id is string => typeof id === 'string',
    ),
  );
  const seatTypes = seatTypeIds.length
    ? await db.seat_types.findMany({
        where: { id: { in: seatTypeIds }, store_id: store.storeId },
        select: { id: true, name: true },
      })
    : [];
  const wordsOf = (field: string, value: unknown): string | number | null => {
    if (value === null || value === undefined || value === '') return null;
    if (field === 'seatTypeId')
      return seatTypes.find(({ id }) => id === value)?.name ?? null;
    if (field === 'courseLines')
      return listed((value as CourseLine[]).map(({ name }) => name));
    if (Array.isArray(value)) return listed(value as string[]);
    return typeof value === 'number' ? value : String(value);
  };

  const corrections = new Map<string, VoiceCorrectionView>();
  for (const { entityId, changes, actor, occurredMs } of events) {
    const visible = hideFromChanges(changes, store.permissions);
    for (const [key, change] of Object.entries(visible) as [
      string,
      FieldChange,
    ][]) {
      const field = FIELDS[key];
      if (!field) continue;
      // 来店・退店は «直した» ではない
      if (field === 'status' && change.to !== 'cancelled') continue;
      const slot = `${entityId}:${field}`;
      corrections.set(slot, {
        reservationId: entityId,
        field,
        from: corrections.get(slot)?.from ?? wordsOf(key, change.from),
        to: wordsOf(key, change.to),
        byName: actor.name,
        atMs: occurredMs,
      });
    }
  }
  // 直してから元へ戻したものは、直していないのと同じ。見せられない値（両方 null）は残す
  return [...corrections.values()].filter(
    ({ from, to }) => from !== to || (from === null && to === null),
  );
}

const listed = (words: readonly string[]) => words.join('、') || null;
