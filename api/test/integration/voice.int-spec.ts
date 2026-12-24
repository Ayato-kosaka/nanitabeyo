import { randomUUID } from 'node:crypto';
import type {
  VoiceCall,
  VoiceCallList,
  VoiceSettings,
  VoiceTranscript,
  VoiceTrialSetup,
} from '@shared/contracts/voice';
import { VoiceCallsService } from '../../src/v1/business/voice/voice-calls.service';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  DATE,
  passSecondFactor,
  type TestMember,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

const CALLER = '+819000001234';
const OTHER = '+819000005678';
const [, MONTH, DAY] = DATE.split('-').map(Number);
const THE_DAY = `${MONTH}月${DAY}日`;

const allow = (target: TestStore) =>
  api.db.feature_flags.create({
    data: { flag: 'voice_trial', store_id: target.storeId, enabled: true },
  });
async function openStore(options: Parameters<typeof createTestStore>[1] = {}) {
  store = await createTestStore(api, { isDemo: true, ...options });
  await allow(store);
}
beforeEach(() => openStore());

/** 電話を 1 本かける */
async function dial(
  callerPhoneE164: string | null = CALLER,
  by: TestMember = store.manager,
) {
  const id = randomUUID();
  const path = store.path(`/voice/calls/${id}`);
  const started = await by.call<VoiceCall>('post', store.path('/voice/calls'), {
    id,
    callerPhoneE164,
  });
  expect(started.status).toBe(200);
  let latest = started.data;
  const send = (body: object) =>
    by.call<VoiceCall>('post', `${path}/turns`, {
      requestId: randomUUID(),
      afterSeq: latest.turns.length,
      event: 'heard',
      cutIn: false,
      ...body,
    });
  return {
    id,
    path,
    send,
    get latest() {
      return latest;
    },
    /** 話して、その返事に入っているはずの語を確かめる */
    async say(text: string, ...words: string[]): Promise<VoiceCall> {
      const heard = latest.turns.length;
      const { status, data } = await send({ text });
      expect({ text, status }).toEqual({ text, status: 200 });
      latest = data;
      const reply = data.turns
        .slice(heard)
        .filter(({ speaker }) => speaker === 'ai')
        .map((turn) => turn.text)
        .join('');
      for (const word of words) expect(reply).toContain(word);
      return data;
    },
    async hangUp(): Promise<VoiceCall> {
      const { data } = await by.call<VoiceCall>('post', `${path}/end`);
      latest = data;
      return data;
    },
  };
}
type Call = Awaited<ReturnType<typeof dial>>;

async function untilReadback(call: Call, first = `${THE_DAY}の19時に3人で`) {
  await call.say(first, 'お子さま');
  await call.say('大人だけです', 'お名前');
  await call.say('佐藤です', '1234');
  await call.say('はい', 'アレルギー');
  return call.say('ありません', '復唱いたします');
}
async function book(first?: string) {
  const call = await dial();
  await untilReadback(call, first);
  await call.say('はい、お願いします', 'お取りしました');
  return call;
}
const bookings = () =>
  api.db.reservations.findMany({
    where: { store_id: store.storeId },
    orderBy: { created_at: 'asc' },
  });
const inbox = () =>
  api.db.inbox_items.findMany({ where: { store_id: store.storeId } });

