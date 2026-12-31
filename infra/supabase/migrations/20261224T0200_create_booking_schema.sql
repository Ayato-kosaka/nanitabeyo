-- ==============================================================================
-- 20261224T0200_create_booking_schema.sql
-- #2194 / #2195 / #2197 予約台帳の中核: 受付の規則・卓・客・予約・配席・締め・受信箱・外部連携
-- ==============================================================================
-- 【設計】
-- - 全テーブルが store_id で仕切られる。API は «呼んだ人がその store_id を触れるか» を必ず先に見る。
-- - **予約を変える処理は、先に booking.store_sync の行を FOR UPDATE で取る。** これで店ごとに
--   直列になり、(1) 空きの判定と書き込みの間に別の予約が割り込まない、(2) 変更の番号（seq）が
--   抜けも逆転もしない（端末はこの番号で «続き» を取りに来る。オフラインからの復帰もこれ 1 本）。
-- - 同じ卓・同じ時間の重なりは DB の排他制約でも防ぐ（コードの判定が漏れても二重に置けない）。
--   延長で後ろとぶつかった等、店が分かって重ねた分だけ allow_overlap で外す。
-- - 外部（サイトコントローラー・POS・メール）へ送るものは、予約と同じトランザクションで
--   booking.outbox に積む。送る側は冪等キーつきで、失敗は送り直す。
-- - 客の氏名・電話・アレルギーが入る。⚠️ ログ・外部サービス・Issue へ値を出さないこと。
-- ==============================================================================

CREATE SCHEMA IF NOT EXISTS booking;

-- ==============================================================================
-- 1. 同期の番号
-- ==============================================================================
CREATE TABLE IF NOT EXISTS booking.store_sync (
  store_id  uuid PRIMARY KEY REFERENCES business.stores(id) ON DELETE CASCADE,
  last_seq  bigint NOT NULL DEFAULT 0
);

-- «何が変わったか» の列。中身は持たず、端末は id で取り直す（個人情報を複製しない）
CREATE TABLE IF NOT EXISTS booking.change_log (
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  seq         bigint NOT NULL,
  -- day は «その日の締めか、担当の卓»（端末は日ごと取り直す）
  entity      text NOT NULL CHECK (entity IN ('reservation', 'guest', 'table', 'table_block', 'settings', 'course', 'day', 'inbox', 'note', 'waitlist', 'pos_ticket')),
  entity_id   uuid NOT NULL,
  op          text NOT NULL CHECK (op IN ('upsert', 'delete')),
  service_date date NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, seq)
);

-- 端末から届いた操作の控え。同じ操作が 2 回届いても 1 回しか効かせない（オフラインの送り直し）
CREATE TABLE IF NOT EXISTS booking.client_mutations (
  store_id     uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  mutation_id  uuid NOT NULL,
  device_id    uuid NULL,
  -- 端末の中での並び順。届いた順と違うときの調査と、抜けの検出に使う
  device_seq   bigint NULL,
  actor_staff_id uuid NULL,
  kind         text NOT NULL,
  -- 同じ mutation_id で中身の違う送信を断る（送り直しは同じ値になる）
  payload_hash text NOT NULL,
  -- そのまま入った / 別の項目の変更と両方生かした / 同じ項目がぶつかった / 受けられなかった
  outcome      text NOT NULL CHECK (outcome IN ('applied', 'merged', 'conflict', 'rejected')),
  result       jsonb NOT NULL,
  occurred_at  timestamptz NOT NULL,
  applied_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, mutation_id)
);

-- ==============================================================================
-- 2. 受付の規則
-- ==============================================================================
CREATE TABLE IF NOT EXISTS booking.store_settings (
  store_id                 uuid PRIMARY KEY REFERENCES business.stores(id) ON DELETE CASCADE,
  slot_minutes             integer NOT NULL DEFAULT 15 CHECK (slot_minutes IN (5, 10, 15, 30, 60)),
  -- 片付けの時間。退店予定のあと、この分だけ卓を空けておく
  turnover_minutes         integer NOT NULL DEFAULT 0 CHECK (turnover_minutes BETWEEN 0 AND 120),
  -- 人数ごとの決まり（duration_rules）に当てはまらないときの滞在
  default_duration_minutes integer NOT NULL DEFAULT 120 CHECK (default_duration_minutes BETWEEN 15 AND 720),
  -- 日付の変わり目（深夜営業）。29 = 翌 5 時までを前日の営業日とみなす
  day_end_hour             integer NOT NULL DEFAULT 29 CHECK (day_end_hour BETWEEN 24 AND 36),
  -- ネット受付
  web_enabled              boolean NOT NULL DEFAULT false,
  web_paused_until         timestamptz NULL,
  web_confirm_mode         text NOT NULL DEFAULT 'instant' CHECK (web_confirm_mode IN ('instant', 'request')),
  web_min_party            integer NOT NULL DEFAULT 1 CHECK (web_min_party >= 1),
  web_max_party            integer NOT NULL DEFAULT 8 CHECK (web_max_party >= 1),
  web_lead_minutes         integer NOT NULL DEFAULT 60 CHECK (web_lead_minutes >= 0),
  web_max_days_ahead       integer NOT NULL DEFAULT 60 CHECK (web_max_days_ahead BETWEEN 1 AND 365),
  web_change_deadline_minutes integer NOT NULL DEFAULT 180 CHECK (web_change_deadline_minutes >= 0),
  hold_minutes             integer NOT NULL DEFAULT 5 CHECK (hold_minutes BETWEEN 1 AND 30),
  -- 同じ開始時刻に受ける上限（厨房の波を抑える）。NULL は上限なし
  arrival_max_groups       integer NULL CHECK (arrival_max_groups IS NULL OR arrival_max_groups >= 1),
  arrival_max_covers       integer NULL CHECK (arrival_max_covers IS NULL OR arrival_max_covers >= 1),
  -- 同時に店内にいる人数の上限（席があっても厨房と人手が追いつかない店）
  concurrent_max_covers    integer NULL CHECK (concurrent_max_covers IS NULL OR concurrent_max_covers >= 1),
  -- 予約日までこの日数より前は、卓の «早いうちの最低人数» を守る（4 名卓を 2 名で埋めない）
  early_min_party_days     integer NULL CHECK (early_min_party_days IS NULL OR early_min_party_days BETWEEN 1 AND 365),
  -- 祝日を何曜日として扱うか
  holiday_rule             text NOT NULL DEFAULT 'as_weekday' CHECK (holiday_rule IN ('as_weekday', 'as_sunday', 'closed')),
  -- 店の端末がすべてつながらないときのネット受付。
  -- keep_last = 残り offline_min_free_tables 卓になった時間帯だけ、店のために取り置いて満席と返す
  offline_web_guard        text NOT NULL DEFAULT 'keep_last' CHECK (offline_web_guard IN ('keep_last', 'notify', 'pause_same_day')),
  -- 切れている端末が電話の予約を «お受けします» と言ってよい残りの卓数
  offline_min_free_tables  integer NOT NULL DEFAULT 1 CHECK (offline_min_free_tables BETWEEN 0 AND 100),
  -- 自動配席と締め
  auto_assign_enabled      boolean NOT NULL DEFAULT true,
  freeze_mode              text NOT NULL DEFAULT 'auto' CHECK (freeze_mode IN ('auto', 'manual_confirm')),
  freeze_minutes_before_open integer NOT NULL DEFAULT 120 CHECK (freeze_minutes_before_open BETWEEN 0 AND 2880),
  lock_minutes_before_start  integer NOT NULL DEFAULT 60 CHECK (lock_minutes_before_start >= 0),
  -- 延長: 予定を過ぎても退店していないとき、この刻みで帯を延ばす
  overrun_step_minutes     integer NOT NULL DEFAULT 15 CHECK (overrun_step_minutes IN (5, 10, 15, 30)),
  -- 会計からこの分数が過ぎたら退店にする（退店の通知が来ない POS 用）。NULL は自動にしない
  auto_leave_minutes_after_paid integer NULL CHECK (auto_leave_minutes_after_paid IS NULL OR auto_leave_minutes_after_paid BETWEEN 0 AND 240),
  request_expire_hours     integer NOT NULL DEFAULT 24 CHECK (request_expire_hours BETWEEN 1 AND 168),
  waitlist_enabled         boolean NOT NULL DEFAULT true,
  waitlist_offer_minutes   integer NOT NULL DEFAULT 15 CHECK (waitlist_offer_minutes BETWEEN 5 AND 1440),
  late_alert_minutes       integer NOT NULL DEFAULT 15 CHECK (late_alert_minutes >= 0),
  -- キャンセルの規定（客に見せる文と、請求の条件）
  cancel_policy_text       text NULL CHECK (cancel_policy_text IS NULL OR char_length(cancel_policy_text) <= 1000),
  remind_enabled           boolean NOT NULL DEFAULT true,
  remind_hours_before      integer NOT NULL DEFAULT 24 CHECK (remind_hours_before BETWEEN 1 AND 168),
  guest_note_prompt        text NULL CHECK (guest_note_prompt IS NULL OR char_length(guest_note_prompt) <= 200),
  -- 客が確認メールに返信したときに届く先。NULL なら «返信できません» と書いて送る
  reply_to_email           extensions.citext NULL,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  lock_no                  integer NOT NULL DEFAULT 0,
  CONSTRAINT booking_store_settings_party_check CHECK (web_min_party <= web_max_party)
);

