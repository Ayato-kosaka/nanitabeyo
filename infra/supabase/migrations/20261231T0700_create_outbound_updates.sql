-- ==============================================================================
-- 20261231T0700_create_outbound_updates.sql
-- #2366 外部の予約サイトへ送った、店舗の変更の記録
-- ==============================================================================
-- 【理由】サイトの通知は、届いた店舗の変更を載せて戻る。お客様がサイトで変えた項目は、通知の直前にサイトが
--   持っていた内容と比べないと決められない。店舗の変更を、いつ・どの内容で届けたかの記録が要る。
--   サイトの一覧の「取り消し済み」も、店舗の取り消しが届いた結果か、お客様の取り消しかを、この記録で見分ける。
-- 【既存の表を使わない理由】
-- - booking.outbox: 1 行を何度も送り、次の変更が積まれると中身が置き換わる。1 回ごとの内容と時刻を残せない。
-- - booking.reservation_events: 予約の版 1 つに 1 件で、件数から版を数えている。版の変わらない送信を混ぜられない。
--
-- 【適用の順序】この表を使う API より先に適用する。
--   API は、通知の取り込みでこの表を読み、店舗の変更を送る前にこの表へ書く。表が無い間は、お客様の変更の通知が
--   500 になり、店舗の変更（取り消しを含む）がサイトへ送られない。通知と送信は待ち行列に残り、適用の後に反映されるが、
--   やり直しは 10 回までで止まる。
--
-- 【既存データへの影響】なし（新しい表）。適用の前に送った変更は記録が無く、適用前と同じ判定になる。
--
-- 【ロールバック】この表を読むコードを、先に前の版へ戻す。
--   DROP TABLE IF EXISTS booking.outbound_updates;
-- ==============================================================================

-- ロックを待つ時間の上限。理由は 20261231T0000 と同じ。停止した場合は、このファイルをもう一度流す
SET lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS booking.outbound_updates (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id  uuid NOT NULL REFERENCES booking.channel_connections(id) ON DELETE CASCADE,
  external_id    text NOT NULL,
  -- 送った内容の、予約の版（reservations.lock_no）。サイトは古い版を捨てる
  version        integer NOT NULL,
  -- 送った時点の reservations.status
  status         text NOT NULL,
  start_at       timestamptz NOT NULL,
  party_size     integer NOT NULL,
  -- 受信した通知の時刻（inbound_events.received_at）と比べる。どちらも DB の時計で記録する
  sent_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- NULL は、送信中か、届いたかどうか分からないもの。届かなかったと分かったものは、行を残さない
  delivered_at   timestamptz NULL
);

ALTER TABLE booking.outbound_updates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON booking.outbound_updates FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON booking.outbound_updates TO app_api_rw;
GRANT USAGE, SELECT ON SEQUENCE booking.outbound_updates_id_seq TO app_api_rw;

CREATE INDEX IF NOT EXISTS idx_booking_outbound_updates_external ON booking.outbound_updates (connection_id, external_id);

COMMENT ON TABLE booking.outbound_updates IS '外部の予約サイトへ送った、店舗の変更 1 回分の内容と、届いた時刻。サイトの側の変更が、お客様によるものかを見分ける';

RESET lock_timeout;
