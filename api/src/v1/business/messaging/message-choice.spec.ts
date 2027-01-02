import { mergedReason } from '@shared/domain/ledger/merged';
import { type Contents } from './message-composer';
import { digestOf, type LastMessage, nextKind } from './message-choice';

const NOW = Date.parse('2027-01-10T03:00:00Z');
const HOUR = 3_600_000;
const row = (extra: Partial<Contents> = {}): Contents => ({
  id: 'a',
  store_id: 's',
  status: 'confirmed',
  source: 'phone',
  start_at: new Date(NOW + 48 * HOUR),
  party_size: 2,
  guest_email: 'a@example.com',
  guest_phone_e164: null,
  guest_language: 'ja',
  confirmed_at: new Date(NOW - HOUR),
  cancelled_by: null,
  cancel_reason: null,
  created_at: new Date(NOW - HOUR),
  courses: [],
  ...extra,
});
const sent = (kind: string, of = row()): LastMessage => ({
  kind,
  digest: digestOf(of),
});
const cancelled = { status: 'cancelled', cancelled_by: 'store' };

describe('次に送る知らせ', () => {
  it.each<[string, Contents, LastMessage, string | null]>([
    ['まだ何も送っていない確定', row(), null, 'confirmed'],
    ['受けたリクエストが確定した', row(), sent('requested'), 'confirmed'],
    ['知らせた内容と同じ', row(), sent('confirmed'), null],
    ['人数が変わった', row({ party_size: 3 }), sent('confirmed'), 'changed'],
    [
      'コースが変わった',
      row({ courses: [{ name: '鍋', quantity: 2 }] }),
      sent('changed'),
      'changed',
    ],
    ['直して元に戻した', row(), sent('changed'), null],
    ['取り消した', row(cancelled), sent('confirmed'), 'cancelled'],
    ['取り消しは 1 回だけ', row(cancelled), sent('cancelled'), null],
    ['取り消しを戻した', row(), sent('cancelled'), 'confirmed'],
    [
      '確定の前に断った',
      row({ ...cancelled, confirmed_at: null }),
      sent('requested'),
      'request_declined',
    ],
    [
      '期限までに返事をしなかった',
      row({
        status: 'cancelled',
        cancelled_by: 'system',
        cancel_reason: 'request_expired',
        confirmed_at: null,
      }),
      sent('requested'),
      'request_declined',
    ],
    [
      '作ってすぐ取り消した（押し間違い）',
      row({ ...cancelled, created_at: new Date(NOW - 60_000) }),
      null,
      null,
    ],
    ['前から入っていた予約を取り消した', row(cancelled), null, 'cancelled'],
    ['着席した', row({ status: 'seated' }), sent('confirmed'), null],
    ['サイトの予約', row({ source: 'site_controller' }), null, null],
    [
      '二重の片方を片付けた',
      row({
        ...cancelled,
        cancel_reason: mergedReason({ id: 'b', code: 'B2' }),
      }),
      sent('confirmed'),
      null,
    ],
    ['もう始まっている', row({ start_at: new Date(NOW - 1) }), null, null],
  ])('%s', (_name, contents, last, kind) => {
    expect(nextKind(contents, last, NOW)).toBe(kind);
  });
});