-- 営業の枠（ランチ・ディナー等）。店の営業時間（restaurant_opening_hours）とは別で、
-- «予約を受ける時間» を持つ
CREATE TABLE IF NOT EXISTS booking.service_periods (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  days_of_week   smallint[] NOT NULL,
  -- 0:00 からの分。翌日にまたぐ営業は 1440 を超える値で持つ（25:00 = 1500）
  start_minute   integer NOT NULL CHECK (start_minute BETWEEN 0 AND 2160),
  end_minute     integer NOT NULL CHECK (end_minute BETWEEN 0 AND 2160),
  last_entry_minute integer NOT NULL CHECK (last_entry_minute BETWEEN 0 AND 2160),
  is_web_open    boolean NOT NULL DEFAULT true,
  -- 入店できる時刻を決める（一斉スタート・2 部制）。空なら枠の刻みごと
  start_minutes  integer[] NOT NULL DEFAULT '{}',
  sort_order     integer NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_service_periods_range_check CHECK (start_minute <= last_entry_minute AND last_entry_minute <= end_minute)
);
CREATE INDEX IF NOT EXISTS idx_booking_service_periods_store ON booking.service_periods (store_id) WHERE is_active;

-- 祝日。holiday_rule と «祝日が近い» の通知が読む。年に 1 回、内閣府の一覧から足す
CREATE TABLE IF NOT EXISTS booking.public_holidays (
  country_code  char(2) NOT NULL DEFAULT 'JP',
  holiday_date  date NOT NULL,
  name          text NOT NULL,
  PRIMARY KEY (country_code, holiday_date)
);
INSERT INTO booking.public_holidays (holiday_date, name) VALUES
  ('2027-01-01', '元日'), ('2027-01-11', '成人の日'), ('2027-02-11', '建国記念の日'), ('2027-02-23', '天皇誕生日'),
  ('2027-03-21', '春分の日'), ('2027-03-22', '休日'), ('2027-04-29', '昭和の日'), ('2027-05-03', '憲法記念日'),
  ('2027-05-04', 'みどりの日'), ('2027-05-05', 'こどもの日'), ('2027-07-19', '海の日'), ('2027-08-11', '山の日'),
  ('2027-09-20', '敬老の日'), ('2027-09-23', '秋分の日'), ('2027-10-11', 'スポーツの日'), ('2027-11-03', '文化の日'),
  ('2027-11-23', '勤労感謝の日')
ON CONFLICT DO NOTHING;

-- 人数ごとの席の時間（既定の滞在）
CREATE TABLE IF NOT EXISTS booking.duration_rules (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id          uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  min_party         integer NOT NULL CHECK (min_party >= 1),
  max_party         integer NOT NULL CHECK (max_party >= 1),
  service_period_id uuid NULL REFERENCES booking.service_periods(id) ON DELETE CASCADE,
  duration_minutes  integer NOT NULL CHECK (duration_minutes BETWEEN 15 AND 720),
  -- 満席のときに «◯時間制なら入ります» と案内してよい長さ
  short_minutes     integer NULL CHECK (short_minutes IS NULL OR short_minutes BETWEEN 15 AND 720),
  CONSTRAINT booking_duration_rules_party_check CHECK (min_party <= max_party)
);
CREATE INDEX IF NOT EXISTS idx_booking_duration_rules_store ON booking.duration_rules (store_id);

-- ==============================================================================
-- 3. 席と卓
-- ==============================================================================
CREATE TABLE IF NOT EXISTS booking.areas (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  -- 配置図の大きさ（論理座標）と、壁・入口などの飾り
  width       integer NOT NULL DEFAULT 1200 CHECK (width BETWEEN 200 AND 10000),
  height      integer NOT NULL DEFAULT 800 CHECK (height BETWEEN 200 AND 10000),
  decorations jsonb NOT NULL DEFAULT '[]'::jsonb,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_areas_store ON booking.areas (store_id, sort_order);

CREATE TABLE IF NOT EXISTS booking.seat_types (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  kind            text NOT NULL DEFAULT 'table' CHECK (kind IN ('table', 'counter', 'private_room', 'semi_private', 'terrace', 'tatami', 'sofa', 'standing', 'other')),
  is_web_visible  boolean NOT NULL DEFAULT true,
  is_smoking      boolean NOT NULL DEFAULT false,
  image_path      text NULL,
  sort_order      integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_booking_seat_types_name UNIQUE (store_id, name)
);

-- 日ごとの例外（臨時休業・特別営業・ネット受付だけ停止）。**店が入れる休みの正はここ。**
-- closed と special_hours は、認証済みの店なら同じトランザクションで restaurant_hours_exceptions
-- （source = 'owner'）へ写す。片方だけだと、予約は閉まっているのに店ページは営業中になる
CREATE TABLE IF NOT EXISTS booking.calendar_overrides (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  service_date  date NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('closed', 'web_stop', 'special_hours')),
  -- 0:00 からの分。どちらも NULL なら 1 日じゅう。特別営業は «その日はこの時間だけ開ける»
  start_minute  integer NULL CHECK (start_minute IS NULL OR start_minute BETWEEN 0 AND 2160),
  end_minute    integer NULL CHECK (end_minute IS NULL OR end_minute BETWEEN 0 AND 2160),
  -- この席の種類だけネット受付を止める。NULL は店全体
  seat_type_id  uuid NULL REFERENCES booking.seat_types(id) ON DELETE CASCADE,
  -- 期間でまとめて入れた分（まとめて消すため）
  series_id     uuid NULL,
  -- 店の中だけの理由と、客に見せる理由
  note          text NULL CHECK (note IS NULL OR char_length(note) <= 200),
  public_note   text NULL CHECK (public_note IS NULL OR char_length(public_note) <= 200),
  created_by    uuid NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_calendar_overrides_range_check CHECK (
    (start_minute IS NULL) = (end_minute IS NULL) AND (start_minute IS NULL OR start_minute < end_minute)
    AND (kind <> 'special_hours' OR start_minute IS NOT NULL)),
  CONSTRAINT booking_calendar_overrides_seat_type_check CHECK (seat_type_id IS NULL OR kind = 'web_stop')
);
CREATE INDEX IF NOT EXISTS idx_booking_calendar_overrides ON booking.calendar_overrides (store_id, service_date);

