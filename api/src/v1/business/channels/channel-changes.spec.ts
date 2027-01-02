import type { ChannelBooking } from '@shared/contracts/channels';
import type { reservations } from '../../../../../shared/prisma/client';
import {
  changesOf,
  type Notice,
  type Sent,
  wishOf,
  type Written,
} from './channel-changes';

const START = Date.parse('2026-12-31T09:00:00Z');
const MINUTE = 60_000;

const notice = (at: number, extra: Partial<ChannelBooking> = {}): Notice => ({
  at,
  wish: wishOf(
    {
      externalId: 'S-1',
      revision: 1,
      status: 'booked',
      media: null,
      startMs: START,
      partySize: 2,
      childCount: 0,
      durationMinutes: null,
      seatTypeCode: null,
      courses: [],
      guest: { name: '見本', phoneE164: null, email: null, language: 'ja' },
      request: null,
      ...extra,
    },
    new Map(),
  ),
});
const created = (at: number, minutes = 120): Written => ({
  kind: 'created',
  isMedia: true,
  at,
  changes: {
    row: {
      from: null,
      to: {
        startMs: START,
        endMs: START + minutes * MINUTE,
        partySize: 2,
        childCount: 0,
      },
    },
  },
});
const wrote = (
  at: number,
  field: string,
  from: unknown,
  to: unknown,
  extra: Partial<Written> = {},
): Written => ({
  kind: 'changed',
  isMedia: false,
  at,
  changes: { [field]: { from, to } },
  ...extra,
});
/** サイトへ送った店の変更。`at` は届いた時刻 */
const sent = (sentAt: number, at: number, partySize: number): Sent => ({
  startMs: START,
  partySize,
  sentAt,
  at,
});
const row = (partySize: number, minutes = 120) =>
  ({
    start_at: new Date(START),
    end_at: new Date(START + minutes * MINUTE),
    party_size: partySize,
    child_count: 0,
    seat_type_id: null,
    guest_name: '見本',
    guest_phone_e164: null,
    guest_email: null,
    guest_language: 'ja',
    guest_request: null,
    reservation_courses: [],
  }) as unknown as reservations & { reservation_courses: [] };

describe('サイトの 1 通の内容', () => {
  it('要望が上限を超えるとき、上限の位置にある絵文字を途中で切らずに除く', () => {
    const request = `${'あ'.repeat(1999)}🍣`;
    expect(notice(1, { request }).wish.guestRequest).toBe('あ'.repeat(1999));
  });
});

