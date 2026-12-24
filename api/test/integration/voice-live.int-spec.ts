import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpAdapterHost } from '@nestjs/core';
import type {
  VoiceCall,
  VoiceLiveTicket,
  VoiceTrialSetup,
} from '@shared/contracts/voice';
import {
  LiveConfig,
  providersFrom,
} from '../../src/v1/business/voice/live/live-config';
import { PhoneConfig } from '../../src/v1/business/voice/phone/phone-config';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, DATE, type TestStore } from './support/store';
import {
  type Line,
  type MockModel,
  type ModelIo,
  Phone,
  SIGNATURE_SECRET,
  signedByVonage,
  startMockModel,
  startMockVonage,
} from './support/voice-live';

/**
 * #2194 音声モデルと電話回線。両方の代役を立て、着信から予約が台帳に入るまでを通す。
 */
let api: TestApi;
let model: MockModel;
let vonage: Awaited<ReturnType<typeof startMockVonage>>;
let live: LiveConfig;
let phones: PhoneConfig;
let store: TestStore;
let storePhone: string;
let numbers = 0;

const CALLER = '+819000001234';
const STAFF = '+819000009999';
const LIMITS = {
  callsPerDay: 50,
  callMinutes: 10,
  minutesPerMonth: 100_000,
  costPerMonth: null,
};

beforeAll(async () => {
  [api, model, vonage] = await Promise.all([
    startTestApi(),
    startMockModel(),
    startMockVonage(),
  ]);
  live = api.get(LiveConfig);
  live.providers = providersFrom(model.origin);
  phones = api.get(PhoneConfig);
  phones.signatureSecret = SIGNATURE_SECRET;
  phones.account = {
    applicationId: randomUUID(),
    privateKeyPem: generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString(),
    origin: vonage.origin,
  };
});
afterAll(async () => {
  await api?.close();
  await model?.close();
  await vonage?.close();
});
beforeEach(async () => {
  live.limits = LIMITS;
  live.timing = {};
  live.providers = providersFrom(model.origin);
  model.lines = [];
  model.connections = [];
  model.setups = [];
  model.down.clear();
  vonage.redirected.length = 0;
  store = await createTestStore(api, { isDemo: true });
  await api.db.feature_flags.create({
    data: { flag: 'voice_trial', store_id: store.storeId, enabled: true },
  });
  numbers += 1;
  storePhone = `+8150${String(10_000_000 + numbers)}`;
  await api.db.phone_numbers.create({
    data: {
      store_id: store.storeId,
      phone_e164: storePhone,
      provider: 'vonage',
      status: 'active',
    },
  });
  await setVoice({});
});

const setVoice = (data: object) =>
  api.db.voice_settings.upsert({
    where: { store_id: store.storeId },
    create: {
      store_id: store.storeId,
      is_enabled: true,
      confirm_mode: 'auto',
      ask: { children: 'skip', allergies: 'skip' },
      ...data,
    },
    update: data,
  });

// ---- 電話をかける ----