describe('予約を受ける', () => {
  it('復唱に「はい」と答えたときだけ、台帳に電話の AI の予約として入る', async () => {
    const call = await dial();
    expect(call.latest.turns[0].text).toContain('テスト食堂');
    expect(call.latest.turns[0].speech).toBeTruthy();
    const readback = await untilReadback(call);
    expect(readback.draft).toMatchObject({
      serviceDate: DATE,
      minute: 19 * 60,
      partySize: 3,
      guestName: 'サトウ',
      phoneLast4: '1234',
    });
    expect((await bookings()).map(({ status }) => status)).toEqual(['hold']);

    const booked = await call.say('はい、お願いします', 'お取りしました');
    const [row, ...others] = await bookings();
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      status: 'confirmed',
      source: 'ai_voice',
      party_size: 3,
      guest_name: 'サトウ',
      guest_phone_e164: CALLER,
      created_by_kind: 'voice_ai',
    });
    expect(row.start_at.getTime()).toBe(store.at(19));
    expect(booked.written).toEqual([
      {
        kind: 'create',
        reservationId: row.id,
        code: row.code,
        isRequest: false,
        serviceDate: DATE,
      },
    ]);

    const ended = await call.say('大丈夫です', 'ありがとうございました');
    expect(ended).toMatchObject({
      outcome: 'booked',
      purpose: 'create',
      isDryRun: false,
      draft: null,
      reservation: { id: row.id, code: row.code, serviceDate: DATE },
    });
    expect(ended.endedMs).not.toBeNull();

    const readbacks = await api.db.readbacks.findMany({
      where: { call_id: call.id },
      include: { turns: true },
    });
    expect(readbacks).toHaveLength(1);
    expect(readbacks[0]).toMatchObject({
      status: 'accepted',
      turns: { text: 'はい、お願いします' },
    });
  });

  it('会話の途中の状態は、返事に出さない', async () => {
    const call = await dial();
    await untilReadback(call);
    const text = JSON.stringify(call.latest);
    for (const secret of ['session', 'readbacks', 'dialogue', 'evidence']) {
      expect(text).not.toContain(`"${secret}"`);
    }
  });

  it('同じ発話を送り直しても、同時に 2 つ届いても、予約は 1 件', async () => {
    const call = await dial();
    await untilReadback(call);
    const yes = { requestId: randomUUID(), text: 'はい、お願いします' };
    const replies = await Promise.all([call.send(yes), call.send(yes)]);
    expect(replies.map(({ status }) => status)).toEqual([200, 200]);
    const again = await call.send(yes);
    expect(again.data.written).toHaveLength(1);
    expect(again.data.turns).toEqual(
      replies[0].data.turns.map((turn) => ({ ...turn, speech: null })),
    );
    expect(await bookings()).toHaveLength(1);
  });

  it('別の画面が先に進めていたら、古い発話は受け付けない', async () => {
    const call = await dial();
    await call.say(`${THE_DAY}の19時に3人で`);
    const late = await call.send({ text: '大人だけです', afterSeq: 1 });
    expect(late).toMatchObject({
      status: 409,
      code: 'VOICE_CALL_MOVED_ON',
    });
    // 番を返しているので、続きはそのまま話せる
    await call.say('大人だけです', 'お名前');
  });

  it('枠を選び直しても、押さえる席は 1 つだけ', async () => {
    const call = await dial();
    await call.say(`${THE_DAY}の19時に3人で`, 'お子さま');
    await call.say('大人だけです', 'お名前');
    await call.say('やっぱり20時でお願いします');
    const held = (await bookings()).filter(({ status }) => status === 'hold');
    expect(held.map(({ start_at }) => start_at.getTime())).toEqual([
      store.at(20),
    ]);
    // 画面は、この ID の予約を台帳で選んだ状態にして見せる
    expect(call.latest.draft?.holdReservationId).toBe(held[0].id);
    await call.hangUp();
    expect((await bookings()).some(({ status }) => status === 'hold')).toBe(
      false,
    );
  });

  it('満席なら、空いている近い時刻を挙げる。断った記録も残る', async () => {
    await openStore({ tables: 1 });
    await store.manager.call(
      'post',
      store.path('/mutations'),
      store.mutation(
        store.newReservation({ startMs: store.at(19), partySize: 4 }),
      ),
    );
    const call = await dial();
    const reply = await call.say(`${THE_DAY}の19時に3人で`);
    expect(reply.turns.at(-1)?.text).toMatch(/満席|あいにく/);
    expect(reply.turns.at(-1)?.text).toMatch(/時/);
    const declined = await api.db.declined_requests.findMany({
      where: { store_id: store.storeId },
    });
    expect(declined).toEqual([
      expect.objectContaining({ source: 'ai_voice', party_size: 3 }),
    ]);
  });

  it('店が「予約のリクエスト」を選んでいれば、店の返事待ちで入る', async () => {
    await api.db.voice_settings.create({
      data: { store_id: store.storeId, confirm_mode: 'request' },
    });
    const call = await dial();
    await untilReadback(call);
    const { written } = await call.say('はい、お願いします', '承りました');
    expect(written[0].isRequest).toBe(true);
    expect((await bookings())[0].status).toBe('requested');
  });

  it('来店をお断りしている番号は、断らずに店の確認へ回す', async () => {
    await api.db.guests.create({
      data: {
        organization_id: store.organizationId,
        name: '佐藤',
        phone_e164: CALLER,
        is_blocked: true,
      },
    });
    const call = await dial();
    await untilReadback(call);
    await call.say('はい、お願いします', '承りました');
    expect((await bookings())[0].status).toBe('requested');
    const notes = (await inbox()).filter(({ kind }) => kind === 'voice');
    expect(notes.map(({ payload }) => payload)).toEqual([
      { code: 'voice_blocked_guest', callId: call.id, isUrgent: true },
    ]);
  });
});