CREATE TABLE IF NOT EXISTS booking.tables (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  area_id       uuid NULL REFERENCES booking.areas(id) ON DELETE SET NULL,
  seat_type_id  uuid NOT NULL REFERENCES booking.seat_types(id) ON DELETE RESTRICT,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 20),
  min_party     integer NOT NULL DEFAULT 1 CHECK (min_party >= 1),
  max_party     integer NOT NULL CHECK (max_party BETWEEN 1 AND 500),
  -- 早いうちはこの人数以上にだけ売る（store_settings.early_min_party_days と組で使う）
  early_min_party integer NULL CHECK (early_min_party IS NULL OR early_min_party >= 1),
  -- 小さいほど先に使う
  priority      integer NOT NULL DEFAULT 100,
  -- カウンターのように 1 つの «卓» に複数の組が座る席
  is_shared     boolean NOT NULL DEFAULT false,
  is_web_sellable boolean NOT NULL DEFAULT true,
  is_active     boolean NOT NULL DEFAULT true,
  pos_x         real NOT NULL DEFAULT 0,
  pos_y         real NOT NULL DEFAULT 0,
  width         real NOT NULL DEFAULT 100,
  height        real NOT NULL DEFAULT 100,
  rotation      real NOT NULL DEFAULT 0,
  shape         text NOT NULL DEFAULT 'rect' CHECK (shape IN ('rect', 'round', 'counter')),
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  lock_no       integer NOT NULL DEFAULT 0,
  CONSTRAINT booking_tables_party_check CHECK (min_party <= max_party)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_tables_name ON booking.tables (store_id, name) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_booking_tables_store ON booking.tables (store_id, sort_order) WHERE is_active;

-- つなげて使える卓の組
CREATE TABLE IF NOT EXISTS booking.table_groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  name        text NULL CHECK (name IS NULL OR char_length(name) <= 50),
  min_party   integer NOT NULL CHECK (min_party >= 1),
  max_party   integer NOT NULL CHECK (max_party >= 1),
  priority    integer NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_table_groups_party_check CHECK (min_party <= max_party)
);
CREATE INDEX IF NOT EXISTS idx_booking_table_groups_store ON booking.table_groups (store_id) WHERE is_active;
CREATE TABLE IF NOT EXISTS booking.table_group_members (
  group_id  uuid NOT NULL REFERENCES booking.table_groups(id) ON DELETE CASCADE,
  table_id  uuid NOT NULL REFERENCES booking.tables(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, table_id)
);
CREATE INDEX IF NOT EXISTS idx_booking_table_group_members_table ON booking.table_group_members (table_id);

-- 卓・時間のブロック（貸切・仕込み・修理）。table_id が NULL なら店全体
CREATE TABLE IF NOT EXISTS booking.table_blocks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  table_id    uuid NULL REFERENCES booking.tables(id) ON DELETE CASCADE,
  start_at    timestamptz NOT NULL,
  end_at      timestamptz NOT NULL,
  -- 繰り返しで作ったブロックのまとまり（まとめて消すため）
  series_id   uuid NULL,
  reason      text NULL CHECK (reason IS NULL OR char_length(reason) <= 200),
  created_by  uuid NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_table_blocks_range_check CHECK (start_at < end_at)
);
CREATE INDEX IF NOT EXISTS idx_booking_table_blocks ON booking.table_blocks (store_id, start_at, end_at);

-- ==============================================================================
-- 4. コース（予約と一緒に選ぶ商品）
-- ==============================================================================
-- 品目・料理への参照は持たない。1 つのコースは複数の料理を含むため、1 件の品目には対応させられない。
-- コースの料理は、名前と説明文を正とし、お客様が選んだ料理の記載があるかを読み取り時に判定する
CREATE TABLE IF NOT EXISTS booking.courses (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id          uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description       text NULL CHECK (description IS NULL OR char_length(description) <= 2000),
  price_amount      bigint NULL CHECK (price_amount IS NULL OR price_amount >= 0),
  price_currency    char(3) NOT NULL DEFAULT 'JPY',
  price_unit        text NOT NULL DEFAULT 'person' CHECK (price_unit IN ('person', 'group')),
  duration_minutes  integer NULL CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 15 AND 720),
  min_party         integer NOT NULL DEFAULT 1,
  max_party         integer NOT NULL DEFAULT 100,
  -- 何時間前まで受けるか（仕込みが要るコース）
  lead_minutes      integer NOT NULL DEFAULT 0 CHECK (lead_minutes >= 0),
  -- «前日の 21 時まで» のような締切。cutoff_days 日前の cutoff_minute まで
  cutoff_days       integer NULL CHECK (cutoff_days IS NULL OR cutoff_days BETWEEN 0 AND 60),
  cutoff_minute     integer NULL CHECK (cutoff_minute IS NULL OR cutoff_minute BETWEEN 0 AND 1440),
  -- 1 日に出せる数。NULL は上限なし
  daily_limit       integer NULL CHECK (daily_limit IS NULL OR daily_limit >= 1),
  days_of_week      smallint[] NOT NULL DEFAULT '{}',
  image_paths       text[] NOT NULL DEFAULT '{}',
  -- 言語ごとの名前と説明 {"en": {"name": "", "description": ""}}
  translations      jsonb NOT NULL DEFAULT '{}'::jsonb,
  available_from    date NULL,
  available_until   date NULL,
  service_period_ids uuid[] NOT NULL DEFAULT '{}',
  seat_type_ids     uuid[] NOT NULL DEFAULT '{}',
  is_web_visible    boolean NOT NULL DEFAULT true,
  is_active         boolean NOT NULL DEFAULT true,
  sort_order        integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  lock_no           integer NOT NULL DEFAULT 0,
  CONSTRAINT booking_courses_party_check CHECK (min_party <= max_party)
);
CREATE INDEX IF NOT EXISTS idx_booking_courses_store ON booking.courses (store_id, sort_order) WHERE is_active;

