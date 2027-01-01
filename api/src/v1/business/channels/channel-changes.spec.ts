import type { ChannelBooking } from '@shared/contracts/channels';
import type { reservations } from '../../../../../shared/prisma/client';
import {
  changesOf,
  type Notice,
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
});