describe('変更と取消', () => {
  it('番号と日付で確かめた予約だけを、復唱してから変える', async () => {
    await book();
    const call = await dial();
    await call.say('予約の変更をお願いします');
    await call.say(`${THE_DAY}の19時に予約した佐藤です`);
    await call.say('20時に変えてください', '復唱いたします');
    const { written } = await call.say('はい', '変更');
    expect(written).toEqual([expect.objectContaining({ kind: 'change' })]);
    const [row, ...others] = await bookings();
    expect(others).toEqual([]);
    expect(row.start_at.getTime()).toBe(store.at(20));
    expect(row.status).toBe('confirmed');
  });

  it('復唱の間に店の人が直していたら、上書きしない', async () => {
    await book();
    const [row] = await bookings();
    const call = await dial();
    await call.say('予約の変更をお願いします');
    await call.say(`${THE_DAY}の19時に予約した佐藤です`);
    await call.say('20時に変えてください', '復唱いたします');
    await store.manager.call(
      'post',
      store.path('/mutations'),
      store.mutation({
        type: 'reservation.update',
        id: row.id,
        changes: { guestRequest: '窓側' },
      }),
    );
    await call.say('はい');
    const [after] = await bookings();
    expect(after.start_at.getTime()).toBe(store.at(19));
    expect(after.guest_request).toBe('窓側');
  });

  it('取消は台帳に反映され、受付箱にも出る', async () => {
    await book();
    const call = await dial();
    await call.say('予約をキャンセルしたいんですが');
    await call.say(`${THE_DAY}の19時に予約した佐藤です`, '取り消し');
    await call.say('はい', '取り消しました');
    expect((await bookings())[0].status).toBe('cancelled');
    expect((await inbox()).map(({ kind }) => kind)).toContain('cancelled');
  });

  it('別の番号からでは、予約があるかどうかも答えない', async () => {
    await book();
    const call = await dial(OTHER);
    await call.say('予約をキャンセルしたいんですが');
    const reply = await call.say('鈴木です、予約の日は忘れました');
    expect(JSON.stringify(reply.turns)).not.toContain('19時');
    expect((await bookings())[0].status).toBe('confirmed');
  });
});

describe('店へ残す', () => {
  it('途中で切れた用件は受付箱に出る。受付箱には番号も内容も入れない', async () => {
    const call = await dial();
    await call.say(`${THE_DAY}の19時に3人で`);
    await call.say('大人だけです');
    await call.say('佐藤です');
    const ended = await call.hangUp();
    expect(ended).toMatchObject({ outcome: 'abandoned' });
    expect(ended.messages).toEqual([
      expect.objectContaining({ kind: 'dropped', isUrgent: false }),
    ]);
    expect(ended.messages[0].body).toContain('サトウ');
    const items = await inbox();
    expect(items.map(({ payload }) => payload)).toEqual([
      { code: 'voice_dropped', callId: call.id, isUrgent: false },
    ]);
    // 切ったあとに届いた発話は、何も起こさない
    const late = await call.send({ text: 'もしもし' });
    expect(late.status).toBe(200);
    expect(late.data.turns).toHaveLength(ended.turns.length);
  });
});