-- ==============================================================================
-- 5. 客
-- ==============================================================================
CREATE TABLE IF NOT EXISTS booking.guests (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 系列店で共有する（同じ事業者の中だけ）
  organization_id  uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  -- 一般向けのアカウントとつながっていれば auth uid
  user_id          uuid NULL,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  name_kana        text NULL,
  company          text NULL,
  phone_e164       text NULL CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  email            extensions.citext NULL,
  birthday         date NULL,
  allergies        text[] NOT NULL DEFAULT '{}',
  preferences      text NULL CHECK (preferences IS NULL OR char_length(preferences) <= 1000),
  note             text NULL CHECK (note IS NULL OR char_length(note) <= 4000),
  tags             text[] NOT NULL DEFAULT '{}',
  is_vip           boolean NOT NULL DEFAULT false,
  is_blocked       boolean NOT NULL DEFAULT false,
  -- 来店を断る理由。店舗の担当者が設定するときは必須（前の台帳から取り込んだ設定には無いことがある）
  blocked_reason   text NULL CHECK (char_length(blocked_reason) BETWEEN 1 AND 500),
  marketing_opt_in boolean NOT NULL DEFAULT false,
  -- 集計の控え。正は reservations で、ジョブで作り直せる
  visit_count      integer NOT NULL DEFAULT 0,
  no_show_count    integer NOT NULL DEFAULT 0,
  cancel_count     integer NOT NULL DEFAULT 0,
  total_spend_amount bigint NOT NULL DEFAULT 0,
  first_visit_at   timestamptz NULL,
  last_visit_at    timestamptz NULL,
  -- 前の台帳から移した来店回数と、最初・最後の日。乗り換えた店が «初めての客» に見えないように足し込む。
  -- 上の控えは作り直すと消えるので、混ぜずにここへ残す
  imported_visit_count integer NOT NULL DEFAULT 0,
  imported_first_visit_on date NULL,
  imported_last_visit_on date NULL,
  merged_into_id   uuid NULL REFERENCES booking.guests(id) ON DELETE SET NULL,
  -- 客からの削除の求めに応じて、氏名・連絡先を消した時刻
  anonymized_at    timestamptz NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  lock_no          integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_booking_guests_phone ON booking.guests (organization_id, phone_e164) WHERE merged_into_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_booking_guests_email ON booking.guests (organization_id, email) WHERE merged_into_id IS NULL AND email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_booking_guests_last_visit ON booking.guests (organization_id, last_visit_at DESC NULLS LAST) WHERE merged_into_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_booking_guests_user ON booking.guests (user_id) WHERE user_id IS NOT NULL;
-- 統合された顧客を、統合先から引く（顧客の詳細・来店履歴）
CREATE INDEX IF NOT EXISTS idx_booking_guests_merged_into ON booking.guests (merged_into_id) WHERE merged_into_id IS NOT NULL;

-- ==============================================================================
-- 6. 予約
-- ==============================================================================
-- 店が作る予約の入口（チラシ・SNS のプロフィールごとの URL）。どこから来たかを分けて数える
CREATE TABLE IF NOT EXISTS booking.entry_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  code        text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9]{4,20}$'),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  course_id   uuid NULL REFERENCES booking.courses(id) ON DELETE SET NULL,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_entry_links_store ON booking.entry_links (store_id);

-- 予約のときに店が聞くこと。答えは reservations.answers に入る
CREATE TABLE IF NOT EXISTS booking.guest_questions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  label        text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 100),
  kind         text NOT NULL CHECK (kind IN ('text', 'select', 'multi_select', 'yes_no')),
  options      jsonb NOT NULL DEFAULT '[]'::jsonb,
  translations jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_required  boolean NOT NULL DEFAULT false,
  sort_order   integer NOT NULL DEFAULT 0,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_guest_questions_store ON booking.guest_questions (store_id, sort_order) WHERE is_active;

