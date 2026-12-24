-- ==============================================================================
-- #2194 電話の受け答え（店の設定・番号・通話・会話・復唱）
--
-- 【設計】
-- - 予約の下書き・復唱の文・確定の可否はサーバーが持つ。音声モデルは «聞いて話す» だけ。
-- - 復唱へのはっきりした «はい» が無い確定は通さない。その証拠を readbacks に残す。
-- - 受付時間・人数・コースは booking の設定を読む。ここに写しを持たない。
-- - ⚠️ turns.text と tool_calls.args / result には客の個人情報が入る。ログ・Realtime・集計へ出さない。
-- - RLS は有効・ポリシー無し（API からだけ触る）。
-- ==============================================================================
CREATE SCHEMA IF NOT EXISTS voice;

CREATE TABLE IF NOT EXISTS voice.voice_settings (
  store_id            uuid PRIMARY KEY REFERENCES business.stores(id) ON DELETE CASCADE,
  is_enabled          boolean NOT NULL DEFAULT false,
  paused_until        timestamptz NULL,
  -- test: 予約を作らない / request: 店が承認する / auto: そのまま確定
  confirm_mode        text NOT NULL DEFAULT 'test' CHECK (confirm_mode IN ('test', 'request', 'auto')),
  greeting_name       text NULL CHECK (greeting_name IS NULL OR char_length(greeting_name) <= 60),
  greeting_extra      text NULL CHECK (greeting_extra IS NULL OR char_length(greeting_extra) <= 80),
  max_party           integer NULL CHECK (max_party IS NULL OR max_party >= 1),
  -- 聞くこと {"allergies": "ask", "course": "skip", "seat": "skip"}
  ask                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 人へつなぐ先。店の公開番号を入れると転送が輪になるので、API で拒否する
  transfer_phone_e164 text NULL CHECK (transfer_phone_e164 IS NULL OR transfer_phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  transfer_hours      jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- 店ページに無くて、電話でだけ答える店の事実（持ち込みの可否など）。駐車場・支払い方法・喫煙などは
  -- restaurant_profiles を読む（2 か所に書かせない）。どちらにも無いことは «店の者から» と言う
  facts               jsonb NOT NULL DEFAULT '[]'::jsonb,
  allow_change        boolean NOT NULL DEFAULT true,
  allow_cancel        boolean NOT NULL DEFAULT true,
  record_audio        boolean NOT NULL DEFAULT false,
  audio_days          integer NOT NULL DEFAULT 30 CHECK (audio_days BETWEEN 1 AND 365),
  transcript_days     integer NOT NULL DEFAULT 90 CHECK (transcript_days BETWEEN 1 AND 365),
  voice_name          text NULL,
  speaking_rate       text NOT NULL DEFAULT 'normal' CHECK (speaking_rate IN ('slow', 'normal', 'fast')),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  lock_no             integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS voice.phone_numbers (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id               uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  phone_e164             text NOT NULL UNIQUE,
  provider               text NOT NULL,
  status                 text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'released')),
  forwarding_verified_at timestamptz NULL,
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS voice.calls (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id         uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  channel          text NOT NULL CHECK (channel IN ('browser', 'phone')),
  -- rule: 規則だけ / llm: 聞き取りを言語モデルが補う / live: 音声モデル
  mode             text NOT NULL CHECK (mode IN ('rule', 'llm', 'live')),
  ledger           text NOT NULL DEFAULT 'mock' CHECK (ledger IN ('mock', 'real')),
  provider         text NULL,
  model            text NULL,
  provider_call_id text NULL UNIQUE,
  caller_e164      text NULL,
  language         text NOT NULL DEFAULT 'ja',
  -- 用件。分かった時点で書く（予約の道具を呼ぶ前に切れた通話も数えるため）。会話の途中で空に戻っても消さない
  purpose          text NULL CHECK (purpose IN ('create', 'change', 'cancel', 'availability', 'waitlist')),
  outcome          text NULL CHECK (outcome IS NULL OR outcome IN (
                     'booked', 'requested', 'changed', 'cancelled', 'waitlisted', 'message',
                     'transferred', 'info', 'sales', 'abandoned', 'error')),
  ended_reason     text NULL,
  -- 一覧に出す 1〜2 行の要約。会話の中身なので、purge_after で一緒に消す
  summary          text NULL CHECK (summary IS NULL OR char_length(summary) <= 500),
  reservation_id   uuid NULL REFERENCES booking.reservations(id) ON DELETE SET NULL,
  -- 会話の途中の状態（shared/domain/voice の VoiceSession）。サーバーだけが持ち、端末へ返さない
  session          jsonb NULL,
  -- かかった費用（最小通貨単位の 1/1000）。usage と provider_rates から、通話が終わったときに計算する
  cost_milli       bigint NULL CHECK (cost_milli >= 0),
  cost_currency    char(3) NULL,
  usage            jsonb NOT NULL DEFAULT '{}'::jsonb,
  latency          jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 試したあとの感想（良かった / おかしかった）
  rating           text NULL CHECK (rating IS NULL OR rating IN ('good', 'bad')),
  rating_note      text NULL CHECK (rating_note IS NULL OR char_length(rating_note) <= 1000),
  started_by       uuid NULL,
  audio_path       text NULL,
  started_at       timestamptz NOT NULL DEFAULT now(),
  ended_at         timestamptz NULL,
  -- この時刻を過ぎたら会話の中身を消す（結果の区分と時間は残す）
  purge_after      timestamptz NULL,
  purged_at        timestamptz NULL,
  -- 並べて届いた発話が、会話の状態を上書きし合わないようにする
  lock_no          integer NOT NULL DEFAULT 0,
  CONSTRAINT voice_calls_cost_check CHECK ((cost_milli IS NULL) = (cost_currency IS NULL)),
  CONSTRAINT voice_calls_purge_check CHECK (purged_at IS NULL OR num_nonnulls(session, summary, caller_e164, audio_path) = 0)
);
CREATE INDEX IF NOT EXISTS idx_voice_calls_store ON voice.calls (store_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_voice_calls_purge ON voice.calls (purge_after) WHERE purged_at IS NULL;

CREATE TABLE IF NOT EXISTS voice.turns (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id         uuid NOT NULL REFERENCES voice.calls(id) ON DELETE CASCADE,
  seq             integer NOT NULL,
  speaker         text NOT NULL CHECK (speaker IN ('caller', 'ai', 'system')),
  text            text NOT NULL,
  is_interrupted  boolean NOT NULL DEFAULT false,
  started_ms      integer NULL,
  ended_ms        integer NULL,
  CONSTRAINT uq_voice_turns UNIQUE (call_id, seq)
);

CREATE TABLE IF NOT EXISTS voice.tool_calls (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id     uuid NOT NULL REFERENCES voice.calls(id) ON DELETE CASCADE,
  seq         integer NOT NULL,
  name        text NOT NULL,
  args        jsonb NOT NULL DEFAULT '{}'::jsonb,
  result      jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_ok       boolean NOT NULL,
  code        text NULL,
  latency_ms  integer NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_voice_tool_calls UNIQUE (call_id, seq)
);

CREATE TABLE IF NOT EXISTS voice.readbacks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id           uuid NOT NULL REFERENCES voice.calls(id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('create', 'change', 'cancel')),
  -- 読み上げた予約の中身。確定のとき、下書きと 1 つでも違えば拒否する
  snapshot          jsonb NOT NULL,
  text              text NOT NULL,
  status            text NOT NULL DEFAULT 'spoken' CHECK (status IN ('spoken', 'interrupted', 'mismatch', 'accepted', 'rejected', 'stale')),
  accepted_turn_id  uuid NULL REFERENCES voice.turns(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_voice_readbacks_call ON voice.readbacks (call_id, created_at DESC);

-- 音声モデル・回線の単価。費用の見積もりはここから計算する（コードに書かない）
CREATE TABLE IF NOT EXISTS voice.provider_rates (
  provider        text NOT NULL,
  model           text NOT NULL,
  meter           text NOT NULL,
  unit            text NOT NULL,
  amount          numeric NOT NULL CHECK (amount >= 0),
  currency        char(3) NOT NULL,
  effective_from  date NOT NULL,
  PRIMARY KEY (provider, model, meter, effective_from)
);

COMMENT ON SCHEMA voice IS '電話の受け答え。会話には客の個人情報が含まれる。期限が来たら中身を消す';
COMMENT ON COLUMN voice.calls.session IS '⚠️ 個人情報（氏名・電話・アレルギー）。ログと Realtime に出さない。purge_after で消す';
COMMENT ON TABLE voice.readbacks IS '復唱と、それへの返事。accepted の行が無い確定は API が拒否する';

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'voice' LOOP
    EXECUTE format('ALTER TABLE voice.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA voice FROM PUBLIC;
GRANT USAGE ON SCHEMA voice TO app_api_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA voice TO app_api_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA voice TO app_api_rw;

-- ==============================================================================
-- 台帳の更新の通知（Realtime）。店の画面に «台帳が変わった» とだけ通知し、画面は GET /changes を呼ぶ
-- ==============================================================================
-- 【設計】
-- - 流すのは番号だけ。予約の中身を載せると、API の権限の判定・伏せ字と別に、もう 1 つ同じ判定が要る。
-- - Supabase の realtime スキーマは、手元の Postgres と試験の DB には無い。無ければ何もしない
--   （画面は合図が無くても 10 秒ごとに取りに行くので、遅くなるだけで同じに動く）。
-- - 送るのは DB の関数。API に service_role の鍵を持たせずに済む。
-- - 聞く先（topic）は 2 種類。どちらも private チャンネルで、下の規則が通した相手だけが入れる。
--     ledger:<店>          … ログインした人。所属と担当の店を見る
--     ledger:<店>:<端末>   … 共用端末。Supabase のログインを持たないので、登録済みの端末の ID を鍵にする
--   画面から流し込む規則は作らない（合図を送れるのは DB だけ）。
CREATE OR REPLACE FUNCTION booking.signal_ledger(p_store_id uuid, p_seq bigint) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE topic text;
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN false; END IF;
  FOR topic IN
    SELECT 'ledger:' || p_store_id
    UNION ALL
    SELECT 'ledger:' || p_store_id || ':' || v.id FROM business.devices v
    WHERE v.store_id = p_store_id AND v.revoked_at IS NULL AND v.last_seen_at > now() - interval '1 day'
  LOOP
    EXECUTE 'SELECT realtime.send($1, $2, $3, true)' USING jsonb_build_object('seq', p_seq), 'changed', topic;
  END LOOP;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION booking.signal_ledger(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking.signal_ledger(uuid, bigint) TO app_api_rw;

CREATE OR REPLACE FUNCTION booking.can_hear_ledger(p_topic text) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE part text[] := regexp_match(p_topic, '^ledger:([0-9a-f-]{36})(?::([0-9a-f-]{36}))?$');
BEGIN
  IF part IS NULL THEN RETURN false; END IF;
  IF part[2] IS NOT NULL THEN
    RETURN EXISTS (SELECT 1 FROM business.devices v
      WHERE v.id = part[2]::uuid AND v.store_id = part[1]::uuid AND v.revoked_at IS NULL);
  END IF;
  -- 役割の範囲は 事業者の全店 / 店のまとまり / 店（20261224T0000 の business.member_roles）
  RETURN EXISTS (
    SELECT 1 FROM business.stores s
      JOIN business.members m ON m.organization_id = s.organization_id
      JOIN business.member_roles r ON r.member_id = m.id
    WHERE s.id = part[1]::uuid AND m.user_id = (SELECT auth.uid()) AND m.status = 'active'
      AND (r.store_id = s.id
        OR (r.store_id IS NULL AND r.group_id IS NULL)
        OR r.group_id IN (SELECT g.group_id FROM business.store_group_members g WHERE g.store_id = s.id)));
EXCEPTION WHEN invalid_text_representation THEN
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION booking.can_hear_ledger(text) FROM PUBLIC;

DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NULL OR to_regprocedure('realtime.topic()') IS NULL THEN
    RAISE NOTICE 'realtime が無いので、台帳の合図の規則は作りません';
    RETURN;
  END IF;
  GRANT EXECUTE ON FUNCTION booking.can_hear_ledger(text) TO anon, authenticated;
  EXECUTE 'DROP POLICY IF EXISTS nb_ledger_signal_read ON realtime.messages';
  EXECUTE $policy$
    CREATE POLICY nb_ledger_signal_read ON realtime.messages FOR SELECT TO anon, authenticated
    USING (extension = 'broadcast' AND booking.can_hear_ledger((SELECT realtime.topic())))
  $policy$;
END $$;