describe('お試し（練習用ではない店）', () => {
  it('空きは本物を答えるが、予約も受付箱も書かない', async () => {
    await openStore({ isDemo: false });
    const call = await dial();
    await untilReadback(call);
    const reply = await call.say('はい、お願いします');
    expect(reply).toMatchObject({
      isDryRun: true,
      confirmMode: 'test',
      written: [],
    });
    await call.hangUp();
    expect(await bookings()).toEqual([]);
    expect(await inbox()).toEqual([]);
  });

  it('試す画面には、設定が «そのまま確定» でも、お試しと伝える', async () => {
    await openStore({ isDemo: false });
    const settings = store.path('/voice/settings');
    const { data: now } = await store.owner.call<VoiceSettings>(
      'get',
      settings,
    );
    await store.owner.call('put', settings, { ...now, confirmMode: 'auto' });
    const { status, data } = await store.manager.call<VoiceTrialSetup>(
      'get',
      store.path('/voice/trial'),
    );
    expect({ status, ...data }).toMatchObject({
      status: 200,
      isPractice: false,
      confirmMode: 'test',
    });
  });

  it('番号を言われても、本物の客の予約は引けない', async () => {
    await openStore({ isDemo: false });
    await store.manager.call(
      'post',
      store.path('/mutations'),
      store.mutation(
        store.newReservation({
          startMs: store.at(19),
          details: { guestName: 'サトウ', guestPhoneE164: CALLER },
        }),
      ),
    );
    const call = await dial();
    await call.say('予約をキャンセルしたいんですが');
    await call.say(`${THE_DAY}の19時に予約した佐藤です`);
    await call.say('はい');
    expect((await bookings())[0].status).toBe('confirmed');
  });
});

describe('設定', () => {
  const read = () =>
    store.owner.call<VoiceSettings>('get', store.path('/voice/settings'));
  const write = (body: object) =>
    store.owner.call<VoiceSettings>('put', store.path('/voice/settings'), body);

  it('保存した名乗り・聞くことが、次の電話から使われる', async () => {
    const { data } = await read();
    expect(data).toMatchObject({
      lockNo: 0,
      confirmMode: 'auto',
      isPractice: true,
      reception: 'open',
      storeName: 'テスト食堂',
    });
    const saved = await write({
      ...data,
      greetingName: 'さくら食堂 本店',
      ask: { ...data.ask, children: 'skip', allergies: 'skip' },
      facts: [{ keywords: ['駐車場'], answer: '駐車場は2台ございます。' }],
    });
    expect(saved).toMatchObject({ status: 200, data: { lockNo: 1 } });
    const call = await dial();
    expect(call.latest.turns[0].text).toContain('さくら食堂 本店');
    await call.say('駐車場はありますか', '駐車場は2台ございます');
    await call.say(`${THE_DAY}の19時に3人で予約したいです`, 'お名前');
  });

  it('電話番号が開通していれば、応答を始める・止めるを切り替えられる', async () => {
    const { data } = await read();
    expect(data).toMatchObject({ isAnswering: false, phone: null });
    const e164 = `+8150${String(Date.now()).slice(-8)}`;
    await api.db.phone_numbers.create({
      data: {
        store_id: store.storeId,
        phone_e164: e164,
        provider: 'vonage',
        status: 'active',
      },
    });
    const saved = await write({ ...data, isAnswering: true });
    expect(saved.data).toMatchObject({
      isAnswering: true,
      phone: { e164, isActive: true, hasReceived: false },
    });
    const row = await api.db.voice_settings.findUniqueOrThrow({
      where: { store_id: store.storeId },
    });
    expect(row.is_enabled).toBe(true);
  });

  it('同時に直したら、後の人に知らせる。履歴には番号を残さない', async () => {
    const { data } = await read();
    const change = { ...data, transferPhoneE164: OTHER };
    expect((await write(change)).status).toBe(200);
    expect(await write(change)).toMatchObject({
      status: 409,
      code: 'EDITED_BY_OTHERS',
    });
    const logs = await api.db.audit_logs.findMany({
      where: { store_id: store.storeId, action: 'settings.voice_changed' },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0].detail).toMatchObject({ changed: ['transfer_phone_e164'] });
    expect(JSON.stringify(logs[0].detail)).not.toContain(OTHER);
  });

  it('店の番号は、つなぎ先にできない', async () => {
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { draft_links: { phone: '090-0000-5678' } },
    });
    const { data } = await read();
    expect(await write({ ...data, transferPhoneE164: OTHER })).toMatchObject({
      status: 422,
      code: 'VOICE_TRANSFER_LOOP',
    });
  });
});

