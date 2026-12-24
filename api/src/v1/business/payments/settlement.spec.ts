import type { CancellationTerms } from '@shared/domain/cancellationFee';
import {
  type FeeFacts,
  type MainFacts,
  planSettlement,
  type ReservationFacts,
  type SettlementFacts,
} from './settlement';

const START = Date.parse('2026-12-31T19:00:00+09:00');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 前日 30%・当日 50%・来なければ 100%。元の額は 10,000 円 */
const terms: CancellationTerms = {
  kind: 'card_guarantee',
  baseKind: 'course',
  tiers: [
    { unit: 'day', before: 1, rateBp: 3_000 },
    { unit: 'day', before: 0, rateBp: 5_000 },
  ],
  noShowRateBp: 10_000,
  baseMinor: 10_000,
  basePer: 'person',
  partySize: 2,
  maxFeeMinor: 10_000,
  currency: 'JPY',
};
const plan = (
  reservation: Partial<ReservationFacts>,
  main: Partial<MainFacts> | null,
  extra: Partial<Omit<SettlementFacts, 'fee'>> & {
    fee?: Partial<FeeFacts>;
  } = {},
) => {
  const { fee, ...rest } = extra;
  return planSettlement({
    nowMs: START - 10 * DAY,
    reservation: {
      status: 'confirmed',
      paymentStatus: 'none',
      startMs: START,
      partySize: 2,
      confirmedMs: START - 20 * DAY,
      leftMs: null,
      cancelledMs: null,
      cancelledBy: null,
      cancelReason: null,
      ...reservation,
    },
    visit: {
      startMs: START,
      serviceDate: '2026-12-31',
      timeZone: 'Asia/Tokyo',
      dayEndHour: 29,
    },
    needsApproval: false,
    terms,
    main: main && {
      status: 'card_saved',
      amountMinor: 10_000,
      capturedMinor: 0,
      refundedMinor: 0,
      linkExpiresMs: null,
      ...main,
    },
    fee: fee
      ? {
          status: 'pending',
          capturedMinor: 0,
          refundedMinor: 0,
          isWaived: false,
          linkExpiresMs: null,
          nextAttemptMs: null,
          ...fee,
        }
      : null,
    autoChargeAfterHours: null,
    ...rest,
  });
};
const byGuest = (at: number): Partial<ReservationFacts> => ({
  status: 'cancelled',
  cancelledBy: 'guest',
  cancelledMs: at,
});
const captured = { status: 'succeeded', capturedMinor: 10_000 } as const;

