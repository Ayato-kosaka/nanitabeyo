-- ==============================================================================
-- #2267 お客様への通知の実際の送信に必要な列と、短い URL の対応表を追加する
--
-- 【設計】
-- - 送信の結果は 2 回に分かれて届く。送信サービスが受け付けた時刻（sent_at）と、宛先への到達・不達が
--   分かった時刻（result_at）を別の列に持つ。到達の通知は、受け付けの記録より先に届くことがある。
-- - SMS の送信サービスには、同じ依頼の 2 回目を無視させる方法が無い。送信の直前に sending_at を記録し、
--   結果が分からないまま処理が中断した場合に、同じ SMS を 2 通送らないための根拠にする。
-- - 短い URL のコードは、ハッシュだけを保存する。予約・順番待ち・支払いの行にあるトークンの列は変更しない
--   （発行済みの長い URL を引き続き使えるようにするため）。
--
-- 【既存データへの影響】なし（列の追加は NULL で、状態の値は追加だけ）
--
-- 【ロールバック】
--   DROP TABLE IF EXISTS booking.guest_links;
--   ALTER TABLE booking.messages DROP COLUMN IF EXISTS sending_at, DROP COLUMN IF EXISTS result_at,
--     DROP COLUMN IF EXISTS segments;
--   -- 'complained' の行があれば 'delivered' に更新してから、以前の CHECK に戻す
-- ==============================================================================
ALTER TABLE booking.messages
  -- 送信サービスへの依頼を始めた時刻。依頼が拒否された場合は NULL に戻す
  ADD COLUMN IF NOT EXISTS sending_at timestamptz NULL,
  -- 到達・不達・苦情の発生時刻（送信サービスの記録による）
  ADD COLUMN IF NOT EXISTS result_at  timestamptz NULL,
  -- SMS の通数。送信時は当社の計算、送信サービスから実際の通数が届いた後はその値
  ADD COLUMN IF NOT EXISTS segments   integer NULL;
ALTER TABLE booking.messages
  DROP CONSTRAINT IF EXISTS messages_status_check,
  ADD CONSTRAINT messages_status_check CHECK (status IN
    ('queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped')),
  DROP CONSTRAINT IF EXISTS booking_messages_segments_check,
  ADD CONSTRAINT booking_messages_segments_check CHECK (segments >= 0);

CREATE TABLE IF NOT EXISTS booking.guest_links (
  -- コードの SHA-256。コードそのものは保存しない
  code_hash   text PRIMARY KEY,
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  -- m: 予約、w: 順番待ち・キャンセル待ち、p: 支払い
  kind        text NOT NULL CHECK (kind IN ('m', 'w', 'p')),
  -- 予約・順番待ち・支払いの ID。対象が削除された行は、開いても «見つからない» になる
  target_id   uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- コードは対象の ID から作るため、対象 1 件につき 1 行になる。(kind, target_id) を一意にしないのは、コードの作成に使う
-- 秘密の値を交換した後に、新しいコードの行を追加し、交換前に送信した URL も使えるようにするため
COMMENT ON TABLE booking.guest_links IS '通知に記載する短い URL と、その対象の対応';
ALTER TABLE booking.guest_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON booking.guest_links FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON booking.guest_links TO app_api_rw;