describe('権限と記録', () => {
  it('許可していない人には 404。通話は店長から、設定は管理者から', async () => {
    const closed = await createTestStore(api, { isDemo: true });
    for (const path of ['/voice/calls', '/voice/settings']) {
      expect((await closed.owner.call('get', closed.path(path))).status).toBe(
        404,
      );
      expect((await store.owner.call('get', store.path(path))).status).toBe(
        200,
      );
      expect((await store.staff.call('get', store.path(path))).status).toBe(
        403,
      );
    }
    const settings = store.path('/voice/settings');
    expect((await store.manager.call('get', settings)).status).toBe(403);
    const call = await dial();
    await allow(closed);
    const other = await closed.owner.call(
      'get',
      closed.path(`/voice/calls/${call.id}`),
    );
    expect(other.status).toBe(404);
  });

  it('一覧は新しい順。結果で絞れて、感想を残せる', async () => {
    const first = await book();
    await first.hangUp();
    const second = await dial();
    await second.hangUp();
    const list = (query = '') =>
      store.manager.call<VoiceCallList>(
        'get',
        store.path(`/voice/calls${query}`),
      );
    expect((await list()).data.items.map(({ id }) => id)).toEqual([
      second.id,
      first.id,
    ]);
    const page = (await list('?limit=1')).data;
    expect(page.nextCursor).not.toBeNull();
    expect(
      (await list(`?limit=1&cursor=${page.nextCursor}`)).data.items[0].id,
    ).toBe(first.id);
    expect(
      (await list('?outcome=booked')).data.items.map(({ id }) => id),
    ).toEqual([first.id]);
    const rated = await store.manager.call<VoiceCall>(
      'put',
      `${first.path}/rating`,
      { rating: 'bad', note: '聞き直しが多い' },
    );
    expect(rated.data).toMatchObject({
      rating: 'bad',
      ratingNote: '聞き直しが多い',
    });
  });

  it('店の人があとから変えた項目が、通話の詳細に出る。AI が入れた内容は変えた数に入れない', async () => {
    const call = await book();
    expect((await call.hangUp()).corrections).toEqual([]);
    const [row] = await bookings();
    const update = async (changes: object) => {
      const { status, code } = await store.manager.call(
        'post',
        store.path('/mutations'),
        store.mutation({ type: 'reservation.update', id: row.id, changes }),
      );
      expect({ status, code }).toMatchObject({ status: 200 });
    };
    await update({ guestName: 'サイトウ' });
    await update({ guestName: 'カトウ', guestRequest: '窓側' });
    // 変えてから元に戻したものは出さない
    await update({ partySize: 4 });
    await update({ partySize: 3 });
    const { data } = await store.manager.call<VoiceCall>('get', call.path);
    expect(
      data.corrections.map(({ field, from, to }) => ({ field, from, to })),
    ).toEqual([
      { field: 'guestName', from: 'サトウ', to: 'カトウ' },
      { field: 'guestRequest', from: null, to: '窓側' },
    ]);
    expect(data).toMatchObject({ confidence: 'high', doubts: [] });
  });

  it('聞き取りに確認が要る通話だけに絞れる', async () => {
    const first = await book();
    await first.hangUp();
    const second = await dial();
    await second.hangUp();
    const list = async (query: string) =>
      (
        await store.manager.call<VoiceCallList>(
          'get',
          store.path(`/voice/calls${query}`),
        )
      ).data.items.map(({ id }) => id);
    expect(await list('?needsCheck=true')).toEqual([]);
    await api.db.calls.update({
      where: { id: first.id },
      data: { usage: { confidence: 'low', doubts: ['name'] } },
    });
    expect(await list('?needsCheck=true')).toEqual([first.id]);
    expect(await list('?needsCheck=true&outcome=message')).toEqual([]);
    const { data } = await store.manager.call<VoiceCall>('get', first.path);
    expect(data).toMatchObject({ confidence: 'low', doubts: ['name'] });
  });

  it('お客様からの電話の会話は、本人確認をした店長だけに見せる', async () => {
    const call = await book();
    await call.hangUp();
    await api.db.calls.update({
      where: { id: call.id },
      data: { channel: 'phone' },
    });
    const { data } = await store.manager.call<VoiceCall>('get', call.path);
    expect(data.turns).toEqual([]);
    expect(data.lockedTurnCount).toBeGreaterThan(3);
    const read = (by: TestMember) =>
      by.call<VoiceTranscript>('get', `${call.path}/transcript`);
    expect((await read(store.staff)).status).toBe(403);
    const unproven = await read(store.manager);
    expect(unproven.code).toBe('SECOND_FACTOR_SETUP_REQUIRED');
    expect(JSON.stringify(unproven)).not.toContain('サトウ');
    await passSecondFactor(api, store.manager);
    expect((await read(store.manager)).data.turns).toHaveLength(
      data.lockedTurnCount,
    );
  });

  it('切られないまま残った通話は、通話の一覧を開いたときにも閉じる', async () => {
    const left = await dial();
    await left.say(`${THE_DAY}の20時に2人で`);
    const talking = await dial(OTHER);
    await api.db.calls.update({
      where: { id: left.id },
      data: { started_at: new Date(Date.now() - 60 * 60_000) },
    });
    const { data } = await store.manager.call<VoiceCallList>(
      'get',
      store.path('/voice/calls'),
    );
    const outcomes = new Map(data.items.map((call) => [call.id, call.outcome]));
    expect(outcomes.get(left.id)).toBe('abandoned');
    expect(outcomes.get(talking.id)).toBeNull();
  });

  it('切られないまま残った通話は閉じ、保存期間を過ぎた会話は消す', async () => {
    const booked = await book();
    await booked.hangUp();
    const left = await dial();
    await left.say(`${THE_DAY}の20時に2人で`);
    const long = new Date(Date.now() - 60 * 60_000);
    await api.db.calls.update({
      where: { id: left.id },
      data: { started_at: long },
    });
    await api.db.calls.update({
      where: { id: booked.id },
      data: { purge_after: long },
    });
    const calls = api.get(VoiceCallsService);
    const done = await calls.sweep();
    expect(done.closed).toBeGreaterThanOrEqual(1);
    expect(done.purged).toBeGreaterThanOrEqual(1);

    const read = async (path: string) =>
      (await store.manager.call<VoiceCall>('get', path)).data;
    expect(await read(left.path)).toMatchObject({ outcome: 'abandoned' });
    expect((await bookings()).some(({ status }) => status === 'hold')).toBe(
      false,
    );
    expect(await read(booked.path)).toMatchObject({
      isPurged: true,
      outcome: 'booked',
      turns: [],
      summary: null,
      callerPhoneE164: null,
      messages: [],
    });
  });
});