CREATE TABLE IF NOT EXISTS booking.reservations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id          uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  -- 電話で言える短い番号
  code              text NOT NULL,
  status            text NOT NULL CHECK (status IN ('hold', 'requested', 'confirmed', 'seated', 'paid', 'left', 'cancelled', 'no_show', 'deleted')),
  party_size        integer NOT NULL CHECK (party_size BETWEEN 1 AND 1000),
  child_count       integer NOT NULL DEFAULT 0 CHECK (child_count >= 0),
  start_at          timestamptz NOT NULL,
  end_at            timestamptz NOT NULL,
  -- 営業日（深夜 1 時の予約は前日）。一覧・締め・集計はこの日付で引く
  service_date      date NOT NULL,
  service_period_id uuid NULL REFERENCES booking.service_periods(id) ON DELETE SET NULL,
  -- どこから入ったか
  source            text NOT NULL CHECK (source IN ('phone', 'walk_in', 'store_page', 'store_site', 'ai_chat', 'ai_voice', 'site_controller', 'pos', 'staff', 'import')),
  source_media      text NULL,
  -- どの投稿を見て予約したか。後から足すと、それまでの予約は投稿に結び付けられない
  source_dish_media_id uuid NULL REFERENCES dish_media(id) ON DELETE SET NULL,
  external_id       text NULL,
  -- 店が作った経路の URL（チラシ・SNS のプロフィールなど）から来たとき
  entry_link_id     uuid NULL REFERENCES booking.entry_links(id) ON DELETE SET NULL,
  -- 満席の案内で系列店から回ってきたとき、元の店
  referred_from_store_id uuid NULL REFERENCES business.stores(id) ON DELETE SET NULL,
  -- 客。氏名・電話は «この予約で名乗ったもの» をここにも持つ（顧客を直しても当時の記録は変えない）
  guest_id          uuid NULL REFERENCES booking.guests(id) ON DELETE SET NULL,
  guest_name        text NULL,
  guest_phone_e164  text NULL,
  guest_email       extensions.citext NULL,
  guest_language    text NOT NULL DEFAULT 'ja',
  guest_request     text NULL CHECK (guest_request IS NULL OR char_length(guest_request) <= 2000),
  allergies         text[] NOT NULL DEFAULT '{}',
  occasion          text NULL CHECK (occasion IS NULL OR char_length(occasion) <= 100),
  staff_note        text NULL CHECK (staff_note IS NULL OR char_length(staff_note) <= 2000),
  tags              text[] NOT NULL DEFAULT '{}',
  -- 店が決めた質問への答え {"<question_id>": 値}
  answers           jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 確認が必要なことを示すフラグ（短い時間に多数・連絡先が客の本文にある など）
  risk_flags        text[] NOT NULL DEFAULT '{}',
  -- 貸切。ほかの予約を同じ時間に入れない
  is_private_hire   boolean NOT NULL DEFAULT false,
  -- 席の希望と固定。固定した予約は自動配席が動かさない
  seat_type_id      uuid NULL REFERENCES booking.seat_types(id) ON DELETE SET NULL,
  lock_kind         text NOT NULL DEFAULT 'none' CHECK (lock_kind IN ('none', 'seat_type', 'table')),
  lock_reason       text NULL CHECK (lock_reason IS NULL OR lock_reason IN ('requested', 'moved_by_staff', 'near_start', 'frozen', 'seated')),
  -- 受付は済んだが、まだ卓に並んでいない
  is_unassigned     boolean NOT NULL DEFAULT true,
  -- 期限つきの仮押さえ（hold / 事前決済の待ち）
  hold_expires_at   timestamptz NULL,
  -- 店の返事を待つ予約の期限。過ぎたら自動でお断りを送る
  request_expires_at timestamptz NULL,
  -- 上限を超えて受けたときの理由（店の人だけが超えられる）
  override_reason   text NULL CHECK (override_reason IS NULL OR char_length(override_reason) <= 200),
  -- 客から «遅れる» と連絡があった分数
  late_minutes      integer NULL CHECK (late_minutes IS NULL OR late_minutes BETWEEN 1 AND 480),
  -- 進み。confirmed_at は店が受けた最初の時刻（自動の確定・飛び込みも入る）。取り消しても残す。
  -- status = 'cancelled' で NULL なら «お断り・確定の前の取りやめ»、あれば «確定のあとの取消»
  confirmed_at      timestamptz NULL,
  guest_confirmed_at timestamptz NULL,
  arrived_at        timestamptz NULL,
  seated_at         timestamptz NULL,
  paid_at           timestamptz NULL,
  left_at           timestamptz NULL,
  cancelled_at      timestamptz NULL,
  cancelled_by      text NULL CHECK (cancelled_by IS NULL OR cancelled_by IN ('guest', 'store', 'media', 'system')),
  cancel_reason     text NULL CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  bill_amount       bigint NULL CHECK (bill_amount IS NULL OR bill_amount >= 0),
  bill_currency     char(3) NOT NULL DEFAULT 'JPY',
  -- 事前決済・デポジットの状態（明細は payments 側）
  payment_status    text NOT NULL DEFAULT 'none' CHECK (payment_status IN (
                      'none', 'pending', 'card_saved', 'authorized', 'captured', 'partially_refunded', 'refunded',
                      'fee_pending', 'fee_paid', 'fee_failed', 'waived', 'released', 'failed')),
  is_disputed       boolean NOT NULL DEFAULT false,
  -- 客が自分の予約を開くためのリンクのトークン（ハッシュ）
  manage_token_hash text NULL,
  -- 二重に作らないための鍵（同じ申込みが 2 回届いても 1 件）
  idempotency_key   text NULL,
  taken_by_staff_id uuid NULL REFERENCES business.staff(id) ON DELETE SET NULL,
  created_by_kind   text NOT NULL DEFAULT 'member' CHECK (created_by_kind IN ('guest', 'member', 'staff', 'store_ai', 'guest_ai', 'voice_ai', 'media', 'pos', 'auto_assign', 'operator', 'system')),
  created_by_id     uuid NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  lock_no           integer NOT NULL DEFAULT 0,
  CONSTRAINT booking_reservations_range_check CHECK (start_at < end_at),
  CONSTRAINT booking_reservations_child_check CHECK (child_count <= party_size)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_reservations_code ON booking.reservations (store_id, code);
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_reservations_idempotency ON booking.reservations (store_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_reservations_external ON booking.reservations (store_id, source, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_reservations_manage_token ON booking.reservations (manage_token_hash) WHERE manage_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_booking_reservations_day ON booking.reservations (store_id, service_date, start_at);
CREATE INDEX IF NOT EXISTS idx_booking_reservations_active_range ON booking.reservations (store_id, start_at, end_at)
  WHERE status IN ('hold', 'requested', 'confirmed', 'seated', 'paid');
CREATE INDEX IF NOT EXISTS idx_booking_reservations_guest ON booking.reservations (guest_id, start_at DESC) WHERE guest_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_booking_reservations_hold ON booking.reservations (hold_expires_at) WHERE status = 'hold';
-- 利用者本人の予約の一覧（一般向けアプリ）
CREATE INDEX IF NOT EXISTS idx_booking_reservations_created_by ON booking.reservations (created_by_id, start_at DESC) WHERE created_by_id IS NOT NULL;

-- どの卓に、いつからいつまで
CREATE TABLE IF NOT EXISTS booking.reservation_tables (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id  uuid NOT NULL REFERENCES booking.reservations(id) ON DELETE CASCADE,
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  table_id        uuid NOT NULL REFERENCES booking.tables(id) ON DELETE RESTRICT,
  start_at        timestamptz NOT NULL,
  end_at          timestamptz NOT NULL,
  -- 取消・退店・相席の卓・店が分かって重ねた分は、重なりの検査から外す
  is_blocking     boolean NOT NULL DEFAULT true,
  allow_overlap   boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_reservation_tables_range_check CHECK (start_at < end_at),
  CONSTRAINT uq_booking_reservation_tables UNIQUE (reservation_id, table_id),
  -- 組み直しは 1 つのトランザクションで複数の卓を動かすので、途中の重なりで落とさないために DEFERRABLE。
  -- 書く側は SET CONSTRAINTS ... DEFERRED で書き、**確定の前に IMMEDIATE へ戻してその場で確かめる**
  -- （COMMIT まで遅らせると、どの予約がぶつかったか分からないまま全部が巻き戻る）
  CONSTRAINT ex_booking_reservation_tables_overlap
    EXCLUDE USING gist (table_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&)
    WHERE (is_blocking AND NOT allow_overlap) DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS idx_booking_reservation_tables_store ON booking.reservation_tables (store_id, start_at, end_at);

CREATE TABLE IF NOT EXISTS booking.reservation_courses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id  uuid NOT NULL REFERENCES booking.reservations(id) ON DELETE CASCADE,
  course_id       uuid NULL REFERENCES booking.courses(id) ON DELETE SET NULL,
  name            text NOT NULL,
  quantity        integer NOT NULL CHECK (quantity >= 1),
  unit_amount     bigint NULL,
  currency        char(3) NOT NULL DEFAULT 'JPY',
  note            text NULL,
  -- 予約した時点のコースの説明文の写し。コースを変更・削除しても、過去の予約の表示を変えないため
  content         text NULL CHECK (content IS NULL OR char_length(content) <= 2000)
);
CREATE INDEX IF NOT EXISTS idx_booking_reservation_courses ON booking.reservation_courses (reservation_id);

-- 台帳の履歴（誰が・いつ・何を）。AI・POS・サイトの変更も同じ列に残る。
-- 予約のほか、卓のブロック・順番待ち・担当の割り当ても残す（まとめて元に戻すときに全部要る）
CREATE TABLE IF NOT EXISTS booking.reservation_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  reservation_id  uuid NULL REFERENCES booking.reservations(id) ON DELETE CASCADE,
  -- 何の行か。change_log の合図と違い、締め（service_day）と担当（staff_section）を分ける。元に戻すときに要る
  entity          text NOT NULL DEFAULT 'reservation' CHECK (entity IN ('reservation', 'table_block', 'waitlist', 'service_day', 'staff_section', 'inbox', 'settings')),
  -- 予約以外の行の ID
  entity_id       uuid NULL,
  kind            text NOT NULL,
  actor_kind      text NOT NULL CHECK (actor_kind IN ('guest', 'member', 'staff', 'store_ai', 'guest_ai', 'voice_ai', 'media', 'pos', 'auto_assign', 'operator', 'system')),
  actor_id        uuid NULL,
  actor_name      text NULL,
  -- 共用のタブレットから操作したとき、その端末
  device_id       uuid NULL REFERENCES business.devices(id) ON DELETE SET NULL,
  -- 1 回の操作で動いた分のまとまり。まとめて元に戻すときの単位
  batch_id        uuid NULL,
  changes         jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_reservation_events_target_check
    CHECK (CASE WHEN entity = 'reservation' THEN reservation_id IS NOT NULL ELSE entity_id IS NOT NULL END)
);
CREATE INDEX IF NOT EXISTS idx_booking_reservation_events ON booking.reservation_events (reservation_id, id);
CREATE INDEX IF NOT EXISTS idx_booking_reservation_events_batch ON booking.reservation_events (store_id, batch_id) WHERE batch_id IS NOT NULL;
CREATE OR REPLACE FUNCTION booking.only_drop_changes() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (OLD.changes @> NEW.changes) THEN
    RAISE EXCEPTION 'reservation_events is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS booking_reservation_events_only_drop ON booking.reservation_events;
CREATE TRIGGER booking_reservation_events_only_drop BEFORE UPDATE ON booking.reservation_events
  FOR EACH ROW EXECUTE FUNCTION booking.only_drop_changes();

-- ==============================================================================
-- 7. 配席と締め
-- ==============================================================================
-- 営業日ごとの締めの状態
CREATE TABLE IF NOT EXISTS booking.service_days (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  service_date   date NOT NULL,
  state          text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'awaiting_confirm', 'frozen', 'closed')),
  frozen_at      timestamptz NULL,
  frozen_by      uuid NULL,
  -- 前回確かめたときの配置。変更点（差分）はこれとの比較で出す
  reviewed_snapshot jsonb NULL,
  reviewed_at    timestamptz NULL,
  reviewed_by    uuid NULL,
  closed_at      timestamptz NULL,
  report         jsonb NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_booking_service_days UNIQUE (store_id, service_date)
);

