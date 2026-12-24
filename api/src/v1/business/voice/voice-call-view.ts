import type {
  VoiceCall,
  VoiceCallSummary,
  VoiceConfirmMode,
  VoiceCorrectionView,
  VoiceDraftView,
  VoiceMessageView,
  VoiceTurnView,
  VoiceWrittenView,
} from '@shared/contracts/voice';
import type { BusinessPermission } from '@shared/domain/permissions';
import type {
  CallConfidence,
  CallDoubt,
  VoiceSession,
  VoiceStore,
} from '@shared/domain/voice';
import type { Prisma } from '../../../../../shared/prisma/client';
import { isVirtual } from './voice-hold';

export const CALL_ROW = {
  id: true,
  channel: true,
  ledger: true,
  purpose: true,
  outcome: true,
  summary: true,
  caller_e164: true,
  rating: true,
  usage: true,
  started_at: true,
  ended_at: true,
  purge_after: true,
  purged_at: true,
  reservations: { select: { id: true, service_date: true, code: true } },
} satisfies Prisma.callsSelect;
export const CALL_DETAIL = {
  ...CALL_ROW,
  rating_note: true,
  session: true,
  turns: { orderBy: { seq: 'asc' } },
  tool_calls: {
    where: {
      name: {
        in: ['takeMessage', 'confirmBooking', 'changeBooking', 'cancelBooking'],
      },
    },
    orderBy: { seq: 'asc' },
  },
} satisfies Prisma.callsSelect;
type Row = Prisma.callsGetPayload<{ select: typeof CALL_ROW }>;
type DetailRow = Prisma.callsGetPayload<{ select: typeof CALL_DETAIL }>;
type Permissions = ReadonlySet<BusinessPermission>;

/** 通話の記録に残す、始めたときの決まり。あとで設定を変えても、その通話がどう動いたかを読める */
export type CallUsage = {
  confirmMode: VoiceConfirmMode;
  /** 音声の線をつなぐ、1 回かぎりの合言葉。つながったら消す */
  ticket?: { hash: string; untilMs: number };
  /** 終わったときに決めた確度（shared/domain/voice の assessCall） */
  confidence?: CallConfidence | null;
  doubts?: readonly CallDoubt[];
};

export function toSummary(
  row: Row,
  permissions: Permissions,
): VoiceCallSummary {
  const canRead = permissions.has('guest:read');
  const { confidence, doubts } = row.usage as Partial<CallUsage>;
  return {
    id: row.id,
    channel: row.channel as VoiceCallSummary['channel'],
    isDryRun: row.ledger === 'mock',
    startedMs: row.started_at.getTime(),
    endedMs: row.ended_at?.getTime() ?? null,
    purpose: row.purpose as VoiceCallSummary['purpose'],
    outcome: row.outcome as VoiceCallSummary['outcome'],
    summary: canRead ? row.summary : null,
    callerPhoneE164: permissions.has('guest:read_contact')
      ? row.caller_e164
      : null,
    reservation: row.reservations && {
      id: row.reservations.id,
      serviceDate: row.reservations.service_date.toISOString().slice(0, 10),
      code: row.reservations.code,
    },
    confidence: confidence ?? null,
    doubts: doubts ?? [],
    rating: row.rating as VoiceCallSummary['rating'],
    isPurged: row.purged_at !== null,
  };
}

/**
 * 通話 1 本。会話の途中の状態（session）は、客に復唱で読み上げる範囲だけを表示用の形に直して返す。
 * @param spoken いま話した文の読み（発言の番号 → 読み）
 */
export function toCall(
  row: DetailRow,
  names: Pick<VoiceStore, 'seatTypes' | 'courses'>,
  permissions: Permissions,
  corrections: readonly VoiceCorrectionView[] = [],
  spoken: ReadonlyMap<number, string> = new Map(),
): VoiceCall {
  const session = row.session as unknown as VoiceSession | null;
  const canRead = permissions.has('guest:read_sensitive');
  const usage = row.usage as Partial<CallUsage>;
  return {
    ...toSummary(row, permissions),
    confirmMode: usage.confirmMode ?? 'test',
    // 本物の電話の全文は、強い確認（voice:listen）が要る。ここで出すのは、画面で試した会話だけ
    turns: row.channel === 'browser' ? toTurns(row.turns, spoken) : [],
    lockedTurnCount: row.channel === 'phone' ? row.turns.length : 0,
    corrections,
    draft: session && !session.isEnded ? draftOf(session, names) : null,
    written: session ? writtenOf(session) : [],
    messages: canRead
      ? row.tool_calls
          .filter(({ name, is_ok }) => name === 'takeMessage' && is_ok)
          .map(({ args }) => {
            const { kind, body, isUrgent } = args as VoiceMessageView;
            return { kind, body, isUrgent };
          })
      : [],
    ratingNote: row.rating_note,
    purgeAfterMs: row.purged_at ? null : (row.purge_after?.getTime() ?? null),
  };
}

export const toTurns = (
  turns: DetailRow['turns'],
  spoken: ReadonlyMap<number, string> = new Map(),
): VoiceTurnView[] =>
  turns.map((turn) => ({
    seq: turn.seq,
    speaker: turn.speaker as VoiceTurnView['speaker'],
    text: turn.text,
    speech: spoken.get(turn.seq) ?? null,
    isInterrupted: turn.is_interrupted,
    atMs: turn.started_ms ?? 0,
  }));

function draftOf(
  { draft, hold }: VoiceSession,
  names: Pick<VoiceStore, 'seatTypes' | 'courses'>,
): VoiceDraftView {
  const nameIn = (
    rows: readonly { id: string; name: string }[],
    id: string | null,
  ) => rows.find((row) => row.id === id)?.name ?? null;
  return {
    serviceDate: draft.serviceDate,
    minute: draft.minute,
    partySize: draft.partySize,
    childCount: draft.childCount,
    seatTypeName: nameIn(names.seatTypes, draft.seatTypeId),
    courseName: nameIn(names.courses, draft.courseId),
    guestName: draft.guestName,
    phoneLast4: draft.guestPhoneE164?.slice(-4) ?? null,
    allergies: draft.allergies,
    requests: draft.requests,
    holdReservationId: hold && !isVirtual(hold.id) ? hold.id : null,
    holdExpiresMs: hold?.expiresMs ?? null,
  };
}

/** 書けたものは、復唱して «はい» をもらった中身と 1 対 1 */
function writtenOf(session: VoiceSession): VoiceWrittenView[] {
  const accepted = session.readbacks.filter(
    ({ status }) => status === 'accepted',
  );
  return session.written.map((item, index) => ({
    ...item,
    serviceDate:
      accepted.filter(({ kind }) => kind === item.kind)[
        session.written.slice(0, index).filter(({ kind }) => kind === item.kind)
          .length
      ]?.snapshot.serviceDate ??
      session.draft.serviceDate ??
      '',
  }));
}
