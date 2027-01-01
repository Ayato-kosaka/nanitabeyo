import type { ChannelBooking, MappingKind } from '@shared/contracts/channels';
import type { ReservationChanges } from '@shared/domain/ledger/commands';
import { isSame } from '@shared/domain/ledger/draft';
import type { FieldChange } from '@shared/domain/ledger/types';
import { cutText } from '@shared/domain/storableText';
import type { reservations } from '../../../../../shared/prisma/client';
import { type Mapped, mappingKey } from './channel-links.service';

const MINUTE = 60_000;

/** 台帳でもう来ないことになっている予約 */
export const isOver = (status: string) =>
  status === 'cancelled' || status === 'deleted';

/** サイトの 1 通を、台帳の言葉に直したもの */
export type Wish = ReturnType<typeof wishOf>;
export function wishOf(booking: ChannelBooking, mapped: Mapped) {
  const find = (kind: MappingKind, code: string) =>
    mapped.get(mappingKey(kind, code));
  const seatType = booking.seatTypeCode
    ? find('seat_type', booking.seatTypeCode)
    : undefined;
  const courses = new Map<string, number>();
  // 結び付いていないものは捨てずに、要望の欄で店の人に見せる
  const unknown: string[] = [];
  if (seatType && !seatType.internal_id) {
    unknown.push(`席: ${seatType.external_name ?? seatType.external_id}`);
  }
  for (const { code, name, quantity } of booking.courses) {
    const id = find('course', code)?.internal_id;
    if (id) courses.set(id, (courses.get(id) ?? 0) + quantity);
    else unknown.push(`コース: ${name ?? code} ×${quantity}`);
  }
  const { guest } = booking;
  return {
    startMs: booking.startMs,
    partySize: booking.partySize,
    childCount: Math.min(booking.childCount, booking.partySize),
    durationMinutes: booking.durationMinutes ?? undefined,
    seatTypeId: seatType?.internal_id ?? null,
    courses: inOrder(
      [...courses].map(([courseId, quantity]) => ({ courseId, quantity })),
    ),
    guestName: guest.name,
    guestPhoneE164: guest.phoneE164,
    guestEmail: guest.email,
    guestLanguage: guest.language,
    guestRequest:
      cutText([booking.request, ...unknown].filter(Boolean).join('\n'), 2000) ||
      null,
  };
}
export const detailsOf = (wish: Wish) => ({
  guestName: wish.guestName,
  guestPhoneE164: wish.guestPhoneE164,
  guestEmail: wish.guestEmail,
  guestLanguage: wish.guestLanguage,
  guestRequest: wish.guestRequest,
});
const inOrder = (courses: { courseId: string; quantity: number }[]) =>
  courses.sort((a, b) => (a.courseId < b.courseId ? -1 : 1));

/**
 * サイトから届いた姿 1 つ。`at` は控えた時刻（DB の時計）。
 * 照合の一覧で見つけたもの（`isListed`）は、一覧を頼んだ時刻。その後に届いた店の変更は、載っていることも、いないこともある
 */
export type Notice = { wish: Wish; at: number; isListed?: boolean };
/** サイトへ送った、店の変更 1 つ。`at` は届いた時刻。届いたか分からなければ Infinity（どちらも DB の時計） */
export type Sent = {
  startMs: number;
  partySize: number;
  sentAt: number;
  at: number;
};
/** 予約の履歴 1 件。`at` は操作した時刻。遅くとも、書いたトランザクションが始まった時刻 */
export type Written = {
  kind: string;
  isMedia: boolean;
  changes: Readonly<Record<string, FieldChange>>;
  at: number;
};

/**
 * サイトの側で変わった項目のうち、台帳とまだ違うもの。
 *
 * #2366 客がサイトで変えた項目は、通知 1 つずつを、その直前にサイトが持っていた姿と比べて決める。
 * サイトの姿は、前の通知か、その後に届いた店の変更である。店が送った人数が次の通知に載って戻っても、客の変更ではない。
 * 店が直した項目は、直した後に客が変えたときだけ上書きする。
 * 途中で変わって元に戻ったものも «変わった» に数える（2 名 → 1 名 → 2 名の最後の 2 名を、落とさない）。
 * 入れるのは、項目ごとに、客が最後に変えた値。最後の通知に違う値が載っていれば、それは後から届いた店の値である。
 * 店がその修正を元に戻した後に、載っている値のほうを入れると、店が取り消した値が戻り、客の変更は消える。
 *
 * @param notices 新しい版から順
 * @param history 書いた順
 * @param sent 新しい版から順
 * @param toldAt この時刻までに届いた通知は、値が決まった時点によらず数えない
 */