CREATE TABLE IF NOT EXISTS booking.assignment_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  service_date  date NOT NULL,
  trigger       text NOT NULL,
  engine        text NOT NULL,
  status        text NOT NULL CHECK (status IN ('running', 'applied', 'no_change', 'stale', 'failed')),
  based_on_seq  bigint NOT NULL,
  moved_count   integer NOT NULL DEFAULT 0,
  unassigned_count integer NOT NULL DEFAULT 0,
  duration_ms   integer NULL,
  diff          jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_assignment_runs ON booking.assignment_runs (store_id, service_date, created_at DESC);

-- ==============================================================================
-- 8. 店の中のやり取り
-- ==============================================================================
CREATE TABLE IF NOT EXISTS booking.inbox_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('new', 'changed', 'cancelled', 'request', 'duplicate', 'pos_match', 'delivery_failed', 'overlap', 'voice', 'freeze_confirm', 'payment', 'offline_conflict', 'risk', 'waitlist', 'unattended', 'web_guard',
                    'correction', 'ai_proposal')),
  reservation_id  uuid NULL REFERENCES booking.reservations(id) ON DELETE CASCADE,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  -- 決めた担当
  assignee_staff_id uuid NULL REFERENCES business.staff(id) ON DELETE SET NULL,
  handled_by      uuid NULL,
  handled_name    text NULL,
  handled_at      timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_inbox_open ON booking.inbox_items (store_id, created_at DESC) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS booking.handover_notes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  service_date  date NOT NULL,
  -- この日まで出し続ける。NULL は service_date の 1 日だけ
  show_until    date NULL,
  -- 昼だけ・夜だけの申し送り。NULL は 1 日じゅう
  service_period_id uuid NULL REFERENCES booking.service_periods(id) ON DELETE SET NULL,
  body          text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  is_pinned     boolean NOT NULL DEFAULT false,
  author_name   text NULL,
  created_by    uuid NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_handover_notes_range_check CHECK (show_until IS NULL OR service_date <= show_until)
);
CREATE INDEX IF NOT EXISTS idx_booking_handover_notes ON booking.handover_notes (store_id, service_date);
-- だれが読んだか。reader_id は所属かスタッフの ID
CREATE TABLE IF NOT EXISTS booking.handover_note_reads (
  note_id      uuid NOT NULL REFERENCES booking.handover_notes(id) ON DELETE CASCADE,
  reader_id    uuid NOT NULL,
  reader_name  text NOT NULL,
  read_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (note_id, reader_id)
);

