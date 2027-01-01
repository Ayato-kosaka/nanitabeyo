import type { CancellationTerms } from '@shared/domain/cancellationFee';
import {
  type FeeFacts,
  guestSettlement,
  type MainFacts,
  planSettlement,
  refundDue,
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
const factsOf = (
  reservation: Partial<ReservationFacts>,
  main: Partial<MainFacts> | null,
  extra: Partial<Omit<SettlementFacts, 'fee'>> & {
    fee?: Partial<FeeFacts>;
  } = {},
) => {
  const { fee, ...rest } = extra;
  return {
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
          status: 'pending' as const,
          amountMinor: 5_000,
          capturedMinor: 0,
          refundedMinor: 0,
          isWaived: false,
          isSuperseded: false,
          linkExpiresMs: null,
          nextAttemptMs: null,
          ...fee,
        }
      : null,
    autoChargeAfterHours: null,
    ...rest,
  } satisfies SettlementFacts;
};
const plan = (...input: Parameters<typeof factsOf>) =>
  planSettlement(factsOf(...input));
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
  it('請求額が無くなった予約では、カードを外す前に、開いている請求をやめる', () => {
    const byStore = { ...byGuest(START - HOUR), cancelledBy: 'store' } as const;
    for (const status of ['pending', 'requires_action'] as const) {
      for (const main of ['card_saved', 'released'] as const) {
        expect(plan(byStore, { status: main }, { fee: { status } })).toEqual({
          paymentStatus: 'fee_pending',
          step: { do: 'cancel_fee', isFinal: false },
        });
      }
    }
    // 戻した予約の客に登録し直してもらう前に、前の請求をやめる
    expect(
      plan(
        {},
        { status: 'released' },
        { fee: { status: 'requires_action', linkExpiresMs: START } },
      ).step,
    ).toEqual({ do: 'cancel_fee', isFinal: false });
  });
  it('請求額が無くなる前に成立した請求は、受け取ったままと示す（返すのは店が決める）', () => {
    const byStore = { ...byGuest(START - HOUR), cancelledBy: 'store' } as const;
    const fee = { status: 'succeeded', capturedMinor: 5_000 } as const;
    expect(plan(byStore, {}, { fee })).toEqual({
      paymentStatus: 'fee_paid',
      step: { do: 'release_card' },
    });
  });
  it('請求できなかった後に請求額が無くなったら、«請求できなかった» を残さない', () => {
    const released = { status: 'released' } as const;
    const fee = { status: 'failed' } as const;
    const byStore = { ...byGuest(START - HOUR), cancelledBy: 'store' } as const;
    expect(plan(byStore, released, { fee }).paymentStatus).toBe('released');
    expect(plan({ status: 'no_show' }, released, { fee }).paymentStatus).toBe(
      'fee_failed',
    );
  });
  it('送る予定の無い «請求中» は、やめて店に決め直してもらう', () => {
    const late = { nowMs: START + DAY, fee: { status: 'pending' } } as const;
    expect(plan({ status: 'no_show' }, {}, late)).toEqual({
      paymentStatus: 'fee_pending',
      step: { do: 'cancel_fee', isFinal: false },
    });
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
  it('自動の請求: 前の請求が、こちらの記録なしに終わっていたら、店に決めてもらう', () => {
    const auto = { autoChargeAfterHours: 24, nowMs: START + 2 * DAY };
    const missed = { status: 'no_show' } as const;
    const cancelled = { status: 'cancelled' } as const;
    const charge = { do: 'charge_fee', amountMinor: 10_000 };
    expect(plan(missed, {}, auto).step).toEqual(charge);
    expect(plan(missed, {}, { ...auto, fee: cancelled })).toEqual({
      paymentStatus: 'fee_pending',
      step: null,
    });
    const superseded = { ...cancelled, isSuperseded: true };
    expect(plan(missed, {}, { ...auto, fee: superseded }).step).toEqual(charge);
  });
  it('同意した日数を過ぎたら、請求せずにカードを外す', () => {
    expect(
      plan({ status: 'no_show' }, {}, { nowMs: START + 31 * DAY }),
    ).toEqual({ paymentStatus: 'released', step: { do: 'release_card' } });
  });

  it('請求の結果が分からないまま、同意した日数を過ぎたら、もう送らずにやめる', () => {
    const fee = { status: 'pending', nextAttemptMs: START } as const;
    const at = (nowMs: number) =>
      plan({ status: 'no_show' }, {}, { nowMs, fee }).step;
    expect(at(START + 30 * DAY)).toEqual({ do: 'retry_fee' });
    expect(at(START + 30 * DAY + 1)).toEqual({
      do: 'cancel_fee',
      isFinal: true,
    });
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
  it('決まりどおりの返金の鍵は、返した額か決まりが変わると変わる', () => {
    const due = (by: 'guest' | 'store', refundedMinor: number) =>
      refundDue(
        factsOf(
          { ...byGuest(START - HOUR), cancelledBy: by },
          { ...captured, refundedMinor },
        ),
      );
    expect(due('guest', 0)).toEqual({
      key: '0-5000',
      amountMinor: 5_000,
      by: 'guest',
    });
    expect(due('guest', 2_000)).toEqual({
      key: '2000-5000',
      amountMinor: 3_000,
      by: 'guest',
    });
    expect(due('store', 0)).toMatchObject({ key: '0-10000', by: 'store' });
    expect(due('guest', 5_000)).toBeNull();
    expect(refundDue(factsOf({}, captured))).toBeNull();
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

describe('取消のあとに客へ示す金額', () => {
  const shown = (...input: Parameters<typeof factsOf>) => {
    const value = guestSettlement(factsOf(...input));
    return value && [value.fee, value.feeMinor, value.refundMinor];
  };
  const today = byGuest(START - HOUR);

  it('これからの予約と、カードの手続きが無かった予約では何も示さない', () => {
    expect(shown({}, {})).toBeNull();
    expect(shown(today, null)).toBeNull();
    for (const status of ['pending', 'failed', 'cancelled'] as const) {
      expect(shown(today, { status })).toBeNull();
    }
  });

  it('預かったカード: 請求の前は予定の額、請求したら実際の額', () => {
    expect(shown(today, {})).toEqual(['due', 5_000, 0]);
    expect(shown({ status: 'no_show' }, {})).toEqual(['due', 10_000, 0]);
    // 店が 2,000 円へ減額して請求した
    const reduced = { amountMinor: 2_000 };
    expect(shown(today, {}, { fee: reduced })).toEqual(['due', 2_000, 0]);
    const paid = { status: 'succeeded', capturedMinor: 2_000 } as const;
    expect(shown(today, {}, { fee: paid })).toEqual(['paid', 2_000, 0]);
    expect(shown(today, { status: 'released' }, { fee: paid })).toEqual([
      'paid',
      2_000,
      0,
    ]);
  });

  it('無料の期間・店の都合・免除・返金した請求は 0 円', () => {
    const none = ['none', 0, 0];
    expect(shown(byGuest(START - 5 * DAY), {})).toEqual(none);
    expect(shown({ ...today, cancelledBy: 'store' }, {})).toEqual(none);
    expect(shown({ ...today, confirmedMs: null }, {})).toEqual(none);
    expect(shown(today, { status: 'released' })).toEqual(none);
    const waived = { status: 'cancelled', isWaived: true } as const;
    expect(shown(today, {}, { fee: waived })).toEqual(none);
    const returned = {
      status: 'succeeded',
      capturedMinor: 5_000,
      refundedMinor: 5_000,
    } as const;
    expect(shown(today, {}, { fee: returned })).toEqual(none);
  });

  it('前払い: 残す額と返す額の合計が、受け取った額と一致する', () => {
    expect(shown(today, captured)).toEqual(['paid', 5_000, 5_000]);
    // 返金の手続きの前と後で、示す額は変わらない
    const refunded = { ...captured, refundedMinor: 5_000 };
    expect(shown(today, refunded)).toEqual(['paid', 5_000, 5_000]);
    // 店が残りも返した
    const all = { ...captured, refundedMinor: 10_000 };
    expect(shown(today, all)).toEqual(['none', 0, 10_000]);
    expect(shown({ ...today, cancelledBy: 'store' }, captured)).toEqual([
      'none',
      0,
      10_000,
    ]);
  });
});