export function changesOf(
  notices: readonly Notice[],
  history: readonly Written[],
  row: reservations & {
    reservation_courses: { course_id: string | null; quantity: number }[];
  },
  {
    sent = [],
    toldAt = -Infinity,
  }: { sent?: readonly Sent[]; toldAt?: number } = {},
): ReservationChanges | null {
  const current: Wish = {
    startMs: row.start_at.getTime(),
    partySize: row.party_size,
    childCount: row.child_count,
    durationMinutes: lengthOf(row.start_at.getTime(), row.end_at.getTime()),
    seatTypeId: row.seat_type_id,
    courses: inOrder(
      row.reservation_courses.flatMap(({ course_id: courseId, quantity }) =>
        courseId ? [{ courseId, quantity }] : [],
      ),
    ),
    guestName: row.guest_name,
    guestPhoneE164: row.guest_phone_e164,
    guestEmail: row.guest_email,
    guestLanguage: row.guest_language,
    guestRequest: row.guest_request,
  };
  const steps = stepsOf(notices, sent);
  /** 客が最後に変えた値。台帳に入れるものが無ければ undefined */
  const wanted = (key: keyof Wish) => {
    const last = steps.findLastIndex(
      ({ wish, before }) =>
        !before.some((held) => isSame(held[key], wish[key])),
    );
    if (last < 0) return undefined;
    const { wish, at, isListed } = steps[last];
    if (at <= toldAt || isSame(wish[key], current[key])) return undefined;
    const settled = settledOf(history, key);
    if (!settled || at > settled.at) return wish[key];
    if (!isListed || !settled.isMedia) return undefined;
    // 一覧を待つ間に前の通知を台帳に入れると、その時刻は一覧を頼んだ時刻より後になる。時刻ではなく、版の順で比べる
    const taken = steps.findLastIndex((step) =>
      isSame(step.wish[key], current[key]),
    );
    return 0 <= taken && taken < last ? wish[key] : undefined;
  };
  const changed = (Object.keys(current) as (keyof Wish)[])
    .map((key) => [key, wanted(key)] as const)
    .filter(([, value]) => value !== undefined);
  return changed.length === 0 ? null : Object.fromEntries(changed);
}

/**
 * 通知を古い版から順に並べ、それぞれの直前にサイトが持っていた姿 `before` を付ける。
 * 届いたか分からない送信があれば、届いた場合と届かなかった場合の両方。何も分からなければ空
 */
function stepsOf(notices: readonly Notice[], sent: readonly Sent[]) {
  const updates = inTime(sent);
  let last: Notice | undefined;
  return inTime(notices).map((notice) => {
    const { wish, at } = last ?? { wish: undefined, at: -Infinity };
    let before: Partial<Wish>[] = wish ? [wish] : [];
    for (const { startMs, partySize, sentAt, at: deliveredAt } of updates) {
      // 前の通知より先に届いていれば前の通知に載っている。この通知の後に送ったものは、まだ載らない
      const isLater = sentAt > notice.at && !notice.isListed;
      if (deliveredAt <= at || isLater) continue;
      const held: Partial<Wish> = { ...wish, startMs, partySize };
      if (wish) held.childCount = Math.min(wish.childCount, partySize);
      before = deliveredAt <= notice.at ? [held] : [...before, held];
    }
    last = notice;
    return { ...notice, before };
  });
}
/** 古い版から順に並べる。後の版が先に届いていたら、前の版もその時までにサイトを出ている */
function inTime<T extends { at: number }>(newestFirst: readonly T[]): T[] {
  let limit = Infinity;
  return newestFirst
    .map((item) => {
      limit = Math.min(limit, item.at);
      return { ...item, at: limit };
    })
    .reverse();
}
const lengthOf = (startMs: number, endMs: number) =>
  Math.round((endMs - startMs) / MINUTE);

/** 履歴の行（台帳の項目の名前）から、`Wish` の項目の値を読む */
function valueOf(row: Readonly<Record<string, unknown>>, key: keyof Wish) {
  if (key === 'courses') return row.courseLines ?? [];
  if (key !== 'durationMinutes') return row[key];
  return lengthOf(Number(row.startMs), Number(row.endMs));
}

/** 項目の値が決まったこと 1 回。`isMedia` は、サイトの通知が決めた */
type Settled = { from: unknown; to: unknown; isMedia: boolean; at: number };
/**
 * 台帳のその項目の、いまの値が決まったとき。作ったときの値のままなら、作ったとき。履歴に無ければ undefined
 *
 * - 店が元に戻した修正は、無かったものとして数える。サイトの変更を店が戻したときは、店の修正として数える
 * - 店の行のロックを待った操作と、切れていた端末から後で届いた操作は、先に確定した履歴より早い時刻を持つ。
 *   同じ項目の前の変更より後に直す（ほかの項目の履歴とは比べない）
 */
function settledOf(
  history: readonly Written[],
  key: keyof Wish,
): Settled | undefined {
  const settled: Settled[] = [];
  let row: Record<string, unknown> = {};
  for (const { kind, isMedia, changes, at: writtenAt } of history) {
    const at = Math.max(writtenAt, settled.at(-1)?.at ?? -Infinity);
    const from = valueOf({ ...row, ...side(changes, 'from') }, key);
    row = { ...row, ...side(changes, 'to') };
    const to = valueOf(row, key);
    if (changes.row) settled.push({ from, to, isMedia, at });
    else if (!isSame(from, to)) {
      const undone =
        kind === 'undone'
          ? settled.findLastIndex(
              (it) => !it.isMedia && isSame(it.from, to) && isSame(it.to, from),
            )
          : -1;
      if (undone < 0) settled.push({ from, to, isMedia, at });
      else settled.length = undone;
    }
  }
  return settled.at(-1);
}
/** 履歴の前後どちらかの値。作った行は `row` にまとめて入っている */
function side(
  { row, ...fields }: Written['changes'],
  from: keyof FieldChange,
): Record<string, unknown> {
  return {
    ...(row?.[from] as object | null | undefined),
    ...Object.fromEntries(
      Object.entries(fields).map(([field, change]) => [field, change[from]]),
    ),
  };
}