-- キャンセル待ち（日時の希望）と、店頭の順番待ち
CREATE TABLE IF NOT EXISTS booking.waitlist (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('cancellation', 'walk_in')),
  service_date    date NOT NULL,
  party_size      integer NOT NULL CHECK (party_size >= 1),
  desired_from    timestamptz NULL,
  desired_to      timestamptz NULL,
  guest_id        uuid NULL REFERENCES booking.guests(id) ON DELETE SET NULL,
  guest_name      text NOT NULL,
  guest_phone_e164 text NULL,
  guest_email     extensions.citext NULL,
  guest_language  text NOT NULL DEFAULT 'ja',
  seat_type_id    uuid NULL REFERENCES booking.seat_types(id) ON DELETE SET NULL,
  course_id       uuid NULL REFERENCES booking.courses(id) ON DELETE SET NULL,
  ticket_no       integer NULL,
  -- 会員登録なしで自分の順番を見るためのリンクのトークン（ハッシュ）
  token_hash      text NULL UNIQUE,
  status          text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'notified', 'seated', 'booked', 'left', 'expired')),
  notified_at     timestamptz NULL,
  -- 空いたことを通知したあと、この時刻まで席を取り置く
  offer_expires_at timestamptz NULL,
  reservation_id  uuid NULL REFERENCES booking.reservations(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_waitlist ON booking.waitlist (store_id, service_date, created_at) WHERE status IN ('waiting', 'notified');

-- ==============================================================================
-- 9. 客への通知
-- ==============================================================================
-- 断った予約。日・人数・時刻・入口・理由だけを残す（客の情報は持たない）。
-- 後から貯め直せないので、最初の日から記録する
CREATE TABLE IF NOT EXISTS booking.declined_requests (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id       uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  service_date   date NOT NULL,
  start_minute   integer NULL,
  party_size     integer NOT NULL,
  source         text NOT NULL,
  reason         text NOT NULL,
  -- 代わりに案内した時刻や系列店と、それで決まったか
  offered        jsonb NOT NULL DEFAULT '[]'::jsonb,
  recovered_reservation_id uuid NULL REFERENCES booking.reservations(id) ON DELETE SET NULL,
  -- #2303 スタッフが記録したお断りの、対応 1 件の ID。予約の登録画面が新しい予約に付ける ID と同じ値で、
  -- 同じ対応を 2 回数えないためと、記録の取り消しに使う。ネット予約などの自動の記録は NULL
  request_id     uuid NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE booking.declined_requests ADD COLUMN IF NOT EXISTS request_id uuid NULL;
CREATE INDEX IF NOT EXISTS idx_booking_declined_requests_store ON booking.declined_requests (store_id, service_date);
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_declined_requests_request
  ON booking.declined_requests (store_id, request_id) WHERE request_id IS NOT NULL;

-- 担当の卓。フロアの色分けと、だれが見るかに使う
CREATE TABLE IF NOT EXISTS booking.staff_sections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id          uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  service_date      date NOT NULL,
  service_period_id uuid NULL REFERENCES booking.service_periods(id) ON DELETE CASCADE,
  staff_id          uuid NOT NULL REFERENCES business.staff(id) ON DELETE CASCADE,
  table_ids         uuid[] NOT NULL DEFAULT '{}',
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_staff_sections_day ON booking.staff_sections (store_id, service_date);

-- 客が同意した記録（個人情報の扱い・お知らせの受け取り・取消の規定）
CREATE TABLE IF NOT EXISTS booking.guest_consents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  guest_id        uuid NULL REFERENCES booking.guests(id) ON DELETE CASCADE,
  reservation_id  uuid NULL REFERENCES booking.reservations(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('privacy', 'marketing', 'cancel_policy', 'voice_recording')),
  version         text NOT NULL,
  text_sha256     text NULL,
  is_granted      boolean NOT NULL,
  channel         text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_guest_consents_guest ON booking.guest_consents (guest_id, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS booking.message_templates (
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('confirmed', 'requested', 'changed', 'cancelled', 'reminder', 'request_declined', 'waitlist_open', 'walk_in_ready', 'closure', 'payment_request', 'fee_charged', 'thanks')),
  channel     text NOT NULL CHECK (channel IN ('email', 'sms')),
  language    text NOT NULL DEFAULT 'ja',
  is_enabled  boolean NOT NULL DEFAULT true,
  subject     text NULL CHECK (subject IS NULL OR char_length(subject) <= 200),
  body        text NULL CHECK (body IS NULL OR char_length(body) <= 4000),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, kind, channel, language)
);

CREATE TABLE IF NOT EXISTS booking.messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  reservation_id  uuid NULL REFERENCES booking.reservations(id) ON DELETE CASCADE,
  waitlist_id     uuid NULL REFERENCES booking.waitlist(id) ON DELETE CASCADE,
  -- 休業の一斉連絡など、まとめて送った分
  batch_id        uuid NULL,
  kind            text NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('email', 'sms')),
  language        text NOT NULL DEFAULT 'ja',
  -- 宛先は伏せて残す（下 4 桁・先頭 1 文字）。元の宛先は予約から引く
  recipient_masked text NULL,
  -- 送った文の写し。文面はあとから変わるので、作り直しでは «何を送ったか» を示せない。
  -- ⚠️ 本文のリンクのトークンは伏せて入れる（ハッシュだけを持つ意味が無くなる）
  subject         text NULL,
  body            text NULL,
  -- 同じ通知を 2 度送らない鍵（種類 + 予約 + 版 + 送り方）。前日の確認の定期処理が 2 回走っても 1 通にする
  dedupe_key      text NULL UNIQUE,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'bounced', 'failed', 'skipped')),
  provider_id     text NULL,
  error_code      text NULL,
  -- 送信にかかった費用（最小通貨単位の 1/1000）。送る会社の請求の通貨のまま持ち、通貨の違うものを足さない
  cost_milli      bigint NULL CHECK (cost_milli >= 0),
  cost_currency   char(3) NULL,
  sent_at         timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_messages_cost_check CHECK ((cost_milli IS NULL) = (cost_currency IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_booking_messages_reservation ON booking.messages (reservation_id, created_at);
-- 店舗ごとの送信履歴
CREATE INDEX IF NOT EXISTS idx_booking_messages_store ON booking.messages (store_id, created_at DESC);

-- ==============================================================================
-- 10. 外部連携（サイトコントローラー・POS）
-- ==============================================================================
-- 【設計】接続先ごとのテーブルや分岐を作らない。相手の違いは adapter（コード）と mapping（データ）で吸収する。
-- つなぐ相手（会社）ごとの設定。相手の違いはここの値で持ち、コードに相手の名前で分岐を書かない
CREATE TABLE IF NOT EXISTS booking.partner_apps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9-]{2,40}$'),
  display_name    text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('site_controller', 'pos')),
  webhook_url     text NULL,
  -- 埋め込みを許すサイト
  embed_origins   text[] NOT NULL DEFAULT '{}',
  -- 署名の秘密は入れない（Secret Manager の名前だけ）
  secret_name     text NULL,
  defaults        jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_listed       boolean NOT NULL DEFAULT false,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS booking.channel_connections (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('site_controller', 'pos')),
  adapter       text NOT NULL,
  partner_app_id uuid NULL REFERENCES booking.partner_apps(id) ON DELETE RESTRICT,
  mode          text NOT NULL DEFAULT 'mock' CHECK (mode IN ('mock', 'live')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'error', 'disconnected')),
  -- 秘密の値は入れない（Secret Manager の名前だけを持つ）
  config        jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_success_at timestamptz NULL,
  last_error_at timestamptz NULL,
  last_error    text NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- 種類ごとに 1 つ。切った接続の行は履歴として残るので、つなぎ直しを妨げない
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_channel_connections_active
  ON booking.channel_connections (store_id, kind) WHERE status <> 'disconnected';

-- 鍵がどの接続のものか。鍵の入れ替え中は 1 つの接続に 2 本ある
CREATE TABLE IF NOT EXISTS booking.connection_keys (
  api_key_id     uuid PRIMARY KEY REFERENCES business.api_keys(id) ON DELETE CASCADE,
  connection_id  uuid NOT NULL REFERENCES booking.channel_connections(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_booking_connection_keys_connection ON booking.connection_keys (connection_id);

CREATE TABLE IF NOT EXISTS booking.channel_mappings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id  uuid NOT NULL REFERENCES booking.channel_connections(id) ON DELETE CASCADE,
  -- menu_item は、POS の商品と品目の対応
  kind           text NOT NULL CHECK (kind IN ('table', 'seat_type', 'course', 'media', 'menu_item')),
  external_id    text NOT NULL,
  external_name  text NULL,
  internal_id    uuid NULL,
  -- 自動で当てた対応は一覧を送り直すと更新してよい。人が選んだものは消さない
  mapped_by      text NOT NULL DEFAULT 'auto' CHECK (mapped_by IN ('auto', 'manual')),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_booking_channel_mappings UNIQUE (connection_id, kind, external_id)
);

-- 届いたものの控え。event_id で 2 度目を捨てる
CREATE TABLE IF NOT EXISTS booking.inbound_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id  uuid NOT NULL REFERENCES booking.channel_connections(id) ON DELETE CASCADE,
  event_id       text NOT NULL,
  topic          text NOT NULL,
  payload        jsonb NOT NULL,
  status         text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  error          text NULL,
  received_at    timestamptz NOT NULL DEFAULT now(),
  processed_at   timestamptz NULL,
  CONSTRAINT uq_booking_inbound_events UNIQUE (connection_id, event_id)
);
-- 同じ予約の新旧の版を、外部の予約番号で照合する
CREATE INDEX IF NOT EXISTS idx_booking_inbound_events_external ON booking.inbound_events (connection_id, (payload->>'externalId'));