describe('予約の状態 × お金の状態', () => {
  it('仮押さえ: 入力を待ち、通ったら受ける。返事をする店では «返事待ち» へ', () => {
    const hold = { status: 'hold', confirmedMs: null } as const;
    expect(plan(hold, { status: 'pending' })).toEqual({
      paymentStatus: 'pending',
      step: null,
    });
    for (const status of ['card_saved', 'authorized'] as const) {
      expect(plan(hold, { status })).toEqual({
        paymentStatus: status,
        step: { do: 'accept', action: 'confirm' },
      });
    }
    expect(
      plan(hold, { status: 'authorized' }, { needsApproval: true }).step,
    ).toEqual({ do: 'accept', action: 'submit' });
  });
  it('返事待ち: 押さえたまま請求しない。受けたら確定、断ったら放す', () => {
    expect(
      plan({ status: 'requested', confirmedMs: null }, { status: 'authorized' })
        .step,
    ).toBeNull();
    expect(plan({}, { status: 'authorized' }).step).toEqual({
      do: 'capture',
      amountMinor: 10_000,
    });
    expect(
      plan(
        { ...byGuest(START - HOUR), cancelledBy: 'store', confirmedMs: null },
        { status: 'authorized' },
      ),
    ).toEqual({ paymentStatus: 'released', step: { do: 'cancel_main' } });
  });
  it('押さえの期限切れ: 入力をやめる。直後に通ったら席を取り直し、時間がたっていれば放す', () => {
    const expired: Partial<ReservationFacts> = {
      status: 'cancelled',
      cancelledBy: 'system',
      cancelReason: 'hold_expired',
      cancelledMs: START - 10 * DAY,
      confirmedMs: null,
    };
    expect(plan(expired, { status: 'pending' })).toEqual({
      paymentStatus: 'failed',
      step: { do: 'cancel_main' },
    });
    for (const status of ['card_saved', 'authorized'] as const) {
      expect(plan(expired, { status }).step).toEqual({ do: 'revive' });
    }
    // 返事をする店の席を、返事を待たずに取り直さない
    expect(
      plan(expired, { status: 'card_saved' }, { needsApproval: true }).step,
    ).toEqual({ do: 'release_card' });
    const later = { nowMs: START - 10 * DAY + HOUR };
    expect(plan(expired, { status: 'card_saved' }, later).step).toEqual({
      do: 'release_card',
    });
    expect(plan(expired, { status: 'authorized' }, later).step).toEqual({
      do: 'cancel_main',
    });
  });
  it('カードを預かった予約の取り消し: 無料の間は外す。期限の後は人が決める', () => {
    const free = byGuest(START - 3 * DAY);
    expect(plan(free, {})).toEqual({
      paymentStatus: 'released',
      step: { do: 'release_card' },
    });
    expect(plan(byGuest(START - DAY), {})).toEqual({
      paymentStatus: 'fee_pending',
      step: null,
    });
    for (const cancelledBy of ['store', 'media', 'system'] as const) {
      expect(plan({ ...byGuest(START - HOUR), cancelledBy }, {}).step).toEqual({
        do: 'release_card',
      });
    }
  });
  it('来なかった: 人が押すまで請求しない。自動にした店だけ、時間がたってから', () => {
    const missed = { status: 'no_show' } as const;
    const at = { nowMs: START + 30 * HOUR };
    expect(plan(missed, {}, at)).toEqual({
      paymentStatus: 'fee_pending',
      step: null,
    });
    const auto = { ...at, autoChargeAfterHours: 24 };
    expect(plan(missed, {}, auto).step).toEqual({
      do: 'charge_fee',
      amountMinor: 10_000,
    });
    expect(
      plan(missed, {}, { ...auto, nowMs: START + 23 * HOUR }).step,
    ).toBeNull();
    // 自動の請求は «来なかった» だけ。連絡のあった取り消しでは人が決める
    expect(
      plan(byGuest(START - HOUR), {}, { ...auto, nowMs: START + 30 * HOUR })
        .step,
    ).toBeNull();
  });
  it('押し間違いを戻すと、請求をやめてカードを預かったままに戻る', () => {
    for (const status of ['pending', 'requires_action'] as const) {
      expect(plan({}, {}, { fee: { status } })).toEqual({
        paymentStatus: 'card_saved',
        step: { do: 'cancel_fee', isFinal: false },
      });
    }
  });
  it('キャンセル料の進み', () => {
    const missed = { status: 'no_show' } as const;
    const at = (fee: Partial<FeeFacts>, nowMs = START + 2 * DAY) =>
      plan(missed, {}, { nowMs, fee });
    expect(at({ status: 'processing' }).step).toBeNull();
    expect(at({ nextAttemptMs: START + 3 * DAY }).step).toBeNull();
    expect(at({ nextAttemptMs: START + DAY }).step).toEqual({
      do: 'retry_fee',
    });
    const link = { status: 'requires_action', linkExpiresMs: START + 3 * DAY };
    expect(at(link as FeeFacts)).toEqual({
      paymentStatus: 'fee_pending',
      step: null,
    });
    expect(at(link as FeeFacts, START + 4 * DAY)).toEqual({
      paymentStatus: 'fee_failed',
      step: { do: 'cancel_fee', isFinal: true },
    });
    expect(at({ status: 'succeeded', capturedMinor: 10_000 })).toEqual({
      paymentStatus: 'fee_paid',
      step: { do: 'release_card' },
    });
    expect(at({ status: 'cancelled', isWaived: true })).toEqual({
      paymentStatus: 'waived',
      step: { do: 'release_card' },
    });
    expect(
      plan(
        missed,
        { status: 'released' },
        {
          nowMs: START + 2 * DAY,
          fee: {
            status: 'succeeded',
            capturedMinor: 10_000,
            refundedMinor: 10_000,
          },
        },
      ).paymentStatus,
    ).toBe('refunded');
  });
  it('同意した日数を過ぎたら、請求せずにカードを外す', () => {
    expect(
      plan({ status: 'no_show' }, {}, { nowMs: START + 31 * DAY }),
    ).toEqual({ paymentStatus: 'released', step: { do: 'release_card' } });
  });
  it('前払いの取り消し: 無料なら全額、期限の後は決まりの額を残して返す', () => {
    const refund = (reservation: Partial<ReservationFacts>) =>
      plan(reservation, captured).step;
    expect(refund(byGuest(START - 3 * DAY))).toEqual({
      do: 'refund_to',
      keepMinor: 0,
      reason: 'guest',
    });
    expect(refund(byGuest(START - HOUR))).toEqual({
      do: 'refund_to',
      keepMinor: 5_000,
      reason: 'guest',
    });
    expect(refund({ ...byGuest(START - HOUR), cancelledBy: 'store' })).toEqual({
      do: 'refund_to',
      keepMinor: 0,
      reason: 'store',
    });
    // 返し終わっていれば、もう何もしない
    expect(
      plan(byGuest(START - HOUR), { ...captured, refundedMinor: 5_000 }),
    ).toEqual({ paymentStatus: 'partially_refunded', step: null });
  });
  it('前払いで来なかった: 100% なら返さない。差額があれば、戻す時間を置いてから返す', () => {
    const half = { ...terms, noShowRateBp: 5_000 };
    const missed = { status: 'no_show' } as const;
    expect(plan(missed, captured, { nowMs: START + 2 * DAY }).step).toBeNull();
    expect(
      plan(missed, captured, { nowMs: START + HOUR, terms: half }).step,
    ).toBeNull();
    expect(
      plan(missed, captured, { nowMs: START + 2 * DAY, terms: half }).step,
    ).toEqual({ do: 'refund_to', keepMinor: 5_000, reason: 'guest' });
  });
  it('帰った: 1 日おいてカードを外す。前払いはそのまま', () => {
    const left = { status: 'left', leftMs: START + 2 * HOUR } as const;
    expect(plan(left, {}, { nowMs: START + 3 * HOUR }).step).toBeNull();
    expect(plan(left, {}, { nowMs: START + 27 * HOUR })).toEqual({
      paymentStatus: 'released',
      step: { do: 'release_card' },
    });
    expect(plan(left, captured, { nowMs: START + 27 * HOUR })).toEqual({
      paymentStatus: 'captured',
      step: null,
    });
  });
  it('取り消しを戻した: 外したカード・返したお金は戻らないので、登録し直してもらう', () => {
    expect(plan({}, { status: 'released' }).step).toEqual({ do: 'reopen' });
    expect(plan({}, { ...captured, refundedMinor: 10_000 }).step).toEqual({
      do: 'reopen',
    });
    const again = {
      status: 'pending',
      linkExpiresMs: START - 9 * DAY,
    } as const;
    expect(plan({}, again)).toEqual({ paymentStatus: 'pending', step: null });
    expect(plan({}, again, { nowMs: START - DAY })).toEqual({
      paymentStatus: 'none',
      step: { do: 'cancel_main' },
    });
  });
  it('お金の動きが無い予約には触らない', () => {
    expect(plan({ paymentStatus: 'none' }, null)).toEqual({
      paymentStatus: 'none',
      step: null,
    });
  });
});
