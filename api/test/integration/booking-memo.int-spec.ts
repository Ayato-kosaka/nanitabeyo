import { isUUID } from 'class-validator';
import type {
  BookingMemoSupport,
  MemoTranscription,
} from '@shared/contracts/bookingMemo';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, type TestStore } from './support/store';

let api: TestApi;
let store: TestStore;

const send = (target: TestStore, body: Buffer, type = 'audio/webm') =>
  api.caller({
    authorization: `Bearer ${target.manager.token}`,
    'content-type': type,
  })<MemoTranscription>(
    'post',
    target.path('/booking-memo/transcriptions'),
    body,
  );
const recording = (bytes = 20_000) => Buffer.alloc(bytes, 7);
const completion = {
  text: '（氏名）、仕事の後、4名',
  today: '2027-01-06',
  wanted: ['date'],
  courses: [],
};

beforeAll(async () => {
  api = await startTestApi();
  store = await createTestStore(api);
});
afterAll(() => api.close());

describe('電話のメモの録音を文字に変換する', () => {
  it('使える機能を返す', async () => {
    const reply = await store.manager.call<BookingMemoSupport>(
      'get',
      store.path('/booking-memo'),
    );
    expect(reply.data).toEqual({ recording: 'sample', hasCompletion: false });
  });

  it('変換した文を返し、録音も文も保存しない。操作の記録に内容を残さない', async () => {
    const target = await createTestStore(api);
    const reply = await send(target, recording(), 'audio/webm;codecs=opus');
    expect(reply.status).toBe(200);
    expect(reply.data.isSample).toBe(true);
    expect(reply.data.text).toContain('大人4名');
    const rows = await api.db.audit_logs.findMany({
      where: { store_id: target.storeId, target_type: 'booking_memo' },
    });
    expect(rows).toHaveLength(1);
    // ID と日時は、操作の内容ではない。電話番号と同じ数字の並びを、偶然含むことがあるため除く
    const isIdOrDate = (value: unknown) =>
      typeof value === 'bigint' ||
      value instanceof Date ||
      (typeof value === 'string' && isUUID(value));
    const kept = JSON.stringify(
      Object.entries(rows[0]).filter(([, value]) => !isIdOrDate(value)),
    );
    expect(kept).toContain('booking_memo.transcribed');
    expect(kept).not.toMatch(/鈴木|090|大人/);
  });

  it('聞き取れない録音は空の文を返す', async () => {
    expect((await send(store, recording(500))).data.text).toBe('');
  });

  it('録音ではない本文・大きすぎる録音は、1 日の回数に数えずに断る', async () => {
    const target = await createTestStore(api);
    const wrong = await send(target, recording(), 'image/jpeg');
    expect([wrong.status, wrong.code]).toEqual([422, 'RECORDING_UNREADABLE']);
    const empty = await send(target, Buffer.alloc(0));
    expect([empty.status, empty.code]).toEqual([422, 'RECORDING_UNREADABLE']);
    const large = await send(target, recording(5 * 1024 * 1024 + 1));
    expect([large.status, large.code]).toEqual([422, 'RECORDING_TOO_LARGE']);
    expect(
      await api.db.audit_logs.count({
        where: { store_id: target.storeId, target_type: 'booking_memo' },
      }),
    ).toBe(0);
  });

  it('1 日の上限を超えたら断る', async () => {
    const target = await createTestStore(api);
    await api.db.audit_logs.createMany({
      data: Array.from({ length: 300 }, () => ({
        organization_id: target.organizationId,
        store_id: target.storeId,
        actor_kind: 'system',
        action: 'booking_memo.transcribed',
        target_type: 'booking_memo',
      })),
    });
    const reply = await send(target, recording());
    expect([reply.status, reply.code]).toEqual([429, 'TOO_MANY_REQUESTS']);
  });

  it('予約を登録する権限が無い人・ほかの店舗の人には使えない', async () => {
    const path = store.path('/booking-memo/transcriptions');
    const call = (headers: Record<string, string>) =>
      api.caller({ 'content-type': 'audio/webm', ...headers })(
        'post',
        path,
        recording(),
      );
    expect((await call({})).status).toBe(401);
    // 閲覧だけの担当者
    const viewer = await call({
      authorization: `Bearer ${store.viewer.token}`,
    });
    expect(viewer.status).toBe(403);
    const other = await createTestStore(api);
    const reply = await call({
      authorization: `Bearer ${other.manager.token}`,
    });
    expect([403, 404]).toContain(reply.status);
  });
});

describe('読み取りの補完', () => {
  it('接続先が無ければ «設定されていない» と返す', async () => {
    const reply = await store.manager.call(
      'post',
      store.path('/booking-memo/completions'),
      completion,
    );
    expect([reply.status, reply.code]).toEqual([503, 'NOT_CONFIGURED']);
  });
  it('電話番号らしい数字が残っている文は受け付けない', async () => {
    const reply = await store.manager.call(
      'post',
      store.path('/booking-memo/completions'),
      { ...completion, text: '仕事の後 4名 090-0000-1234' },
    );
    expect(reply.status).toBe(400);
    expect(reply.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(reply)).not.toContain('0000');
  });
});