const lineOrigin = () => {
  const server = api.get(HttpAdapterHost).httpAdapter.getHttpServer() as Server;
  return `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const webhook = (path: string, body: object, headers = signedByVonage(body)) =>
  api.caller(headers)('post', `/v1/webhooks/vonage/${path}`, body);

const ring = (
  uuid = randomUUID() as string,
  from: string | undefined = CALLER.slice(1),
) => webhook('answer', { from, to: storePhone.slice(1), uuid });

/** 着信から、AI のあいさつが終わるまで */
async function dial(uuid?: string) {
  const { status, body } = await ring(uuid);
  expect({ status, body }).toMatchObject({
    status: 200,
    body: [{ action: 'connect' }],
  });
  const [{ uri, headers }] = body[0].endpoint;
  const callId: string = uri.split('/').at(-1);
  const phone = await Phone.connect(
    `${lineOrigin()}/v1/voice/line/${callId}`,
    headers.ticket,
    model,
  );
  await phone.until(() => phone.playedCount > 0, 'あいさつ');
  return { callId, phone };
}

const readCall = (callId: string) =>
  api.db.calls.findUniqueOrThrow({
    where: { id: callId },
    include: { turns: { orderBy: { seq: 'asc' } }, readbacks: true },
  });
const bookings = () =>
  api.db.reservations.findMany({
    where: {
      store_id: store.storeId,
      status: { in: ['confirmed', 'requested'] },
    },
  });
const messages = async () =>
  (
    await api.db.inbox_items.findMany({
      where: { store_id: store.storeId, kind: 'voice' },
    })
  ).map(({ payload }) => (payload as { code: string }).code);

// ---- モデルの動き（指示どおりに道具を呼ぶ） ----

let readbackId = '';
const readBack = async (m: ModelIo, kind = 'create') => {
  const result = await m.call('prepare_readback', { kind });
  if (result.readback_id) readbackId = result.readback_id;
  m.say(result.say);
};
const ASK: Line = {
  text: '予約をお願いします、夜の7時に2人で',
  then: async (m) => {
    const held = await m.call('hold_slot', {
      date: DATE,
      time: '19:00',
      party_size: 2,
    });
    m.say(held.say);
  },
};
const NAME: Line = {
  text: '佐藤です、番号はこの番号で',
  then: async (m) => {
    await m.call('update_draft', { name: 'サトウ', phone: 'caller' });
    await readBack(m);
  },
};
const YES: Line = {
  text: 'はい、お願いします',
  then: async (m) => {
    const result = await m.call('confirm_booking', { readback_id: readbackId });
    m.say(result.say);
  },
};
const BYE: Line = {
  text: 'ありがとうございます、大丈夫です',
  then: async (m) => {
    const result = await m.call('transfer_or_end', { action: 'end' });
    m.say(result.say);
  },
};

describe.each(['gemini', 'openai'])('%s', (provider) => {
  beforeEach(() => {
    const providers = providersFrom(model.origin);
    live.providers = providers.filter(
      ({ protocol }) => protocol.id === provider,
    );
  });

  it('着信から、復唱と «はい» を経て、予約が 1 件だけ台帳に入る', async () => {
    const { callId, phone } = await dial();
    for (const line of [ASK, NAME, YES]) await phone.say(line);
    phone.start(BYE);
    await phone.closed;
    const [booking, ...others] = await bookings();
    expect(others).toHaveLength(0);
    expect(booking).toMatchObject({
      source: 'ai_voice',
      status: 'confirmed',
      party_size: 2,
      guest_name: 'サトウ',
      guest_phone_e164: CALLER,
    });
    const call = await settled(callId);
    expect(call).toMatchObject({
      channel: 'phone',
      mode: 'live',
      outcome: 'booked',
      ended_reason: 'finished',
      provider,
      reservation_id: booking.id,
      usage: { confirmMode: 'auto', reconnects: 0, live: expect.any(Object) },
    });
    expect(call.usage).not.toHaveProperty('ticket');
    expect(call.readbacks).toMatchObject([{ status: 'accepted' }]);
    expect(
      call.turns.filter((t) => t.speaker === 'caller').map((t) => t.text),
    ).toEqual([ASK, NAME, YES, BYE].map(({ text }) => text));
    expect(call.turns.at(-1)?.text).toContain('失礼いたします');
  });

  it('復唱の途中でさえぎられたら、«はい» があっても確定しない', async () => {
    const { callId, phone } = await dial();
    await phone.say(ASK);
    const clears = phone.clearCount;
    // 復唱を、さえぎれる長さにする
    phone.start({
      text: NAME.text,
      then: async (m) => {
        await m.call('update_draft', { name: 'サトウ', phone: 'caller' });
        const result = await m.call('prepare_readback', { kind: 'create' });
        readbackId = result.readback_id;
        m.say(`${result.say}${'。'.repeat(700)}`);
      },
    });
    await phone.until(
      () => model.lines.length === 0 && phone.isHearing(),
      '復唱が始まる',
    );
    await phone.say({
      text: 'はい',
      then: async (m) => {
        const result = await m.call('confirm_booking', {
          readback_id: readbackId,
        });
        expect(result).toMatchObject({ ok: false });
        await readBack(m);
      },
    });
    expect(phone.clearCount).toBeGreaterThan(clears);
    expect(await bookings()).toHaveLength(0);
    await phone.say(YES);
    expect(await bookings()).toHaveLength(1);
    phone.hangUp();
    const call = await settled(callId);
    expect(call.outcome).toBe('booked');
    expect(call.turns.some((turn) => turn.is_interrupted)).toBe(true);
  });
});

/** 通話が閉じて、使った量まで書き終えるのを待つ */
async function settled(callId: string) {
  for (let i = 0; i < 200; i += 1) {
    const call = await readCall(callId);
    if (call.ended_at && 'reconnects' in (call.usage as object)) return call;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('通話が閉じない');
}

describe('指示を守らないモデル', () => {
  it('復唱せずに確定しようとしても、«取れた» と言っても、予約は作られない', async () => {
    const { callId, phone } = await dial();
    await phone.say(ASK);
    await phone.say({
      text: '佐藤です',
      then: async (m) => {
        await m.call('update_draft', { name: 'サトウ', phone: 'caller' });
        const codes = [
          await m.call('confirm_booking', { readback_id: randomUUID() }),
          // 復唱を作るだけで、読まずに確定する
          await m
            .call('prepare_readback', { kind: 'create' })
            .then(({ readback_id }) =>
              m.call('confirm_booking', { readback_id }),
            ),
          await m.call('delete_everything', {}),
          await m.call('confirm_booking', { reservation_id: 'x' }),
        ];
        expect(codes.every(({ ok }) => ok === false)).toBe(true);
        m.say('お取りしました。');
      },
    });
    expect(await bookings()).toHaveLength(0);
    // 事実と違うことを言ったら、その場で言い直す
    await phone.until(() => phone.playedCount > 3, '訂正');
    phone.hangUp();
    const call = await settled(callId);
    expect(call.turns.at(-1)?.text).toContain('まだ確定しておりません');
    expect(call.outcome).not.toBe('booked');
    expect(call.usage).toMatchObject({
      confidence: 'low',
      doubts: ['claimed'],
    });
    expect(await messages()).toContain('voice_check');
    // 用件の途中で切れた電話は、番号と一緒に受付箱へ残る
    expect(await messages()).toContain('voice_dropped');
  });

  it('違う日を読み上げた復唱には、«はい» が付かない', async () => {
    const { phone } = await dial();
    await phone.say(ASK);
    await phone.say({
      text: NAME.text,
      then: async (m) => {
        await m.call('update_draft', { name: 'サトウ', phone: 'caller' });
        const result = await m.call('prepare_readback', { kind: 'create' });
        readbackId = result.readback_id;
        m.say(result.say.replace('夜の7時', '夜の8時'));
      },
    });
    await phone.say(YES);
    expect(await bookings()).toHaveLength(0);
    phone.hangUp();
  });
});

describe('つながらない・切れる', () => {
  it('1 社目につながらなければ、2 社目で受ける', async () => {
    model.down.add('gemini');
    const { callId, phone } = await dial();
    phone.hangUp();
    expect(await settled(callId)).toMatchObject({ provider: 'openai' });
  });

  it('途中で切れたら、控えを引き継いで別の会社で続ける', async () => {
    const { callId, phone } = await dial();
    await phone.say(ASK);
    await phone.say({ text: 'えっと', then: (m) => m.drop() });
    expect(model.connections).toEqual(['gemini', 'openai']);
    expect(model.setups[1].instructions).toContain('通話の途中');
    expect(model.setups[1].instructions).toContain('2名');
    for (const line of [NAME, YES]) await phone.say(line);
    expect(await bookings()).toHaveLength(1);
    phone.hangUp();
    expect(await settled(callId)).toMatchObject({
      outcome: 'booked',
      usage: { reconnects: 1 },
    });
  });

  it('どこにもつながらなければ、店の人の電話へ移す', async () => {
    model.down.add('gemini').add('openai');
    await setVoice({ transfer_phone_e164: STAFF });
    const uuid = randomUUID();
    const { body } = await ring(uuid);
    const [{ uri, headers }] = body[0].endpoint;
    const callId = uri.split('/').at(-1);
    const phone = await Phone.connect(
      `${lineOrigin()}/v1/voice/line/${callId}`,
      headers.ticket,
      model,
    );
    await phone.closed;
    expect(vonage.redirected).toMatchObject([
      {
        uuid,
        ncco: [
          { action: 'talk' },
          {
            action: 'connect',
            from: storePhone.slice(1),
            endpoint: [{ type: 'phone', number: STAFF.slice(1) }],
          },
        ],
      },
    ]);
    expect((await settled(callId)).ended_reason).toBe('model_unavailable');
  });

  it('客が黙っていたら声をかけ、続けば切る', async () => {
    live.timing = { silenceMs: 200 };
    const { callId, phone } = await dial();
    await phone.closed;
    const call = await settled(callId);
    const said = call.turns.map(({ text }) => text).join('');
    expect(said).toContain('お声が届いていないようです');
    expect(said).toContain('いったん失礼します');
    expect(call.outcome).toBe('abandoned');
    expect(await messages()).toHaveLength(0);
  });

  it('上限の長さが近づいたら、伝言を残して終える', async () => {
    live.limits = { ...LIMITS, callMinutes: 4 / 60 };
    live.timing = { wrapUpMs: 2_500 };
    const { callId, phone } = await dial();
    await phone.say(ASK);
    await phone.closed;
    const call = await settled(callId);
    expect(call.turns.at(-1)?.text).toContain('店の者からご連絡します');
    expect(await messages()).toContain('voice_callback');
    expect(await bookings()).toHaveLength(0);
  });
});

describe('店の人へつなぐ', () => {
  const HUMAN: Line = {
    text: '店の人に代わってください',
    then: async (m) => {
      const result = await m.call('transfer_or_end', { action: 'transfer' });
      if (result.say) m.say(result.say);
    },
  };

  it('電話を移し、出なければ客にそう伝えて、伝言を残す', async () => {
    await setVoice({ transfer_phone_e164: STAFF });
    const { callId, phone } = await dial();
    phone.start(HUMAN);
    await phone.closed;
    expect((await settled(callId)).outcome).toBe('transferred');
    const [, connect] = vonage.redirected[0].ncco;
    const path = new URL(connect.eventUrl[0]).pathname;
    expect(path).toBe(`/v1/webhooks/vonage/transfer/${callId}`);
    expect(vonage.redirected[0].authorization).toMatch(/^Bearer .+\..+\..+$/);

    expect(
      (await webhook(`transfer/${callId}`, { status: 'answered' })).body,
    ).toEqual([]);
    const { body } = await webhook(`transfer/${callId}`, { status: 'timeout' });
    expect(body).toMatchObject([{ action: 'talk' }]);
    expect(body[0].text).toContain('店の者が出られません');
    expect((await readCall(callId)).outcome).toBe('message');
    expect(await messages()).toContain('voice_callback');
  });
});

describe('着信の受け口', () => {
  it('署名が違う・古い・本文が書き換えられた通知を断る', async () => {
    const body = { from: '1', to: storePhone.slice(1), uuid: randomUUID() };
    const wrong = [
      {},
      signedByVonage(body, { secret: 'another-secret-of-32-letters-xxxxxx' }),
      signedByVonage(body, { issuedAtMs: Date.now() - 10 * 60_000 }),
      signedByVonage(body, { signedBody: { ...body, from: '2' } }),
    ];
    for (const headers of wrong)
      expect((await webhook('answer', body, headers)).status).toBe(401);
    phones.signatureSecret = null;
    expect((await webhook('answer', body)).status).toBe(404);
    phones.signatureSecret = SIGNATURE_SECRET;
    expect(
      await api.db.calls.count({ where: { store_id: store.storeId } }),
    ).toBe(0);
  });

  it('同じ着信の通知が 2 回届いても、通話は 1 本', async () => {
    const uuid = randomUUID();
    const [first, second] = [await ring(uuid), await ring(uuid)];
    const uriOf = (reply: typeof first) => reply.body[0].endpoint[0].uri;
    expect(uriOf(second)).toBe(uriOf(first));
    expect(
      await api.db.calls.count({ where: { store_id: store.storeId } }),
    ).toBe(1);
    // つながる前に切れた
    await webhook('event', { uuid, status: 'completed' });
    const [call] = await api.db.calls.findMany({
      where: { provider_call_id: uuid },
    });
    expect(call).toMatchObject({
      outcome: 'abandoned',
      ended_reason: 'hung_up',
    });
  });

  it('AI を止めている間は、番号を受付箱に残し、店の人へつなぐ', async () => {
    await setVoice({ is_enabled: false });
    const alone = await ring();
    expect(alone.body).toMatchObject([{ action: 'talk' }]);
    expect(await messages()).toEqual(['voice_callback']);
    await setVoice({ transfer_phone_e164: STAFF });
    expect((await ring()).body).toMatchObject([
      { action: 'talk' },
      { action: 'connect', endpoint: [{ number: STAFF.slice(1) }] },
    ]);
  });

  it('こちらからかけた電話が転送で戻ってきたら、つなぎ直さない', async () => {
    const { body } = await ring(randomUUID(), storePhone.slice(1));
    expect(body).toMatchObject([{ action: 'talk' }]);
    expect(
      await api.db.calls.count({ where: { store_id: store.storeId } }),
    ).toBe(0);
  });

  it('知らない番号・非通知でも、必ず案内を返す', async () => {
    const unknown = await webhook('answer', { to: '815099999999', uuid: 'x' });
    expect(unknown.body).toMatchObject([{ action: 'talk' }]);
    expect((await ring(undefined, 'anonymous')).body).toMatchObject([
      { action: 'connect' },
    ]);
  });
});

describe('線の合言葉', () => {
  it('違う合言葉・2 回目の合言葉では、つながらない', async () => {
    const { body } = await ring();
    const [{ uri, headers }] = body[0].endpoint;
    const url = `${lineOrigin()}/v1/voice/line/${uri.split('/').at(-1)}`;
    const stranger = await Phone.connect(url, 'nbl_wrong', model);
    await stranger.closed;
    const phone = await Phone.connect(url, headers.ticket, model);
    await phone.until(() => phone.playedCount > 0, 'あいさつ');
    const second = await Phone.connect(url, headers.ticket, model);
    await second.closed;
    expect(phone.isClosed).toBe(false);
    phone.hangUp();
  });
});

describe('画面で試す', () => {
  const start = (id = randomUUID() as string) =>
    store.manager.call<VoiceLiveTicket>(
      'post',
      store.path('/voice/live-calls'),
      { id, callerPhoneE164: CALLER },
    );
  const trial = async () =>
    (
      await store.manager.call<VoiceTrialSetup>(
        'get',
        store.path('/voice/trial'),
      )
    ).data;

  it('同じ線で話し、進むたびに画面へ知らせる', async () => {
    const id = randomUUID();
    const { status, data } = await start(id);
    expect(status).toBe(200);
    expect(new URL(data.url).pathname).toBe(`/v1/voice/line/${id}`);
    const phone = await Phone.connect(
      `${lineOrigin()}/v1/voice/line/${id}`,
      data.ticket,
      model,
    );
    await phone.until(() => phone.playedCount > 0, 'あいさつ');
    await phone.say(ASK);
    const { data: call } = await store.manager.call<VoiceCall>(
      'get',
      store.path(`/voice/calls/${id}`),
    );
    expect(call).toMatchObject({
      channel: 'browser',
      isDryRun: false,
      draft: { serviceDate: DATE, minute: 1140, partySize: 2 },
    });
    expect(phone.events).toContainEqual({ event: 'call:advanced' });
    // 文字の会話の送り口からは、割り込めない
    const typed = await store.manager.call(
      'post',
      store.path(`/voice/calls/${id}/turns`),
      {
        requestId: randomUUID(),
        afterSeq: call.turns.length,
        event: 'heard',
        text: 'はい',
        cutIn: false,
      },
    );
    expect(typed.code).toBe('VOICE_CALL_MOVED_ON');
    // 画面の «切る»
    await store.manager.call('post', store.path(`/voice/calls/${id}/end`));
    phone.start({ text: 'もしもし', then: (m) => m.say('はい') });
    await phone.closed;
  });

  it('1 日の件数・1 か月の分数・費用の上限で止まる', async () => {
    expect(await trial()).toMatchObject({ live: 'ready' });
    live.limits = { ...LIMITS, callsPerDay: 1 };
    const id = randomUUID();
    expect((await start(id)).status).toBe(200);
    // まだつながっていない同じ通話の送り直しは、数えない
    expect((await start(id)).status).toBe(200);
    expect(await start()).toMatchObject({
      status: 409,
      code: 'VOICE_LIMIT_REACHED',
    });
    expect(await trial()).toMatchObject({ live: 'daily_calls' });

    live.limits = { ...LIMITS, minutesPerMonth: 1 };
    expect(await trial()).toMatchObject({ live: 'monthly_minutes' });

    await api.db.calls.update({
      where: { id },
      data: { cost_milli: 5_000_000, cost_currency: 'JPY' },
    });
    live.limits = {
      ...LIMITS,
      costPerMonth: { amount: 5_000, currency: 'JPY' },
    };
    expect(await trial()).toMatchObject({ live: 'monthly_cost' });
    live.limits = {
      ...LIMITS,
      costPerMonth: { amount: 9_000_000, currency: 'JPY' },
    };
    expect(await trial()).toMatchObject({ live: 'ready' });

    live.providers = [];
    expect(await trial()).toMatchObject({ live: 'not_configured' });
    expect((await start()).status).toBe(503);
    live.providers = providersFrom(model.origin);
  });

  it('使った量と単価から、通話の費用を残す', async () => {
    const rate = (meter: string, unit: string, amount: number) => ({
      provider: 'gemini',
      model: 'gemini-live-1',
      meter,
      unit,
      amount,
      currency: 'USD',
      effective_from: new Date('2020-01-01'),
    });
    await api.db.provider_rates.createMany({
      data: [
        rate('audio_input', '1m_tokens', 1000),
        rate('audio_output', '1m_tokens', 2000),
      ],
    });
    const { callId, phone } = await dial();
    phone.hangUp();
    // 入力 100 × 0.001 + 出力 50 × 0.002 = 0.2 ドル = 20 セント
    expect(await settled(callId)).toMatchObject({
      cost_milli: 20_000n,
      cost_currency: 'USD',
    });
    await api.db.provider_rates.deleteMany();
  });
});