describe('サイトの側で変わった項目', () => {
  it('サイトの変更が台帳に入った後の店の修正は、先に始まっていたトランザクションでも残す', () => {
    const media = { isMedia: true };
    const history = [
      created(2),
      // 店の操作は 10 に始まり、ロックを待つ間に、サイトの 3 名（11 に受信）が先に入った
      wrote(12, 'partySize', 2, 3, media),
      wrote(10, 'partySize', 3, 4),
    ];
    const before = [notice(11, { partySize: 3 }), notice(1)] as const;
    expect(
      changesOf(
        [notice(20, { partySize: 3, request: '窓側' }), ...before],
        history,
        row(4),
      ),
    ).toEqual({ guestRequest: '窓側' });
    expect(
      changesOf([notice(20, { partySize: 5 }), ...before], history, row(4)),
    ).toEqual({ partySize: 5 });
  });

  it('切れていた端末の修正は、ほかの項目の操作より後に届いても、押した時刻で比べる', () => {
    const history = [
      created(2),
      wrote(15, 'guestName', '別の名前', '見本'),
      // 10 に押した操作が、サイトの 3 名（11 に受信）の後に届いた
      wrote(10, 'partySize', 2, 4),
    ];
    expect(
      changesOf([notice(11, { partySize: 3 }), notice(1)], history, row(4)),
    ).toEqual({ partySize: 3 });
  });

  it('サイトの変更を店が元に戻したら、店の修正として残す', () => {
    const history = [
      created(2),
      wrote(12, 'partySize', 2, 3, { isMedia: true }),
      wrote(14, 'partySize', 3, 2, { kind: 'undone' }),
    ];
    expect(
      changesOf(
        [notice(20, { partySize: 3 }), notice(11, { partySize: 3 }), notice(1)],
        history,
        row(2),
      ),
    ).toBeNull();
  });

  it('店が自分の修正を元に戻したら、修正の前から比べる', () => {
    const history = [
      created(2),
      wrote(12, 'partySize', 2, 4),
      wrote(14, 'partySize', 4, 2, { kind: 'undone' }),
    ];
    expect(
      changesOf([notice(11, { partySize: 3 }), notice(1)], history, row(2)),
    ).toEqual({ partySize: 3 });
  });

  it('店が延ばした滞在の長さは、時刻だけが動いても残り、サイトで変わったら変わる', () => {
    const first = notice(1, { durationMinutes: 120 });
    const history = [
      created(2),
      wrote(12, 'endMs', START + 120 * MINUTE, START + 150 * MINUTE),
    ];
    const moved = { durationMinutes: 120, startMs: START + 30 * MINUTE };
    expect(changesOf([notice(20, moved), first], history, row(2, 150))).toEqual(
      { startMs: moved.startMs },
    );
    expect(
      changesOf(
        [notice(20, { durationMinutes: 90 }), first],
        history,
        row(2, 150),
      ),
    ).toEqual({ durationMinutes: 90 });
  });

  it('前に届いた姿が無ければ、台帳と違う項目を全部入れる', () => {
    expect(changesOf([notice(20)], [], row(4))).toEqual({ partySize: 2 });
  });

  describe('店の変更をサイトへ送った後', () => {
    // 2 名 → 店が 4 名に直して 11 に送った → 店が 3 名に直した（まだ送っていない）
    const history = [
      created(2),
      wrote(10, 'partySize', 2, 4),
      wrote(15, 'partySize', 4, 3),
    ];
    const memo = { partySize: 4, request: '窓側' };
    const delivered = { sent: [sent(11, 12, 4)] };

    it('送った人数が載って戻っても、客の変更に数えない', () => {
      expect(
        changesOf([notice(20, memo), notice(1)], history, row(3), delivered),
      ).toEqual({ guestRequest: '窓側' });
    });

    it('送る前の人数で届いたら、客が戻した', () => {
      expect(
        changesOf([notice(20), notice(1)], history, row(3), delivered),
      ).toEqual({ partySize: 2 });
    });

    it('通知の後に送ったものは、その通知に載っていない', () => {
      const late = { sent: [sent(21, 22, 4)] };
      expect(
        changesOf([notice(20, memo), notice(1)], history, row(3), late),
      ).toEqual({ partySize: 4, guestRequest: '窓側' });
    });

    it.each([2, 4])(
      '送っている途中・届いたか分からない間の %i 名は、どちらも客の変更に数えない',
      (partySize) => {
        for (const at of [21, Infinity]) {
          expect(
            changesOf([notice(20, { partySize }), notice(1)], history, row(3), {
              sent: [sent(11, at, 4)],
            }),
          ).toBeNull();
        }
      },
    );

    it('届いたか分からない送信の後に次の送信が届いたら、次の内容と比べる', () => {
      const retried = { sent: [sent(16, 17, 3), sent(11, Infinity, 4)] };
      expect(
        changesOf([notice(20, memo), notice(1)], history, row(3), retried),
      ).toEqual({ partySize: 4, guestRequest: '窓側' });
    });

    it('古い版の送信が後から届いても、サイトは新しい版のまま', () => {
      const crossed = { sent: [sent(16, 17, 3), sent(11, 18, 4)] };
      expect(
        changesOf([notice(20, memo), notice(1)], history, row(3), crossed),
      ).toEqual({ partySize: 4, guestRequest: '窓側' });
    });

    it('前の通知に載って戻った後は、次の通知を前の通知と比べる', () => {
      const earlier = [notice(20, memo), notice(1)] as const;
      const edited = [...history, wrote(25, 'partySize', 3, 5)];
      expect(
        changesOf(
          [notice(30, { ...memo, request: '静かな席' }), ...earlier],
          edited,
          row(5),
          delivered,
        ),
      ).toEqual({ guestRequest: '静かな席' });
      expect(
        changesOf(
          [notice(30, { partySize: 2 }), ...earlier],
          edited,
          row(5),
          delivered,
        ),
      ).toEqual({ partySize: 2 });
    });

    it('後の版が先に届いても、追い越された通知は送信の後の姿として比べる', () => {
      const edited = [...history.slice(0, 2), wrote(13, 'partySize', 4, 3)];
      const last = notice(18, { ...memo, request: '静かな席' });
      expect(
        changesOf(
          [last, notice(20, memo), notice(1)],
          edited,
          row(3),
          delivered,
        ),
      ).toEqual({ guestRequest: '静かな席' });
      expect(
        changesOf(
          [last, notice(20, { partySize: 2 }), notice(1)],
          edited,
          row(3),
          delivered,
        ),
      ).toEqual({ partySize: 4, guestRequest: '静かな席' });
    });

    it('人数を減らして送った後、サイトが合わせて減らした子どもの人数は、客の変更に数えない', () => {
      const family = notice(1, { partySize: 4, childCount: 3 });
      const fewer = notice(20, {
        partySize: 2,
        childCount: 2,
        request: '窓側',
      });
      expect(
        changesOf(
          [fewer, family],
          [created(2), wrote(10, 'partySize', 4, 2)],
          row(2),
          { sent: [sent(11, 12, 2)] },
        ),
      ).toEqual({ guestRequest: '窓側' });
    });

    it('店が元に戻した後は、載って戻った店の人数ではなく、客が最後に変えた人数を入れる', () => {
      const undone = [
        created(2),
        wrote(12, 'partySize', 2, 4),
        wrote(18, 'partySize', 4, 2, { kind: 'undone' }),
      ];
      const earlier = [notice(11, { partySize: 3 }), notice(1)] as const;
      const sentLater = { sent: [sent(13, 14, 4)] };
      expect(
        changesOf([notice(20, memo), ...earlier], undone, row(2), sentLater),
      ).toEqual({ partySize: 3, guestRequest: '窓側' });
      // 客が人数を変えていなければ、店の人数を客の人数として入れない
      expect(
        changesOf([notice(20, memo), notice(1)], undone, row(2), sentLater),
      ).toEqual({ guestRequest: '窓側' });
      // 店が元に戻さず、自分で直したのなら、店の人数が新しい
      const corrected = [
        created(2),
        wrote(12, 'partySize', 2, 4),
        wrote(18, 'partySize', 4, 2),
      ];
      expect(
        changesOf([notice(20, memo), ...earlier], corrected, row(2), sentLater),
      ).toEqual({ guestRequest: '窓側' });
    });

    it('通知より前に移した予約でも、送った人数と同じなら客の変更に数えない', () => {
      expect(
        changesOf([notice(20, { partySize: 4 })], history, row(3), delivered),
      ).toBeNull();
    });
  });

  describe('照合の一覧で見つけた通知', () => {
    /** `at` は一覧を頼んだ時刻 */
    const listed = (at: number, extra: Partial<ChannelBooking>) => ({
      ...notice(at, extra),
      isListed: true,
    });

    it('一覧を頼んだ後に届いた店の人数が載っていても、客の変更に数えない', () => {
      const undone = [
        created(2),
        wrote(5, 'partySize', 2, 4),
        wrote(20, 'partySize', 4, 2, { kind: 'undone' }),
      ];
      expect(
        changesOf(
          [listed(10, { partySize: 4, request: '窓側' }), notice(1)],
          undone,
          row(2),
          { sent: [sent(11, 12, 4)] },
        ),
      ).toEqual({ guestRequest: '窓側' });
    });

    it('一覧を頼んだ後に前の通知が台帳に入っていても、その後の客の変更を入れる', () => {
      const history = [
        created(2),
        wrote(12, 'partySize', 2, 3, { isMedia: true }),
      ];
      const notices = [
        listed(10, { partySize: 5 }),
        notice(11, { partySize: 3 }),
        notice(1),
      ] as const;
      expect(changesOf(notices, history, row(3))).toEqual({ partySize: 5 });
      // その後に店が直していれば、店の人数が残る
      const corrected = [...history, wrote(13, 'partySize', 3, 4)];
      expect(changesOf(notices, corrected, row(4))).toBeNull();
    });
  });
});
