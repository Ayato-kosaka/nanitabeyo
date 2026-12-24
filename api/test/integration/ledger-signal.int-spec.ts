import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ledgerSignalTopic } from '@shared/contracts/ledger';
import { startTestApi, type TestApi } from './support/api';
import { databaseName } from './support/env';
import { createTestStore, type TestStore } from './support/store';

let api: TestApi;
/** 管理者（migration を流す役）として SQL を流す */
const admin = (sql: string): string =>
  execFileSync(
    'psql',
    ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', databaseName()],
    {
      input: sql,
      encoding: 'utf8',
      env: {
        PGHOST: '/tmp',
        PGPORT: '55440',
        PGUSER: 'postgres',
        ...process.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  ).trim();

/** Supabase の realtime スキーマのうち、合図が触る物だけを同じ名前と型で置く */
const REALTIME = `
CREATE SCHEMA realtime;
CREATE TABLE realtime.messages (id bigint GENERATED ALWAYS AS IDENTITY, topic text NOT NULL, extension text NOT NULL, payload jsonb, event text, private boolean);
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('realtime.topic', true), '') $$;
CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean DEFAULT true) RETURNS void LANGUAGE sql AS $$
  INSERT INTO realtime.messages (topic, extension, payload, event, private) VALUES (topic, 'broadcast', payload, event, private) $$;
GRANT USAGE ON SCHEMA realtime TO anon, authenticated;
GRANT SELECT, INSERT ON realtime.messages TO anon, authenticated;`;
const migration = readFileSync(
  resolve(
    __dirname,
    '../../../infra/supabase/migrations/20261224T0500_create_voice_schema.sql',
  ),
  'utf8',
);
const signalStart = migration.indexOf(
  'CREATE OR REPLACE FUNCTION booking.signal_ledger',
);
if (signalStart < 0) throw new Error('migration に台帳の通知の部分が無い');
const SIGNAL_PART = migration.slice(signalStart);

const book = async (store: TestStore) => {
  const reply = await store.staff.call(
    'post',
    store.path('/mutations'),
    store.mutation(store.newReservation({ details: {} })),
  );
  expect(reply.data.results[0].code).toBe('ok');
};
type Sent = { topic: string; payload: { seq: number }; private: boolean };
const sentTo = (store: TestStore): Sent[] =>
  JSON.parse(
    admin(`SELECT COALESCE(json_agg(json_build_object('topic', topic, 'payload', payload, 'private', private) ORDER BY id), '[]')
      FROM realtime.messages WHERE topic LIKE 'ledger:${store.storeId}%'`),
  ) as Sent[];
const waitFor = async (check: () => boolean) => {
  for (let i = 0; i < 40 && !check(); i++) {
    await new Promise((done) => setTimeout(done, 50));
  }
};
/** Realtime が «入ってよいか» を確かめるのと同じ見方: その人として、その topic の行が 1 つでも読めるか */
const canHear = (role: string, topic: string, userId = ''): boolean =>
  admin(`BEGIN;
    INSERT INTO realtime.messages (topic, extension, private) VALUES ('${topic}', 'broadcast', true);
    SET LOCAL ROLE ${role};
    SET LOCAL realtime.topic = '${topic}';
    SET LOCAL request.jwt.claim.sub = '${userId}';
    SELECT count(*) > 0 FROM realtime.messages;
    ROLLBACK;`) === 't';

beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

describe('台帳の合図', () => {
  it('realtime の無い DB では何もせず、操作はそのまま成功する', async () => {
    const store = await createTestStore(api);
    await book(store);
    expect(admin(`SELECT booking.signal_ledger('${store.storeId}', 1)`)).toBe(
      'f',
    );
  });

  describe('realtime のある DB', () => {
    let other: TestApi;
    let store: TestStore;
    beforeAll(async () => {
      // 1 つ前の試験で «無い» と覚えた API を使わないよう、作り直す
      await api.close();
      other = await startTestApi();
      api = other;
      // migration は 2 回流しても通る
      admin(REALTIME);
      admin(SIGNAL_PART);
      admin(SIGNAL_PART);
      store = await createTestStore(api);
    });

    it('店と、使っている端末のチャンネルへ、番号だけを流す', async () => {
      await book(store);
      await waitFor(() => sentTo(store).length >= 2);
      expect(sentTo(store)).toEqual([
        {
          topic: ledgerSignalTopic(store.storeId, null),
          payload: { seq: 1 },
          private: true,
        },
        {
          topic: ledgerSignalTopic(store.storeId, store.device.id),
          payload: { seq: 1 },
          private: true,
        },
      ]);
    });

    it('続けて変わったら 1 回にまとめ、最後の番号は必ず届く', async () => {
      const busy = await createTestStore(api, { tables: 8 });
      for (let i = 0; i < 8; i++) await book(busy);
      const topic = ledgerSignalTopic(busy.storeId, null);
      const seqs = () =>
        sentTo(busy).flatMap((m) => (m.topic === topic ? [m.payload.seq] : []));
      await waitFor(() => seqs().includes(8));
      expect(seqs()).toContain(8);
      expect(seqs().length).toBeLessThan(8);
    });

    it('聞けるのは、その店を担当する人と、その店の端末だけ', async () => {
      const another = await createTestStore(api);
      const topic = ledgerSignalTopic(store.storeId, null);
      const { userId } = store.viewer;
      expect(canHear('authenticated', topic, userId)).toBe(true);
      expect(canHear('authenticated', topic, another.owner.userId)).toBe(false);
      expect(canHear('authenticated', topic, randomUUID())).toBe(false);
      expect(canHear('anon', topic)).toBe(false);

      const device = ledgerSignalTopic(store.storeId, store.device.id);
      expect(canHear('anon', device)).toBe(true);
      expect(
        canHear('anon', ledgerSignalTopic(store.storeId, another.device.id)),
      ).toBe(false);
      for (const wrong of ['ledger:x', `${topic}:`, `other:${store.storeId}`]) {
        expect(canHear('authenticated', wrong, userId)).toBe(false);
      }

      await api.db.devices.update({
        where: { id: store.device.id },
        data: { revoked_at: new Date() },
      });
      expect(canHear('anon', device)).toBe(false);
      await api.db.members.update({
        where: { id: store.viewer.memberId },
        data: { status: 'suspended' },
      });
      expect(canHear('authenticated', topic, userId)).toBe(false);
    });

    it('画面の側から合図を流し込めない', () => {
      const topic = ledgerSignalTopic(store.storeId, null);
      expect(() =>
        admin(`SET ROLE authenticated; SET realtime.topic = '${topic}';
          SET request.jwt.claim.sub = '${store.owner.userId}';
          INSERT INTO realtime.messages (topic, extension, private) VALUES ('${topic}', 'broadcast', true);`),
      ).toThrow(/row-level security/);
      expect(() =>
        admin(
          `SET ROLE authenticated; SELECT booking.signal_ledger('${store.storeId}', 9)`,
        ),
      ).toThrow(/permission denied/);
    });
  });
});