-- 送るもの。予約の書き込みと同じトランザクションで積む
CREATE TABLE IF NOT EXISTS booking.outbox (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  connection_id   uuid NULL REFERENCES booking.channel_connections(id) ON DELETE CASCADE,
  topic           text NOT NULL,
  -- 同じ対象の古い送信を、新しい送信で置き換えるための鍵（在庫は最新だけ送ればよい）
  coalesce_key    text NULL,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'superseded')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status_code integer NULL,
  last_error      text NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz NULL
);
CREATE INDEX IF NOT EXISTS idx_booking_outbox_pending ON booking.outbox (next_attempt_at) WHERE status IN ('pending', 'sending');
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_outbox_coalesce ON booking.outbox (store_id, topic, coalesce_key) WHERE status = 'pending' AND coalesce_key IS NOT NULL;

-- POS の伝票（席・人数・会計）の写し。注文の中身は持たない
CREATE TABLE IF NOT EXISTS booking.pos_tickets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  connection_id   uuid NOT NULL REFERENCES booking.channel_connections(id) ON DELETE CASCADE,
  external_id     text NOT NULL,
  reservation_id  uuid NULL REFERENCES booking.reservations(id) ON DELETE SET NULL,
  match_status    text NOT NULL DEFAULT 'unmatched' CHECK (match_status IN ('unmatched', 'auto', 'manual', 'walk_in', 'needs_review')),
  table_ids       uuid[] NOT NULL DEFAULT '{}',
  party_size      integer NULL,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'closed', 'void')),
  -- 届いた姿の通し番号と中身の控え。古い通知を捨て、«POS が前回から変えた項目» だけを当てる
  last_sequence   bigint NOT NULL DEFAULT 0,
  last_hash       text NULL,
  last_state      jsonb NOT NULL DEFAULT '{}'::jsonb,
  opened_at       timestamptz NOT NULL,
  paid_at         timestamptz NULL,
  closed_at       timestamptz NULL,
  checks          jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_amount    bigint NULL,
  currency        char(3) NOT NULL DEFAULT 'JPY',
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_booking_pos_tickets UNIQUE (connection_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_booking_pos_tickets_open ON booking.pos_tickets (store_id, opened_at DESC);

-- POS の画面の中に台帳を出すときの «1 回だけ使える起動用トークン»
CREATE TABLE IF NOT EXISTS booking.embed_launches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES booking.channel_connections(id) ON DELETE CASCADE,
  api_key_id    uuid NOT NULL REFERENCES business.api_keys(id) ON DELETE CASCADE,
  role          text NOT NULL DEFAULT 'staff' CHECK (role IN ('manager', 'staff', 'viewer')),
  token_hash    text NOT NULL UNIQUE,
  view          text NOT NULL,
  context       jsonb NOT NULL DEFAULT '{}'::jsonb,
  staff_name    text NULL,
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz NULL,
  -- 開いたあとの短いセッション。途中で止められるように行を残す
  session_hash  text NULL UNIQUE,
  session_expires_at timestamptz NULL,
  revoked_at    timestamptz NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- 他社の台帳・表計算からの取り込み
CREATE TABLE IF NOT EXISTS booking.import_jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('guests', 'reservations', 'menus', 'hours')),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'previewed', 'running', 'done', 'failed', 'reverted')),
  file_name     text NULL,
  -- 元のファイル（非公開バケットのパス）と、それを消す日。取り消せる期限でもある。客の情報が入るので残し続けず、
  -- この日に decisions と、import_rows の record / applied / previous も空にする
  file_path     text NULL,
  expires_at    timestamptz NULL,
  column_map    jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 店が下見で直したセルと、聞かれたことへの答え（同じ人か・税込か など）。流すときに同じ計画を作り直す材料
  decisions     jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz NULL
);
CREATE INDEX IF NOT EXISTS idx_booking_import_jobs ON booking.import_jobs (store_id, created_at DESC);
-- 1 行ずつの結果。取り消しと «直して上げ直す» ために持つ
CREATE TABLE IF NOT EXISTS booking.import_rows (
  job_id       uuid NOT NULL REFERENCES booking.import_jobs(id) ON DELETE CASCADE,
  row_no       integer NOT NULL CHECK (row_no >= 1),
  -- 次に同じファイルを上げ直したとき、前の行と突き合わせる鍵
  row_key      text NULL,
  -- merged: 同じファイルの前の行（merged_into_row_no）と 1 つにまとめた
  outcome      text NOT NULL CHECK (outcome IN ('created', 'updated', 'unchanged', 'merged', 'skipped', 'error')),
  merged_into_row_no integer NULL,
  skip_reason  text NULL,
  -- 問題の種類と列。値そのものは入れない
  issues       jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- 作った・直した・同じだった行の ID
  target_id    uuid NULL,
  -- ファイルに書いてあった値。上げ直したとき «ファイルで変わった所» だけを直すために比べる
  record       jsonb NULL,
  -- 書いた値（created は全部、updated は変えた項目だけ）と、その前の値。取り消しは «いまの値 = applied» の
  -- 項目だけを previous へ戻す。集計の処理でも行は更新されるので、lock_no では «人が直した» を見分けられない
  applied      jsonb NULL,
  previous     jsonb NULL,
  reverted_at  timestamptz NULL,
  PRIMARY KEY (job_id, row_no),
  CONSTRAINT booking_import_rows_outcome_check CHECK (
    (outcome IN ('created', 'updated', 'unchanged')) = (target_id IS NOT NULL)
    AND (outcome = 'merged') = (merged_into_row_no IS NOT NULL)
    AND (outcome = 'skipped') = (skip_reason IS NOT NULL))
);
-- 客の情報を消すとき、その客の控えも引く
CREATE INDEX IF NOT EXISTS idx_booking_import_rows_target ON booking.import_rows (target_id) WHERE target_id IS NOT NULL;

COMMENT ON SCHEMA booking IS '予約台帳: 受付の規則・卓・客・予約・配席・締め・受信箱・外部連携。客の個人情報を含む';
COMMENT ON TABLE booking.store_sync IS '店ごとの変更番号。予約を変える処理は先にこの行を FOR UPDATE で取る（直列化と、抜けない seq）';
COMMENT ON TABLE booking.change_log IS '端末が «続き» を取りに来る列。中身は持たない';
COMMENT ON COLUMN booking.reservations.service_date IS '営業日。深夜の予約は前日に入る（store_settings.day_end_hour）';
COMMENT ON COLUMN booking.reservation_tables.allow_overlap IS '延長・相席など、店が分かって重ねたもの。二重に置く事故とは区別する';
COMMENT ON COLUMN booking.import_rows.record IS '⚠️ 個人情報。applied・previous も同じ。import_jobs.expires_at で空にする';
COMMENT ON COLUMN booking.guests.phone_e164 IS '⚠️ 個人情報。ログ・外部サービスへ出さない';

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'booking' LOOP
    EXECUTE format('ALTER TABLE booking.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA booking FROM PUBLIC;
GRANT USAGE ON SCHEMA booking TO app_api_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA booking TO app_api_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA booking TO app_api_rw;
-- 追記だけの表。直すときは打ち消しの行を足す
REVOKE UPDATE, DELETE ON booking.reservation_events FROM app_api_rw;
-- 例外は 1 つ: 客が «消して» と求めたら、履歴に写った氏名・電話などの項目を落とす（足す・変えるはトリガーが断る）
GRANT UPDATE (changes) ON booking.reservation_events TO app_api_rw;
