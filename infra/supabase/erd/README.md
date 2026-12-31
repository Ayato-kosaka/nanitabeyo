<!-- 自動生成。手で編集しない。原本（dictionary/・areas.json）を修正し、`pnpm db:erd` で更新する -->

# ER 図（データベースの構造）

「なに食べよ」のデータベースの表と、表の間の関係を示す。設計・開発の担当と、データの構造を確認する人が対象である。

## 見方

- 図は領域ごとに分けている。図には主な列だけを示し、`PK` は主キー、`FK` はほかの表への参照を表す。
- 線の端は、縦線 2 本が 1 件、丸と縦線が 0 または 1 件、丸と三つ又が 0 件以上を表す。線の文字は、参照に使う列である。
- 列を示していない表は、ほかの図で定義する表である。
- すべての列・説明・理由・制約は、`pnpm db:erd` で出力する HTML で確認する。表を選択すると詳細を表示する。

## 更新の方法

1. migration を追加・変更した PR で、[dictionary/](dictionary) に表と列の日本語名・説明・理由・個人情報の有無を書く。新しい表は [areas.json](areas.json) の図に加える。
2. `pnpm db:erd` を実行する。この文書と、`infra/supabase/erd/dist/erd.html` を更新する。
3. `pnpm db:erd:check` で、説明の不足と更新の漏れが無いことを確認する。PR の検査でも実行する。

個人情報の有無（`personalData`）は、個人の氏名・連絡先・自由記述・住所や位置・端末やネットワークの識別子を持つ表と、利用者またはお客様を識別する ID とその人の行動・選択（表示、視聴、いいね、投票、通知の設定など）を同じ行に持つ表を `true` とする。店舗が公開する情報、設定の説明文、担当者の ID だけの表は `false` とする。

定義は、migration を適用した PostgreSQL から読む。手元に PostgreSQL 16（contrib を含む）が必要である。同じ機械で起動済みのサーバーを使う場合は、`PGHOST`・`PGPORT`・`PGUSER` を指定する。

## 差分の出し方

```bash
pnpm db:erd --base origin/main                  # main と、作業中のファイルの差分
pnpm db:erd --base <コミット> --head <コミット>   # 2 つの時点の差分
```

`infra/supabase/erd/dist/erd-diff.html` に、新規の表・追加した列・変更・廃止を色と記号で示す。1 つのファイルで完結するため、そのまま共有できる。

## 領域の一覧

- [予約台帳](#領域-予約台帳)（44 表）: 予約の受付、配席、顧客、通知、外部サイトとの連携
- [応援と報酬](#領域-応援と報酬)（18 表）: 投稿の募集、投稿者への報酬、振込、クーポン、効果の集計
- [事業者・店舗・権限](#領域-事業者店舗権限)（40 表）: 契約の主体、店舗、従業員、ログイン、権限、監査の記録
- [メニュー・店舗ページ](#領域-メニュー店舗ページ)（17 表）: 一般向けアプリに表示する料理・写真・店舗の情報
- [料理・投稿](#領域-料理投稿)（17 表）: 料理カテゴリー、店舗ごとの料理、写真・動画、レビュー、投票
- [利用者・通知](#領域-利用者通知)（10 表）: 一般向けアプリの利用者、反応、通報、通知、共有
- [決済・利用料](#領域-決済利用料)（18 表）: 予約の事前決済と、店舗へ請求する利用料
- [電話の自動応対](#領域-電話の自動応対)（7 表）: 電話の受付、会話の記録、予約の登録（提供準備中）
- [運用の設定](#領域-運用の設定)（12 表）: アプリの設定値、運営担当者の権限、動作の記録

## 領域: 予約台帳

予約の受付、配席、顧客、通知、外部サイトとの連携。

### 予約の中核

1 件の予約に、顧客・卓・コースを対応させ、変更の履歴を残す。

```mermaid
erDiagram
  booking_reservations["予約（booking.reservations）"] {
    uuid id PK "予約 ID"
    uuid store_id FK "店舗 ID"
    uuid service_period_id FK "営業枠 ID"
    uuid source_dish_media_id FK "閲覧した投稿 ID"
    uuid entry_link_id FK "予約用リンク ID"
    uuid referred_from_store_id FK "紹介元の店舗 ID"
    text code "予約番号"
  }
  booking_reservation_tables["予約の卓割り当て（booking.reservation_tables）"] {
    uuid id PK "卓割り当て ID"
    uuid reservation_id FK "予約 ID"
    uuid store_id FK "店舗 ID"
    uuid table_id FK "卓 ID"
    timestamptz start_at "使用開始日時"
    timestamptz end_at "使用終了日時"
    boolean is_blocking "卓の占有フラグ"
  }
  booking_reservation_courses["予約のコース（booking.reservation_courses）"] {
    uuid id PK "予約コース ID"
    uuid reservation_id FK "予約 ID"
    uuid course_id FK "コース ID"
    text name "予約時のコース名"
    integer quantity "数量"
    bigint unit_amount "予約時の単価"
    char currency "通貨"
  }
  booking_reservation_events["予約台帳の変更履歴（booking.reservation_events）"] {
    bigint id PK "変更履歴 ID"
    uuid store_id FK "店舗 ID"
    uuid reservation_id FK "予約 ID"
    uuid device_id FK "端末 ID"
    text entity "変更の対象"
    uuid entity_id "対象の ID"
    text kind "操作の種類"
  }
  booking_guests["顧客（booking.guests）"] {
    uuid id PK "顧客 ID"
    uuid organization_id FK "事業者 ID"
    uuid merged_into_id FK "統合先の顧客 ID"
    uuid user_id "利用者 ID"
    text name "氏名"
    text name_kana "氏名（カナ）"
    text company "会社名"
  }
  booking_tables["卓（booking.tables）"] {
    uuid id PK "卓 ID"
    uuid store_id FK "店舗 ID"
    uuid area_id FK "エリア ID"
    uuid seat_type_id FK "席種 ID"
    text name "卓名"
    integer min_party "最少人数"
    integer max_party "最多人数"
  }
  booking_courses["コース（booking.courses）"] {
    uuid id PK "コース ID"
    uuid store_id FK "店舗 ID"
    uuid menu_item_id FK "メニュー品目 ID"
    text name "コース名"
    text description "説明"
    bigint price_amount "価格"
    char price_currency "通貨"
  }
  booking_waitlist["キャンセル・順番待ち（booking.waitlist）"] {
    uuid id PK "順番待ち ID"
    uuid store_id FK "店舗 ID"
    uuid guest_id FK "顧客 ID"
    uuid seat_type_id FK "希望の席種 ID"
    uuid course_id FK "希望のコース ID"
    uuid reservation_id FK "成立した予約 ID"
    text kind "待機の種類"
  }
  booking_guests |o--o{ booking_reservations : "顧客 ID"
  booking_reservations ||--o{ booking_reservation_tables : "予約 ID"
  booking_tables ||--o{ booking_reservation_tables : "卓 ID"
  booking_courses |o--o{ booking_reservation_courses : "コース ID"
  booking_reservations ||--o{ booking_reservation_courses : "予約 ID"
  booking_reservations |o--o{ booking_reservation_events : "予約 ID"
  booking_courses |o--o{ booking_waitlist : "希望のコース ID"
  booking_guests |o--o{ booking_waitlist : "顧客 ID"
  booking_reservations |o--o{ booking_waitlist : "成立した予約 ID"
```

### 受付の条件

営業時間帯・滞在時間・臨時休業など、予約を受け付けてよい条件を店舗ごとに持つ。

```mermaid
erDiagram
  booking_store_settings["予約受付の設定（booking.store_settings）"] {
    uuid store_id PK, FK "店舗 ID"
    integer slot_minutes "予約時刻の間隔"
    integer turnover_minutes "片付け時間"
    integer default_duration_minutes "標準の滞在時間"
    integer day_end_hour "営業日の終了時刻"
    boolean web_enabled "ネット受付フラグ"
    timestamptz web_paused_until "ネット受付の再開日時"
  }
  booking_service_periods["営業枠（booking.service_periods）"] {
    uuid id PK "営業枠 ID"
    uuid store_id FK "店舗 ID"
    text name "営業枠名"
    smallint[] days_of_week "対象の曜日"
    integer start_minute "開始時刻"
    integer end_minute "終了時刻"
    integer last_entry_minute "最終入店時刻"
  }
  booking_service_days["営業日の管理（booking.service_days）"] {
    uuid id PK "営業日管理 ID"
    uuid store_id FK "店舗 ID"
    date service_date "営業日"
    text state "営業日の状態"
    timestamptz frozen_at "配席の確定日時"
    uuid frozen_by "配席の確定者 ID"
    jsonb reviewed_snapshot "確認時の配席"
  }
  booking_calendar_overrides["営業日の例外設定（booking.calendar_overrides）"] {
    uuid id PK "例外設定 ID"
    uuid store_id FK "店舗 ID"
    uuid seat_type_id FK "席種 ID"
    date service_date "対象日"
    text kind "例外の種類"
    integer start_minute "開始時刻"
    integer end_minute "終了時刻"
  }
  booking_duration_rules["滞在時間の規則（booking.duration_rules）"] {
    uuid id PK "規則 ID"
    uuid store_id FK "店舗 ID"
    uuid service_period_id FK "営業枠 ID"
    integer min_party "適用人数の下限"
    integer max_party "適用人数の上限"
    integer duration_minutes "滞在時間"
    integer short_minutes "短縮時の滞在時間"
  }
  booking_entry_links["予約用リンク（booking.entry_links）"] {
    uuid id PK "予約用リンク ID"
    uuid store_id FK "店舗 ID"
    uuid course_id FK "コース ID"
    text code "URL 用コード"
    text name "リンクの名称"
    boolean is_active "有効フラグ"
  }
  booking_public_holidays["祝日（booking.public_holidays）"] {
    char country_code PK "国コード"
    date holiday_date PK "祝日の日付"
    text name "祝日名"
  }
  business_stores["店舗（business.stores）"]
  booking_courses["コース（booking.courses）"]
  booking_seat_types["席種（booking.seat_types）"]
  business_stores ||--o| booking_store_settings : "店舗 ID"
  business_stores ||--o{ booking_service_periods : "店舗 ID"
  business_stores ||--o{ booking_service_days : "店舗 ID"
  booking_seat_types |o--o{ booking_calendar_overrides : "席種 ID"
  business_stores ||--o{ booking_calendar_overrides : "店舗 ID"
  booking_service_periods |o--o{ booking_duration_rules : "営業枠 ID"
  business_stores ||--o{ booking_duration_rules : "店舗 ID"
  booking_courses |o--o{ booking_entry_links : "コース ID"
  business_stores ||--o{ booking_entry_links : "店舗 ID"
```

### 卓とフロア

卓の配置、卓の連結、使用停止、担当の区分、自動配席の実行記録を持つ。

```mermaid
erDiagram
  booking_areas["エリア（booking.areas）"] {
    uuid id PK "エリア ID"
    uuid store_id FK "店舗 ID"
    text name "エリア名"
    integer width "配置図の幅"
    integer height "配置図の高さ"
    jsonb decorations "配置図の装飾"
    integer sort_order "表示順"
  }
  booking_seat_types["席種（booking.seat_types）"] {
    uuid id PK "席種 ID"
    uuid store_id FK "店舗 ID"
    text name "席種名"
    text kind "席の区分"
    boolean is_web_visible "ネット公開フラグ"
    boolean is_smoking "喫煙可フラグ"
    text image_path "画像の保存先"
  }
  booking_tables["卓（booking.tables）"] {
    uuid id PK "卓 ID"
    uuid store_id FK "店舗 ID"
    uuid area_id FK "エリア ID"
    uuid seat_type_id FK "席種 ID"
    text name "卓名"
    integer min_party "最少人数"
    integer max_party "最多人数"
  }
  booking_table_groups["卓の組み合わせ（booking.table_groups）"] {
    uuid id PK "組み合わせ ID"
    uuid store_id FK "店舗 ID"
    text name "組み合わせ名"
    integer min_party "最少人数"
    integer max_party "最多人数"
    integer priority "割り当ての優先順位"
    boolean is_active "有効フラグ"
  }
  booking_table_group_members["卓の組み合わせ明細（booking.table_group_members）"] {
    uuid group_id PK, FK "組み合わせ ID"
    uuid table_id PK, FK "卓 ID"
  }
  booking_table_blocks["卓の使用停止（booking.table_blocks）"] {
    uuid id PK "使用停止 ID"
    uuid store_id FK "店舗 ID"
    uuid table_id FK "卓 ID"
    timestamptz start_at "停止の開始日時"
    timestamptz end_at "停止の終了日時"
    uuid series_id "一括登録 ID"
    text reason "停止の理由"
  }
  booking_staff_sections["担当卓の割り当て（booking.staff_sections）"] {
    uuid id PK "担当割り当て ID"
    uuid store_id FK "店舗 ID"
    uuid service_period_id FK "営業枠 ID"
    uuid staff_id FK "従業員 ID"
    date service_date "営業日"
    uuid[] table_ids "担当する卓の ID"
  }
  booking_assignment_runs["自動配席の実行履歴（booking.assignment_runs）"] {
    uuid id PK "実行 ID"
    uuid store_id FK "店舗 ID"
    date service_date "営業日"
    text trigger "実行の契機"
    text engine "計算方式"
    text status "実行結果"
    bigint based_on_seq "計算時の変更番号"
  }
  business_stores["店舗（business.stores）"]
  booking_service_periods["営業枠（booking.service_periods）"]
  business_staff["従業員（business.staff）"]
  business_stores ||--o{ booking_areas : "店舗 ID"
  business_stores ||--o{ booking_seat_types : "店舗 ID"
  booking_areas |o--o{ booking_tables : "エリア ID"
  booking_seat_types ||--o{ booking_tables : "席種 ID"
  business_stores ||--o{ booking_tables : "店舗 ID"
  business_stores ||--o{ booking_table_groups : "店舗 ID"
  booking_table_groups ||--o{ booking_table_group_members : "組み合わせ ID"
  booking_tables ||--o{ booking_table_group_members : "卓 ID"
  business_stores ||--o{ booking_table_blocks : "店舗 ID"
  booking_tables |o--o{ booking_table_blocks : "卓 ID"
  booking_service_periods |o--o{ booking_staff_sections : "営業枠 ID"
  business_staff ||--o{ booking_staff_sections : "従業員 ID"
  business_stores ||--o{ booking_staff_sections : "店舗 ID"
  business_stores ||--o{ booking_assignment_runs : "店舗 ID"
```

### 顧客と同意

顧客の情報は事業者の単位で持ち、同意の記録と予約時の質問を分けて保存する。

```mermaid
erDiagram
  booking_guests["顧客（booking.guests）"] {
    uuid id PK "顧客 ID"
    uuid organization_id FK "事業者 ID"
    uuid merged_into_id FK "統合先の顧客 ID"
    uuid user_id "利用者 ID"
    text name "氏名"
    text name_kana "氏名（カナ）"
    text company "会社名"
  }
  booking_guest_consents["顧客の同意記録（booking.guest_consents）"] {
    uuid id PK "同意記録 ID"
    uuid store_id FK "店舗 ID"
    uuid guest_id FK "顧客 ID"
    uuid reservation_id FK "予約 ID"
    text kind "同意の種類"
    text version "文面の版"
    text text_sha256 "文面の照合値"
  }
  booking_guest_questions["予約時の質問（booking.guest_questions）"] {
    uuid id PK "質問 ID"
    uuid store_id FK "店舗 ID"
    text label "質問文"
    text kind "回答形式"
    jsonb options "選択肢"
    jsonb translations "翻訳"
    boolean is_required "回答必須フラグ"
  }
  booking_declined_requests["受付不可の記録（booking.declined_requests）"] {
    bigint id PK "受付不可の記録 ID"
    uuid store_id FK "店舗 ID"
    uuid recovered_reservation_id FK "成立した予約 ID"
    date service_date "希望した営業日"
    integer start_minute "希望時刻"
    integer party_size "希望人数"
    text source "予約の経路"
  }
  business_organizations["事業者（business.organizations）"]
  business_stores["店舗（business.stores）"]
  booking_reservations["予約（booking.reservations）"]
  business_organizations ||--o{ booking_guests : "事業者 ID"
  booking_guests |o--o{ booking_guest_consents : "顧客 ID"
  booking_reservations |o--o{ booking_guest_consents : "予約 ID"
  business_stores ||--o{ booking_guest_consents : "店舗 ID"
  business_stores ||--o{ booking_guest_questions : "店舗 ID"
  booking_reservations |o--o{ booking_declined_requests : "成立した予約 ID"
  business_stores ||--o{ booking_declined_requests : "店舗 ID"
  booking_guests |o--o{ booking_reservations : "顧客 ID"
```

### 通知・受付管理・引き継ぎ

お客様への通知、店舗が対応する案件、従業員の引き継ぎを記録する。

```mermaid
erDiagram
  booking_messages["通知の送信記録（booking.messages）"] {
    uuid id PK "通知 ID"
    uuid store_id FK "店舗 ID"
    uuid reservation_id FK "予約 ID"
    uuid waitlist_id FK "空席待ち ID"
    uuid batch_id "一斉送信 ID"
    text kind "通知の種類"
    text channel "送信方法"
  }
  booking_guest_links["通知用の短縮 URL（booking.guest_links）"] {
    text code_hash PK "URL コードの照合値"
    uuid store_id FK "店舗 ID"
    text kind "対象の種別"
    uuid target_id "対象の ID"
  }
  booking_message_templates["通知の文面（booking.message_templates）"] {
    uuid store_id PK, FK "店舗 ID"
    text kind PK "通知の種類"
    text channel PK "送信方法"
    text language PK "言語"
    boolean is_enabled "送信の有効フラグ"
    text subject "件名"
    text body "本文"
  }
  booking_inbox_items["受付（booking.inbox_items）"] {
    uuid id PK "受付 ID"
    uuid store_id FK "店舗 ID"
    uuid reservation_id FK "予約 ID"
    uuid assignee_staff_id FK "担当の従業員 ID"
    text kind "受付の種別"
    jsonb payload "受付の詳細"
    text status "対応の状態"
  }
  booking_handover_notes["引き継ぎ（booking.handover_notes）"] {
    uuid id PK "引き継ぎ ID"
    uuid store_id FK "店舗 ID"
    uuid service_period_id FK "営業時間帯 ID"
    date service_date "対象の営業日"
    date show_until "表示の終了日"
    text body "本文"
    boolean is_pinned "固定表示フラグ"
  }
  booking_handover_note_reads["引き継ぎの既読（booking.handover_note_reads）"] {
    uuid note_id PK, FK "引き継ぎ ID"
    uuid reader_id PK "確認者 ID"
    text reader_name "確認者の氏名"
    timestamptz read_at "確認日時"
  }
  booking_reservations["予約（booking.reservations）"]
  booking_waitlist["キャンセル・順番待ち（booking.waitlist）"]
  business_stores["店舗（business.stores）"]
  business_staff["従業員（business.staff）"]
  booking_service_periods["営業枠（booking.service_periods）"]
  booking_reservations |o--o{ booking_messages : "予約 ID"
  business_stores ||--o{ booking_messages : "店舗 ID"
  booking_waitlist |o--o{ booking_messages : "空席待ち ID"
  business_stores ||--o{ booking_guest_links : "店舗 ID"
  business_stores ||--o{ booking_message_templates : "店舗 ID"
  business_staff |o--o{ booking_inbox_items : "担当の従業員 ID"
  booking_reservations |o--o{ booking_inbox_items : "予約 ID"
  business_stores ||--o{ booking_inbox_items : "店舗 ID"
  booking_service_periods |o--o{ booking_handover_notes : "営業時間帯 ID"
  business_stores ||--o{ booking_handover_notes : "店舗 ID"
  booking_handover_notes ||--o{ booking_handover_note_reads : "引き継ぎ ID"
```

### 外部サイト・POS との連携

接続先の設定、受信した予約、送信待ちの更新を分けて持つ。

```mermaid
erDiagram
  booking_partner_apps["連携先サービス（booking.partner_apps）"] {
    uuid id PK "連携先 ID"
    text code "連携先コード"
    text display_name "表示名"
    text kind "連携先の種別"
    text webhook_url "通知の送信先 URL"
    text[] embed_origins "表示を許可するサイト"
    text secret_name "認証情報の名称"
  }
  booking_channel_connections["外部連携の接続（booking.channel_connections）"] {
    uuid id PK "接続 ID"
    uuid store_id FK "店舗 ID"
    uuid partner_app_id FK "連携先 ID"
    text kind "接続の種別"
    text adapter "連携方式"
    text mode "動作モード"
    text status "接続の状態"
  }
  booking_channel_mappings["外部連携の対応表（booking.channel_mappings）"] {
    uuid id PK "対応 ID"
    uuid connection_id FK "接続 ID"
    text kind "項目の種別"
    text external_id "外部の ID"
    text external_name "外部の名称"
    uuid internal_id "対応先の ID"
    text mapped_by "対応付けの方法"
  }
  booking_inbound_events["外部からの受信記録（booking.inbound_events）"] {
    uuid id PK "受信 ID"
    uuid connection_id FK "接続 ID"
    text event_id "外部の通知 ID"
    text topic "通知の種類"
    jsonb payload "受信内容"
    text status "処理の状態"
    text error "エラー内容"
  }
  booking_outbox["送信待ち処理（booking.outbox）"] {
    bigint id PK "送信待ち ID"
    uuid store_id FK "店舗 ID"
    uuid connection_id FK "接続 ID"
    text topic "処理の種類"
    text coalesce_key "集約キー"
    jsonb payload "処理の内容"
    text status "処理の状態"
  }
  booking_connection_keys["接続の API キー（booking.connection_keys）"] {
    uuid api_key_id PK, FK "API キー ID"
    uuid connection_id FK "接続 ID"
  }
  booking_embed_launches["POS 内表示の接続（booking.embed_launches）"] {
    uuid id PK "表示接続 ID"
    uuid store_id FK "店舗 ID"
    uuid connection_id FK "接続 ID"
    uuid api_key_id FK "API キー ID"
    text role "操作権限"
    text token_hash "起動用の照合値"
    text view "表示する画面"
  }
  booking_pos_tickets["POS の伝票（booking.pos_tickets）"] {
    uuid id PK "伝票 ID"
    uuid store_id FK "店舗 ID"
    uuid connection_id FK "接続 ID"
    uuid reservation_id FK "予約 ID"
    text external_id "POS の伝票番号"
    text match_status "予約との照合状態"
    uuid[] table_ids "卓 ID の一覧"
  }
  business_api_keys["API キー（business.api_keys）"]
  booking_reservations["予約（booking.reservations）"]
  booking_partner_apps |o--o{ booking_channel_connections : "連携先 ID"
  booking_channel_connections ||--o{ booking_channel_mappings : "接続 ID"
  booking_channel_connections ||--o{ booking_inbound_events : "接続 ID"
  booking_channel_connections |o--o{ booking_outbox : "接続 ID"
  business_api_keys ||--o| booking_connection_keys : "API キー ID"
  booking_channel_connections ||--o{ booking_connection_keys : "接続 ID"
  business_api_keys ||--o{ booking_embed_launches : "API キー ID"
  booking_channel_connections ||--o{ booking_embed_launches : "接続 ID"
  booking_channel_connections ||--o{ booking_pos_tickets : "接続 ID"
  booking_reservations |o--o{ booking_pos_tickets : "予約 ID"
```

### 端末の同期とデータの取り込み

通信が切断された端末の更新の反映と、以前の台帳からの取り込みに使用する。

```mermaid
erDiagram
  booking_store_sync["店舗の同期番号（booking.store_sync）"] {
    uuid store_id PK, FK "店舗 ID"
    bigint last_seq "最新の変更番号"
  }
  booking_change_log["変更履歴番号（booking.change_log）"] {
    uuid store_id PK, FK "店舗 ID"
    bigint seq PK "変更番号"
    text entity "対象の種類"
    uuid entity_id "対象の ID"
    text op "操作の区分"
    date service_date "営業日"
  }
  booking_client_mutations["端末の操作記録（booking.client_mutations）"] {
    uuid store_id PK, FK "店舗 ID"
    uuid mutation_id PK "操作 ID"
    uuid device_id "端末 ID"
    bigint device_seq "端末内の連番"
    uuid actor_staff_id "操作した従業員 ID"
    text kind "操作の種類"
    text payload_hash "内容の照合値"
  }
  booking_import_jobs["データ取込（booking.import_jobs）"] {
    uuid id PK "取込 ID"
    uuid store_id FK "店舗 ID"
    text kind "取込の種別"
    text status "取込の状態"
    text file_name "ファイル名"
    text file_path "ファイルの保管先"
    timestamptz expires_at "保存期限"
  }
  booking_import_rows["データ取込の明細（booking.import_rows）"] {
    uuid job_id PK, FK "取込 ID"
    integer row_no PK "行番号"
    text row_key "行の照合キー"
    text outcome "処理結果の区分"
    integer merged_into_row_no "統合先の行番号"
    text skip_reason "対象外の理由"
    jsonb issues "問題の一覧"
  }
  business_stores["店舗（business.stores）"]
  business_stores ||--o| booking_store_sync : "店舗 ID"
  business_stores ||--o{ booking_change_log : "店舗 ID"
  business_stores ||--o{ booking_client_mutations : "店舗 ID"
  business_stores ||--o{ booking_import_jobs : "店舗 ID"
  booking_import_jobs ||--o{ booking_import_rows : "取込 ID"
```

## 領域: 応援と報酬

投稿の募集、投稿者への報酬、振込、クーポン、効果の集計。

### 募集・報酬・振込

募集ごとに報酬を確定して台帳に記録し、月ごとにまとめて振り込む。

```mermaid
erDiagram
  ads_campaigns["投稿の募集（ads.campaigns）"] {
    uuid id PK "投稿の募集 ID"
    uuid store_id FK "店舗 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid rule_version_id FK "規則の版 ID"
    text title "募集の題名"
    text message "募集の文章"
    uuid[] focus_menu_item_ids "対象の料理 ID"
  }
  ads_campaign_posts["募集への参加投稿（ads.campaign_posts）"] {
    uuid campaign_id PK, FK "投稿の募集 ID"
    uuid dish_media_id PK, FK "投稿 ID"
    uuid creator_user_id "投稿者 ID"
    boolean is_opted_out "報酬の辞退"
    timestamptz notified_at "案内の表示日時"
  }
  ads_settlements["精算（ads.settlements）"] {
    uuid campaign_id PK, FK "投稿の募集 ID"
    bigint pool_minor "報酬の総額"
    bigint distributed_minor "分配した額"
    bigint refund_minor "返金額"
    jsonb snapshot "計算の写し"
    uuid confirmed_by "確定した担当者 ID"
    timestamptz confirmed_at "確定日時"
  }
  ads_reward_ledger["報酬の台帳（ads.reward_ledger）"] {
    bigint id PK "報酬の台帳 ID"
    uuid campaign_id FK "投稿の募集 ID"
    uuid dish_media_id FK "投稿 ID"
    uuid creator_user_id "投稿者 ID"
    text kind "増減の種類"
    bigint amount_minor "金額"
    char currency "通貨"
  }
  ads_payout_batches["月ごとの振込（ads.payout_batches）"] {
    uuid id PK "振込 ID"
    date period_start "対象の月"
    text status "振込の状態"
    uuid approved_by "承認した担当者 ID"
    timestamptz approved_at "承認日時"
  }
  ads_payout_items["振込の明細（ads.payout_items）"] {
    uuid id PK "振込の明細 ID"
    uuid batch_id FK "振込 ID"
    uuid creator_user_id "投稿者 ID"
    bigint gross_minor "報酬の額"
    bigint fee_minor "振込手数料"
    bigint withheld_tax_minor "源泉徴収額"
    bigint net_minor "銀行入金額"
  }
  ads_rule_versions["報酬の規則（ads.rule_versions）"] {
    uuid id PK "規則の版 ID"
    integer version "版の番号"
    integer platform_rate_bp "当社の割合"
    integer creator_rate_bp "報酬の割合"
    integer surcharge_bp "上乗せの割合"
    jsonb weights "成果の点数"
    bigint cap_per_outcome_minor "成果 1 件の上限額"
  }
  ads_creator_accounts["報酬の受取登録（ads.creator_accounts）"] {
    uuid user_id PK "投稿者 ID"
    uuid terms_rule_version_id FK "同意した規則の版 ID"
    boolean is_adult_confirmed "18 歳以上の申告"
    char resident_country "居住国"
    text payout_method "振込の方法"
    text provider_account_id "決済会社の口座 ID"
    bytea payout_details_encrypted "振込先の口座"
  }
  ads_creator_consents["報酬の条件への同意（ads.creator_consents）"] {
    uuid id PK "同意 ID"
    uuid rule_version_id FK "規則の版 ID"
    uuid creator_user_id "投稿者 ID"
    text terms_version "同意した条件の版"
    boolean is_adult_confirmed "18 歳以上の申告"
    char resident_country "居住国"
    timestamptz agreed_at "同意日時"
  }
  ads_disclosures["投稿に表示する文章（ads.disclosures）"] {
    uuid id PK "表示 ID"
    uuid dish_media_id FK "投稿 ID"
    uuid sponsor_restaurant_id FK "対価を出した店舗 ID"
    uuid campaign_id FK "投稿の募集 ID"
    text reason "表示の理由"
    jsonb basis "判定の根拠"
    timestamptz revoked_at "取り下げ日時"
  }
  public_dish_media["料理メディア（dish_media）"]
  public_restaurants["店舗マスター（restaurants）"]
  business_stores["店舗（business.stores）"]
  public_restaurants ||--o{ ads_campaigns : "店舗マスター ID"
  ads_rule_versions ||--o{ ads_campaigns : "規則の版 ID"
  business_stores ||--o{ ads_campaigns : "店舗 ID"
  ads_campaigns ||--o{ ads_campaign_posts : "投稿の募集 ID"
  public_dish_media ||--o{ ads_campaign_posts : "投稿 ID"
  ads_campaigns ||--o| ads_settlements : "投稿の募集 ID"
  ads_campaigns |o--o{ ads_reward_ledger : "投稿の募集 ID"
  public_dish_media |o--o{ ads_reward_ledger : "投稿 ID"
  ads_payout_batches ||--o{ ads_payout_items : "振込 ID"
  ads_rule_versions |o--o{ ads_creator_accounts : "同意した規則の版 ID"
  ads_rule_versions ||--o{ ads_creator_consents : "規則の版 ID"
  ads_campaigns |o--o{ ads_disclosures : "投稿の募集 ID"
  public_dish_media ||--o{ ads_disclosures : "投稿 ID"
  public_restaurants |o--o{ ads_disclosures : "対価を出した店舗 ID"
  ads_reward_ledger }o..o| ads_payout_items : "合算して対応"
```

### クーポン

店舗が発行するクーポンと、予約・来店での利用の記録を持つ。

```mermaid
erDiagram
  ads_coupons["特典（クーポン）（ads.coupons）"] {
    uuid id PK "特典 ID"
    uuid store_id FK "店舗 ID"
    text title "特典の名称"
    text benefit_kind "特典の種類"
    bigint benefit_minor "特典の金額"
    integer percent_bp "割引率"
    char currency "通貨"
  }
  ads_coupon_redemptions["特典の利用（ads.coupon_redemptions）"] {
    uuid id PK "特典の利用 ID"
    uuid coupon_id FK "特典 ID"
    uuid store_id FK "店舗 ID"
    uuid reservation_id FK "予約 ID"
    uuid user_id "利用者 ID"
    text status "利用の状態"
    text verified_by "確認の方法"
  }
  ads_guest_passes["特典の月間利用枠（ads.guest_passes）"] {
    uuid user_id PK "利用者 ID"
    date period_start PK "対象の月"
    integer granted "付与数"
    integer used "利用数"
  }
  business_stores["店舗（business.stores）"]
  booking_reservations["予約（booking.reservations）"]
  business_stores ||--o{ ads_coupons : "店舗 ID"
  ads_coupons ||--o{ ads_coupon_redemptions : "特典 ID"
  booking_reservations ||--o| ads_coupon_redemptions : "予約 ID"
  business_stores ||--o{ ads_coupon_redemptions : "店舗 ID"
```

### 効果の集計

投稿と店舗ごとに、表示から来店までの件数を 1 日単位で集計する。

```mermaid
erDiagram
  ads_outcome_events["成果の記録（ads.outcome_events）"] {
    uuid id PK "成果の記録 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid dish_media_id FK "投稿 ID"
    uuid reservation_id FK "予約 ID"
    text kind "成果の種類"
    uuid actor_user_id "操作した利用者 ID"
    text source "経路"
  }
  ads_daily_metrics["投稿の日次集計（ads.daily_metrics）"] {
    uuid restaurant_id PK, FK "店舗マスター ID"
    uuid dish_media_id PK, FK "投稿 ID"
    date date PK "集計日"
    integer impressions "表示回数"
    integer viewers "閲覧者数"
    integer completes "視聴完了数"
    integer saves "保存数"
  }
  ads_daily_store_metrics["店舗の日次集計（ads.daily_store_metrics）"] {
    uuid restaurant_id PK, FK "店舗マスター ID"
    date date PK "集計日"
    integer impressions "表示回数"
    integer viewers "閲覧者数"
    integer completes "視聴完了数"
    integer saves "保存数"
    integer page_views "店舗ページの表示数"
  }
  public_dish_media["料理メディア（dish_media）"]
  public_restaurants["店舗マスター（restaurants）"]
  booking_reservations["予約（booking.reservations）"]
  public_dish_media |o--o{ ads_outcome_events : "投稿 ID"
  booking_reservations |o--o{ ads_outcome_events : "予約 ID"
  public_restaurants ||--o{ ads_outcome_events : "店舗マスター ID"
  public_dish_media ||--o{ ads_daily_metrics : "投稿 ID"
  public_restaurants ||--o{ ads_daily_metrics : "店舗マスター ID"
  public_restaurants ||--o{ ads_daily_store_metrics : "店舗マスター ID"
```

### 広告入札

店舗の掲載の期間と金額、投稿者への支払いを持つ。

```mermaid
erDiagram
  public_restaurant_bids["広告入札（restaurant_bids）"] {
    uuid id PK "広告入札 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid user_id FK "入札者の利用者 ID"
    text payment_intent_id "決済 ID"
    bigint amount_cents "入札額"
    char currency_code "通貨コード"
    date start_date "掲載開始日"
  }
  public_payouts["投稿者への支払い（payouts）"] {
    uuid id PK "支払い ID"
    uuid bid_id FK "広告入札 ID"
    uuid dish_media_id FK "料理メディア ID"
    text transfer_id "送金 ID"
    bigint amount_cents "支払額"
    char currency_code "通貨コード"
    payout_status status "支払いの状態"
  }
  public_restaurants["店舗マスター（restaurants）"]
  public_users["利用者（users）"]
  public_dish_media["料理メディア（dish_media）"]
  public_restaurants ||--o{ public_restaurant_bids : "店舗マスター ID"
  public_users ||--o{ public_restaurant_bids : "入札者の利用者 ID"
  public_restaurant_bids ||--o{ public_payouts : "広告入札 ID"
  public_dish_media ||--o{ public_payouts : "料理メディア ID"
```

## 領域: 事業者・店舗・権限

契約の主体、店舗、従業員、ログイン、権限、監査の記録。

### 事業者と店舗

契約の主体（事業者）が店舗を持ち、店舗は「なに食べよ」の店舗ページと 1 対 1 で対応する。

```mermaid
erDiagram
  business_organizations["事業者（business.organizations）"] {
    uuid id PK "事業者 ID"
    text name "事業者名"
    text kind "事業者の区分"
    citext contact_email "連絡先メール"
    text contact_phone "連絡先電話番号"
    text representative_name "代表者名"
    text postal_code "郵便番号"
  }
  business_stores["店舗（business.stores）"] {
    uuid id PK "店舗 ID"
    uuid organization_id FK "事業者 ID"
    uuid restaurant_id FK "店舗マスター ID"
    text display_name "社内での呼称"
    jsonb draft_opening_hours "認証前の営業時間"
    jsonb draft_links "認証前の連絡先など"
    text timezone "タイムゾーン"
  }
  business_store_groups["店舗グループ（business.store_groups）"] {
    uuid id PK "店舗グループ ID"
    uuid organization_id FK "事業者 ID"
    text name "グループ名"
    boolean shares_availability "空席の相互案内"
  }
  business_store_group_members["グループの所属店舗（business.store_group_members）"] {
    uuid group_id PK, FK "店舗グループ ID"
    uuid store_id PK, FK "店舗 ID"
  }
  business_store_verifications["店舗認証（business.store_verifications）"] {
    uuid id PK "店舗認証 ID"
    uuid store_id FK "店舗 ID"
    text method "認証方法"
    text status "認証の状態"
    text code_hash "確認コードの照合値"
    timestamptz code_expires_at "確認コードの期限"
    integer attempts "コードの入力回数"
  }
  business_store_change_requests["店舗変更の申請（business.store_change_requests）"] {
    uuid id PK "店舗変更の申請 ID"
    uuid store_id FK "店舗 ID"
    uuid target_organization_id FK "移管先の事業者 ID"
    text kind "変更の種類"
    jsonb before "変更前の内容"
    jsonb after "変更後の内容"
    text reason "申請理由"
  }
  business_store_ownership_disputes["店舗の権利確認（business.store_ownership_disputes）"] {
    uuid id PK "権利確認 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid current_store_id FK "現在の店舗 ID"
    uuid claimant_store_id FK "申立側の店舗 ID"
    text status "裁定の状態"
    timestamptz respond_by "回答期限"
    uuid decided_by "裁定者のユーザー ID"
  }
  business_agreements["規約同意（business.agreements）"] {
    uuid id PK "規約同意 ID"
    uuid organization_id FK "事業者 ID"
    text kind "規約の種類"
    text version "規約の版"
    text text_sha256 "文面の照合値"
    uuid user_id "同意者のユーザー ID"
    text signer_name "同意者の氏名"
  }
  business_owner_transfers["オーナーの移譲（business.owner_transfers）"] {
    uuid id PK "オーナー移譲 ID"
    uuid organization_id FK "事業者 ID"
    uuid from_member_id FK "移譲元メンバー ID"
    uuid to_member_id FK "移譲先メンバー ID"
    text status "移譲の状態"
    text keep_role "移譲元に残す役割"
    timestamptz accepted_at "承諾日時"
  }
  public_restaurants["店舗マスター（restaurants）"]
  business_members["メンバー（business.members）"]
  business_organizations ||--o{ business_stores : "事業者 ID"
  public_restaurants |o--o{ business_stores : "店舗マスター ID"
  business_organizations ||--o{ business_store_groups : "事業者 ID"
  business_store_groups ||--o{ business_store_group_members : "店舗グループ ID"
  business_stores ||--o{ business_store_group_members : "店舗 ID"
  business_stores ||--o{ business_store_verifications : "店舗 ID"
  business_stores ||--o{ business_store_change_requests : "店舗 ID"
  business_organizations |o--o{ business_store_change_requests : "移管先の事業者 ID"
  business_stores ||--o{ business_store_ownership_disputes : "申立側の店舗 ID・現在の店舗 ID"
  public_restaurants ||--o{ business_store_ownership_disputes : "店舗マスター ID"
  business_organizations ||--o{ business_agreements : "事業者 ID"
  business_members ||--o{ business_owner_transfers : "移譲元メンバー ID・移譲先メンバー ID"
  business_organizations ||--o{ business_owner_transfers : "事業者 ID"
  business_organizations ||--o{ business_members : "事業者 ID"
```

### 従業員と権限

管理画面にログインする人と、店舗の端末で交代して操作する従業員を分けて持つ。

```mermaid
erDiagram
  business_members["メンバー（business.members）"] {
    uuid id PK "メンバー ID"
    uuid organization_id FK "事業者 ID"
    uuid user_id "ユーザー ID"
    text display_name "表示名"
    citext email "メールアドレス"
    text status "所属の状態"
    timestamptz last_active_at "最終利用日時"
  }
  business_member_roles["メンバーの役割（business.member_roles）"] {
    uuid id PK "役割の割当 ID"
    uuid member_id FK "メンバー ID"
    uuid store_id FK "店舗 ID"
    uuid group_id FK "店舗グループ ID"
    text role "役割"
  }
  business_invitations["メンバー招待（business.invitations）"] {
    uuid id PK "招待 ID"
    uuid organization_id FK "事業者 ID"
    citext email "招待先メール"
    text display_name "招待相手の表示名"
    text token_hash "招待リンクの照合値"
    text status "招待の状態"
    timestamptz expires_at "有効期限"
  }
  business_invitation_roles["招待の役割（business.invitation_roles）"] {
    uuid id PK "招待の役割 ID"
    uuid invitation_id FK "招待 ID"
    uuid store_id FK "店舗 ID"
    uuid group_id FK "店舗グループ ID"
    text role "役割"
  }
  business_role_permission_overrides["役割の権限変更（business.role_permission_overrides）"] {
    uuid organization_id PK, FK "事業者 ID"
    text role PK "役割"
    text permission PK "権限の種類"
    boolean allowed "許可の有無"
    uuid updated_by "更新者のユーザー ID"
  }
  business_staff["従業員（business.staff）"] {
    uuid id PK "従業員 ID"
    uuid store_id FK "店舗 ID"
    uuid member_id FK "メンバー ID"
    text name "氏名"
    text role "役割"
    text pin_hash "PIN のハッシュ値"
    smallint pin_key_version "PIN 暗号鍵の版"
  }
  business_staff_sessions["端末の利用記録（business.staff_sessions）"] {
    uuid id PK "端末の利用記録 ID"
    uuid store_id FK "店舗 ID"
    uuid device_id FK "共用端末 ID"
    uuid staff_id FK "従業員 ID"
    text token_hash "認証キーのハッシュ値"
    timestamptz started_at "利用開始日時"
    timestamptz last_seen_at "最終操作日時"
  }
  business_devices["共用端末（business.devices）"] {
    uuid id PK "共用端末 ID"
    uuid store_id FK "店舗 ID"
    text name "端末名"
    text kind "端末の種類"
    text max_role "権限の上限"
    text token_hash "認証キーのハッシュ値"
    text previous_token_hash "旧認証キーのハッシュ"
  }
  business_device_pairings["端末登録コード（business.device_pairings）"] {
    uuid id PK "端末登録コード ID"
    uuid store_id FK "店舗 ID"
    uuid device_id FK "端末 ID"
    text code_hash "コードのハッシュ値"
    text name "端末名"
    text max_role "権限の上限"
    uuid created_by "発行者のユーザー ID"
  }
  business_step_up_approvals["追加承認（business.step_up_approvals）"] {
    uuid id PK "承認 ID"
    uuid store_id FK "店舗 ID"
    uuid requested_by_staff_id FK "依頼した従業員 ID"
    uuid approver_staff_id FK "承認した従業員 ID"
    uuid approver_member_id FK "承認メンバー ID"
    text permission "必要な権限"
    text target_type "対象の種類"
  }
  business_organizations["事業者（business.organizations）"]
  business_store_groups["店舗グループ（business.store_groups）"]
  business_organizations ||--o{ business_members : "事業者 ID"
  business_store_groups |o--o{ business_member_roles : "店舗グループ ID"
  business_members ||--o{ business_member_roles : "メンバー ID"
  business_organizations ||--o{ business_invitations : "事業者 ID"
  business_store_groups |o--o{ business_invitation_roles : "店舗グループ ID"
  business_invitations ||--o{ business_invitation_roles : "招待 ID"
  business_organizations ||--o{ business_role_permission_overrides : "事業者 ID"
  business_members |o--o{ business_staff : "メンバー ID"
  business_devices ||--o{ business_staff_sessions : "共用端末 ID"
  business_staff ||--o{ business_staff_sessions : "従業員 ID"
  business_devices |o--o{ business_device_pairings : "端末 ID"
  business_members |o--o{ business_step_up_approvals : "承認メンバー ID"
  business_staff |o--o{ business_step_up_approvals : "承認した従業員 ID・依頼した従業員 ID"
```

### ログインと外部アプリの接続

二段階認証、AI アシスタントや API の接続の許可を持つ。

```mermaid
erDiagram
  business_member_sessions["ログイン状態（business.member_sessions）"] {
    uuid auth_session_id PK "ログイン ID"
    uuid user_id "利用者 ID"
    timestamptz started_at "ログイン日時"
    timestamptz last_seen_at "最終利用日時"
    timestamptz second_factor_at "二段階認証の日時"
    text second_factor "二段階認証の方法"
    timestamptz expires_at "有効期限"
  }
  business_second_factors["二段階認証の登録（business.second_factors）"] {
    uuid id PK "二段階認証 ID"
    uuid user_id "利用者 ID"
    text name "登録名"
    bytea secret_enc "秘密鍵（暗号化）"
    smallint key_version "暗号鍵の版"
    bigint last_used_step "最終使用の時間区分"
    integer failed_count "失敗回数"
  }
  business_recovery_codes["復旧コード（business.recovery_codes）"] {
    uuid user_id PK "利用者 ID"
    text code_hash PK "コードのハッシュ"
    timestamptz used_at "使用日時"
  }
  business_sso_connections["シングルサインオン（business.sso_connections）"] {
    uuid id PK "接続設定 ID"
    uuid organization_id FK "事業者 ID"
    uuid provider_id "認証基盤の ID"
    text[] domains "対象ドメイン"
    boolean is_required "必須フラグ"
    boolean trusts_idp_mfa "二段階認証の承認"
    text status "状態"
  }
  business_oauth_clients["AI アプリの登録（business.oauth_clients）"] {
    uuid id PK "AI アプリ ID"
    text client_id "クライアント ID"
    text registration "登録方式"
    text display_name "表示名"
    text[] redirect_uris "認可後の戻り先 URL"
    jsonb metadata "付加情報"
    boolean is_verified "確認済みフラグ"
  }
  business_oauth_artifacts["AI 接続の認可情報（business.oauth_artifacts）"] {
    text kind PK "情報の種類"
    text id_hash PK "識別子のハッシュ"
    text grant_id "許可 ID"
    jsonb payload "内容"
    timestamptz consumed_at "使用日時"
    timestamptz expires_at "有効期限"
  }
  business_ai_connections["AI 接続（business.ai_connections）"] {
    uuid id PK "AI 接続 ID"
    uuid organization_id FK "事業者 ID"
    uuid member_id FK "所属メンバー ID"
    uuid oauth_client_id FK "AI アプリ ID"
    text[] scopes "許可した権限"
    timestamptz expires_at "有効期限"
    timestamptz last_used_at "最終利用日時"
  }
  business_ai_connection_stores["AI 接続の対象店舗（business.ai_connection_stores）"] {
    uuid ai_connection_id PK, FK "AI 接続 ID"
    uuid store_id PK, FK "店舗 ID"
  }
  business_api_keys["API キー（business.api_keys）"] {
    uuid id PK "API キー ID"
    uuid store_id FK "店舗 ID"
    text name "名称"
    text kind "利用者の区分"
    text environment "環境"
    text key_prefix "鍵の先頭部分"
    text key_hash "鍵のハッシュ"
  }
  business_feature_flags["機能の公開設定（business.feature_flags）"] {
    uuid id PK "公開設定 ID"
    uuid store_id FK "店舗 ID"
    text flag "機能の識別名"
    uuid user_id "利用者 ID"
    boolean enabled "有効フラグ"
  }
  business_members["メンバー（business.members）"]
  business_organizations["事業者（business.organizations）"]
  business_stores["店舗（business.stores）"]
  business_organizations ||--o{ business_sso_connections : "事業者 ID"
  business_members ||--o{ business_ai_connections : "所属メンバー ID"
  business_oauth_clients ||--o{ business_ai_connections : "AI アプリ ID"
  business_organizations ||--o{ business_ai_connections : "事業者 ID"
  business_ai_connections ||--o{ business_ai_connection_stores : "AI 接続 ID"
  business_stores ||--o{ business_ai_connection_stores : "店舗 ID"
  business_stores ||--o{ business_api_keys : "店舗 ID"
  business_stores |o--o{ business_feature_flags : "店舗 ID"
```

### 店舗への通知・サポート・監査

店舗への通知の設定、問い合わせの対応、操作の記録を持つ。

```mermaid
erDiagram
  business_alert_rules["店舗向け通知の設定（business.alert_rules）"] {
    uuid store_id PK, FK "店舗 ID"
    text event PK "通知の種類"
    text[] channels "送信手段"
    boolean has_sound "通知音の有無"
    integer send_at_minute "送信時刻"
    uuid updated_by "更新者 ID"
  }
  business_alert_recipients["店舗向け通知の宛先（business.alert_recipients）"] {
    uuid id PK "通知の宛先 ID"
    uuid organization_id FK "事業者 ID"
    uuid store_id FK "店舗 ID"
    uuid member_id FK "所属メンバー ID"
    citext email "メールアドレス"
    text[] events "受け取る通知"
    text verify_token_hash "確認コードのハッシュ"
  }
  business_alert_deliveries["店舗向け通知の履歴（business.alert_deliveries）"] {
    uuid id PK "通知履歴 ID"
    uuid organization_id FK "事業者 ID"
    uuid store_id FK "店舗 ID"
    uuid member_id FK "所属メンバー ID"
    uuid recipient_id FK "通知の宛先 ID"
    text event "通知の種類"
    text channel "送信手段"
  }
  business_push_subscriptions["プッシュ通知の登録（business.push_subscriptions）"] {
    uuid id PK "通知登録 ID"
    uuid store_id FK "店舗 ID"
    uuid device_id FK "端末 ID"
    uuid member_id FK "所属メンバー ID"
    text endpoint "送信先 URL"
    jsonb keys "暗号化の鍵"
    text[] kinds "受け取る通知"
  }
  business_support_threads["問い合わせ（business.support_threads）"] {
    uuid id PK "問い合わせ ID"
    uuid organization_id FK "事業者 ID"
    uuid store_id FK "店舗 ID"
    uuid assigned_to FK "運営の担当者 ID"
    text code "受付番号"
    text subject "件名"
    text status "対応状態"
  }
  business_support_messages["問い合わせの発言（business.support_messages）"] {
    uuid id PK "発言 ID"
    uuid thread_id FK "問い合わせ ID"
    text author_kind "発言者の区分"
    uuid author_id "発言者 ID"
    text author_name "発言者名"
    text body "本文"
    text[] attachment_paths "添付ファイル"
  }
  business_support_grants["運営への閲覧許可（business.support_grants）"] {
    uuid id PK "閲覧許可 ID"
    uuid store_id FK "店舗 ID"
    uuid thread_id FK "問い合わせ ID"
    uuid granted_by "許可した利用者 ID"
    boolean includes_guests "個人情報の閲覧可否"
    timestamptz expires_at "有効期限"
    timestamptz revoked_at "取消日時"
  }
  business_operators["運営者（business.operators）"] {
    uuid user_id PK "ユーザー ID"
    text role "運営の役割"
  }
  business_leads["導入の問い合わせ（business.leads）"] {
    uuid id PK "問い合わせ ID"
    uuid assigned_to FK "担当の運営者 ID"
    uuid store_id FK "店舗 ID"
    text store_name "店舗名"
    text contact_name "担当者名"
    citext email "メールアドレス"
    text phone_e164 "電話番号"
  }
  business_audit_logs["操作履歴（business.audit_logs）"] {
    bigint id PK "操作履歴 ID"
    uuid organization_id FK "事業者 ID"
    uuid store_id FK "店舗 ID"
    text actor_kind "操作者の区分"
    uuid actor_id "操作者 ID"
    text actor_name "操作者名"
    uuid on_behalf_of "実行を指示した人 ID"
  }
  business_export_logs["データ出力の履歴（business.export_logs）"] {
    bigint id PK "出力履歴 ID"
    uuid organization_id FK "事業者 ID"
    uuid store_id FK "店舗 ID"
    uuid member_id FK "所属メンバー ID"
    text kind "データの種類"
    date period_from "対象期間の開始日"
    date period_to "対象期間の終了日"
  }
  business_organizations["事業者（business.organizations）"]
  business_members["メンバー（business.members）"]
  business_members |o--o{ business_alert_recipients : "所属メンバー ID"
  business_organizations ||--o{ business_alert_recipients : "事業者 ID"
  business_members |o--o{ business_alert_deliveries : "所属メンバー ID"
  business_organizations ||--o{ business_alert_deliveries : "事業者 ID"
  business_alert_recipients |o--o{ business_alert_deliveries : "通知の宛先 ID"
  business_members |o--o{ business_push_subscriptions : "所属メンバー ID"
  business_operators |o--o{ business_support_threads : "運営の担当者 ID"
  business_organizations ||--o{ business_support_threads : "事業者 ID"
  business_support_threads ||--o{ business_support_messages : "問い合わせ ID"
  business_support_threads |o--o{ business_support_grants : "問い合わせ ID"
  business_operators |o--o{ business_leads : "担当の運営者 ID"
  business_organizations ||--o{ business_audit_logs : "事業者 ID"
  business_members |o--o{ business_export_logs : "所属メンバー ID"
  business_organizations ||--o{ business_export_logs : "事業者 ID"
```

## 領域: メニュー・店舗ページ

一般向けアプリに表示する料理・写真・店舗の情報。

### メニュー

店舗が登録した品目と、一覧を区切る見出しを持つ。写真・動画は利用者の投稿と同じ表に置き、品目に対応させる。運営が掲載を停止した写真と投稿は、別の表に記録する。

```mermaid
erDiagram
  public_restaurant_menu_sections["メニュー分類（restaurant_menu_sections）"] {
    uuid id PK "メニュー分類 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid owner_store_id "登録元の店舗 ID"
    text name "分類名"
    jsonb translations "翻訳"
    integer sort_order "表示順"
  }
  public_restaurant_menu_items["メニュー品目（restaurant_menu_items）"] {
    uuid id PK "メニュー品目 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid section_id FK "メニュー分類 ID"
    text dish_category_id FK "料理カテゴリー ID"
    uuid owner_store_id "登録元の店舗 ID"
    text name "品目名"
    text description "説明"
  }
  public_restaurant_menu_item_options["品目のオプション（restaurant_menu_item_options）"] {
    uuid id PK "オプション ID"
    uuid menu_item_id FK "メニュー品目 ID"
    text kind "オプション区分"
    text name "オプション名"
    bigint price_delta_amount "差額"
    jsonb translations "翻訳"
    integer sort_order "表示順"
  }
  public_restaurant_menu_item_media["品目の写真・動画（restaurant_menu_item_media）"] {
    uuid menu_item_id PK, FK "メニュー品目 ID"
    uuid dish_media_id PK, FK "料理メディア ID"
    text kind "対応の種類"
    integer sort_order "表示順"
    uuid linked_by "対応付けた人の ID"
  }
  public_dish_media["料理メディア（dish_media）"] {
    uuid id PK "料理メディア ID"
    uuid dish_id FK "料理 ID"
    uuid user_id FK "投稿者の利用者 ID"
    text media_path "ファイルの保存先"
    text media_type "メディア区分"
    text thumbnail_path "縮小画像の保存先"
    integer video_duration_ms "動画の長さ"
  }
  public_restaurant_media_stops["運営による掲載停止の記録（restaurant_media_stops）"] {
    uuid id PK "停止の記録 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid owner_store_id "登録元の店舗 ID"
    text media_path "ファイルの保存先"
    text provider "SNS の種類"
    text external_content_id "SNS の投稿 ID"
    text reason "停止の理由"
  }
  public_restaurants["店舗マスター（restaurants）"]
  public_dish_categories["料理カテゴリー（dish_categories）"]
  booking_courses["コース（booking.courses）"]
  public_dishes["店舗ごとの料理（dishes）"]
  public_restaurants ||--o{ public_restaurant_menu_sections : "店舗マスター ID"
  public_dish_categories |o--o{ public_restaurant_menu_items : "料理カテゴリー ID"
  public_restaurants ||--o{ public_restaurant_menu_items : "店舗マスター ID"
  public_restaurant_menu_sections |o--o{ public_restaurant_menu_items : "メニュー分類 ID"
  public_restaurant_menu_items ||--o{ public_restaurant_menu_item_options : "メニュー品目 ID"
  public_dish_media ||--o{ public_restaurant_menu_item_media : "料理メディア ID"
  public_restaurant_menu_items ||--o{ public_restaurant_menu_item_media : "メニュー品目 ID"
  public_dishes ||--o{ public_dish_media : "料理 ID"
  public_restaurants ||--o{ public_restaurant_media_stops : "店舗マスター ID"
  public_restaurant_menu_items |o--o{ booking_courses : "メニュー品目 ID"
```

### 店舗ページ

店舗マスターに、店舗が登録した情報と連絡先を別の表で加える。

```mermaid
erDiagram
  public_restaurants["店舗マスター（restaurants）"] {
    uuid id PK "店舗マスター ID"
    text google_place_id "Google 場所 ID"
    text name "店舗名"
    text name_language_code "店舗名の言語"
    double latitude "緯度"
    double longitude "経度"
    geography location "位置座標"
  }
  public_restaurant_profiles["店舗紹介（restaurant_profiles）"] {
    uuid restaurant_id PK, FK "店舗マスター ID"
    uuid owner_store_id PK "登録元の店舗 ID"
    boolean is_published "公開"
    text headline "見出し"
    text description "紹介文"
    text access_note "アクセスの補足"
    text[] payment_methods "支払方法"
  }
  public_restaurant_photos["店舗写真（restaurant_photos）"] {
    uuid id PK "店舗写真 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid owner_store_id "登録元の店舗 ID"
    text kind "写真区分"
    text image_path "画像の保存先"
    integer width "幅"
    integer height "高さ"
  }
  public_restaurant_news["お知らせ（restaurant_news）"] {
    uuid id PK "お知らせ ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid owner_store_id "登録元の店舗 ID"
    text title "件名"
    text body "本文"
    text image_path "画像の保存先"
    jsonb translations "翻訳"
  }
  public_restaurant_social_accounts["店舗の公式 SNS（restaurant_social_accounts）"] {
    uuid id PK "公式 SNS ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid owner_store_id "登録元の店舗 ID"
    text platform "SNS の種類"
    text handle "アカウント名"
    text url "URL"
    text external_account_id "SNS 側の ID"
  }
  public_restaurant_featured_media["店舗の掲載投稿（restaurant_featured_media）"] {
    uuid owner_store_id PK "登録元の店舗 ID"
    uuid dish_media_id PK, FK "料理メディア ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid social_account_id FK "公式 SNS ID"
    smallint pinned_order "固定表示の順"
    boolean is_published "公開"
    uuid added_by "追加者 ID"
  }
  public_restaurant_replies["店舗からの返信（restaurant_replies）"] {
    uuid id PK "返信 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid dish_media_id FK "料理メディア ID"
    uuid dish_review_id FK "料理レビュー ID"
    uuid owner_store_id "登録元の店舗 ID"
    text body "本文"
    boolean is_published "公開"
  }
  public_restaurant_hours_exceptions["特別営業日（restaurant_hours_exceptions）"] {
    uuid restaurant_id PK, FK "店舗マスター ID"
    text source PK "情報の出所"
    date exception_date PK "対象日"
    smallint slot_no PK "営業時間帯の番号"
    boolean is_closed "休業"
    time opens_at "開店時刻"
    time closes_at "閉店時刻"
  }
  public_restaurant_links["店舗の連絡先・リンク（restaurant_links）"] {
    uuid restaurant_id PK, FK "店舗マスター ID"
    text kind PK "連絡先の種類"
    text value PK "連絡先"
    text source "情報の出所"
    timestamptz fetched_at "取得日時"
    timestamptz hidden_at "非表示にした日時"
    timestamptz checked_at "確認日時"
  }
  public_restaurant_reports["店舗情報の誤り報告（restaurant_reports）"] {
    uuid id PK "報告 ID"
    uuid restaurant_id FK "店舗マスター ID"
    uuid reporter_user_id "報告者の利用者 ID"
    text field "報告項目"
    text proposed_value "正しい値"
    text status "処理状態"
    timestamptz resolved_at "処理日時"
  }
  public_dish_media["料理メディア（dish_media）"]
  public_dish_reviews["料理レビュー（dish_reviews）"]
  business_stores["店舗（business.stores）"]
  public_restaurants ||--o{ public_restaurant_profiles : "店舗マスター ID"
  public_restaurants ||--o{ public_restaurant_photos : "店舗マスター ID"
  public_restaurants ||--o{ public_restaurant_news : "店舗マスター ID"
  public_restaurants ||--o{ public_restaurant_social_accounts : "店舗マスター ID"
  public_dish_media ||--o{ public_restaurant_featured_media : "料理メディア ID"
  public_restaurants ||--o{ public_restaurant_featured_media : "店舗マスター ID"
  public_restaurant_social_accounts |o--o{ public_restaurant_featured_media : "公式 SNS ID"
  public_dish_media |o--o{ public_restaurant_replies : "料理メディア ID"
  public_dish_reviews |o--o{ public_restaurant_replies : "料理レビュー ID"
  public_restaurants ||--o{ public_restaurant_replies : "店舗マスター ID"
  public_restaurants ||--o{ public_restaurant_hours_exceptions : "店舗マスター ID"
  public_restaurants ||--o{ public_restaurant_links : "店舗マスター ID"
  public_restaurants ||--o{ public_restaurant_reports : "店舗マスター ID"
  public_restaurants |o--o{ business_stores : "店舗マスター ID"
```

### 営業時間

曜日ごとの営業時間を店舗マスターに対応させ、休業と時間の変更を特定日で上書きする。

```mermaid
erDiagram
  public_restaurant_opening_hours["通常の営業時間（restaurant_opening_hours）"] {
    uuid restaurant_id PK, FK "店舗マスター ID"
    text source PK "情報の出所"
    smallint day_of_week PK "曜日"
    time opens_at PK "開店時刻"
    time closes_at "閉店時刻"
    boolean crosses_midnight "翌日までの営業"
    timestamptz fetched_at "取得日時"
  }
  public_restaurant_hours_exceptions["特別営業日（restaurant_hours_exceptions）"] {
    uuid restaurant_id PK, FK "店舗マスター ID"
    text source PK "情報の出所"
    date exception_date PK "対象日"
    smallint slot_no PK "営業時間帯の番号"
    boolean is_closed "休業"
    time opens_at "開店時刻"
    time closes_at "閉店時刻"
  }
  public_restaurants["店舗マスター（restaurants）"]
  public_restaurants ||--o{ public_restaurant_opening_hours : "店舗マスター ID"
  public_restaurants ||--o{ public_restaurant_hours_exceptions : "店舗マスター ID"
```

## 領域: 料理・投稿

料理カテゴリー、店舗ごとの料理、写真・動画、レビュー、投票。

### 料理と投稿

店舗と料理カテゴリーの組み合わせごとに料理を持ち、写真・動画とレビューを対応させる。コメントは、レビューに対応させる。

```mermaid
erDiagram
  public_dish_categories["料理カテゴリー（dish_categories）"] {
    text id PK "料理カテゴリー ID"
    text label_en "英語名"
    jsonb labels "言語ごとの名称"
    text image_url "画像 URL"
    text[] tags "上位カテゴリー"
    text macro_genre_qid "大分類 ID"
    timestamptz synced_at "最終同期日時"
  }
  public_dishes["店舗ごとの料理（dishes）"] {
    uuid id PK "料理 ID"
    uuid restaurant_id FK "店舗マスター ID"
    text category_id FK "料理カテゴリー ID"
    timestamptz synced_at "最終同期日時"
  }
  public_dish_media["料理メディア（dish_media）"] {
    uuid id PK "料理メディア ID"
    uuid dish_id FK "料理 ID"
    uuid user_id FK "投稿者の利用者 ID"
    text media_path "ファイルの保存先"
    text media_type "メディア区分"
    text thumbnail_path "縮小画像の保存先"
    integer video_duration_ms "動画の長さ"
  }
  public_dish_reviews["料理レビュー（dish_reviews）"] {
    uuid id PK "料理レビュー ID"
    uuid dish_id FK "料理 ID"
    uuid user_id FK "投稿者の利用者 ID"
    text comment "コメント"
    tsvector comment_tsv "検索用データ"
    text original_language_code "元の言語コード"
    smallint rating "評価"
  }
  public_dish_review_comments["レビューへのコメント（dish_review_comments）"] {
    uuid id PK "コメント ID"
    uuid dish_review_id FK "料理レビュー ID"
    uuid user_id FK "利用者 ID"
    uuid parent_comment_id FK "返信先のコメント ID"
    uuid owner_store_id "店舗 ID"
    text body "本文"
    uuid written_by "書いた人の ID"
  }
  public_dish_media_likes["投稿へのいいね（dish_media_likes）"] {
    uuid id PK "いいね ID"
    uuid dish_media_id FK "料理メディア ID"
    uuid user_id FK "利用者 ID"
  }
  public_restaurants["店舗マスター（restaurants）"]
  public_users["利用者（users）"]
  public_dish_categories ||--o{ public_dishes : "料理カテゴリー ID"
  public_restaurants ||--o{ public_dishes : "店舗マスター ID"
  public_dishes ||--o{ public_dish_media : "料理 ID"
  public_users |o--o{ public_dish_media : "投稿者の利用者 ID"
  public_dishes ||--o{ public_dish_reviews : "料理 ID"
  public_users |o--o{ public_dish_reviews : "投稿者の利用者 ID"
  public_dish_reviews ||--o{ public_dish_review_comments : "料理レビュー ID"
  public_users |o--o{ public_dish_review_comments : "利用者 ID"
  public_dish_media ||--o{ public_dish_media_likes : "料理メディア ID"
  public_users ||--o{ public_dish_media_likes : "利用者 ID"
```

### 料理カテゴリー

料理の種類ごとに、別表記・紹介文・特徴を持つ。

```mermaid
erDiagram
  public_dish_categories["料理カテゴリー（dish_categories）"] {
    text id PK "料理カテゴリー ID"
    text label_en "英語名"
    jsonb labels "言語ごとの名称"
    text image_url "画像 URL"
    text[] tags "上位カテゴリー"
    text macro_genre_qid "大分類 ID"
    timestamptz synced_at "最終同期日時"
  }
  public_dish_category_variants["料理カテゴリーの別表記（dish_category_variants）"] {
    uuid id PK "別表記 ID"
    text dish_category_id FK "料理カテゴリー ID"
    text surface_form "表記"
    text source "出所"
  }
  public_dish_category_localized_text["料理カテゴリーの紹介文（dish_category_localized_text）"] {
    text dish_category_id PK, FK "料理カテゴリー ID"
    text locale PK "言語"
    text topic_title "題名"
    text tagline "紹介文"
    timestamptz synced_at "同期日時"
  }
  public_dish_category_features["料理カテゴリーの特徴（dish_category_features）"] {
    text dish_category_id PK, FK "料理カテゴリー ID"
    text feature_type PK "特徴の種類"
    text feature_key PK "特徴の項目"
    double score "特徴の強さ"
    timestamptz synced_at "同期日時"
  }
  public_dishes["店舗ごとの料理（dishes）"]
  public_dish_categories ||--o{ public_dish_category_variants : "料理カテゴリー ID"
  public_dish_categories ||--o{ public_dish_category_localized_text : "料理カテゴリー ID"
  public_dish_categories ||--o{ public_dish_category_features : "料理カテゴリー ID"
  public_dish_categories ||--o{ public_dishes : "料理カテゴリー ID"
```

### 投稿の閲覧と埋め込み

投稿ごとに、表示・視聴の記録と累計、SNS の公式の埋め込みの情報を持つ。

```mermaid
erDiagram
  public_dish_media["料理メディア（dish_media）"] {
    uuid id PK "料理メディア ID"
    uuid dish_id FK "料理 ID"
    uuid user_id FK "投稿者の利用者 ID"
    text media_path "ファイルの保存先"
    text media_type "メディア区分"
    text thumbnail_path "縮小画像の保存先"
    integer video_duration_ms "動画の長さ"
  }
  public_dish_media_impressions["投稿の表示記録（dish_media_impressions）"] {
    uuid id PK "表示記録 ID"
    uuid dish_media_id FK "料理メディア ID"
    uuid user_id "利用者 ID"
    uuid session_id "閲覧の識別子"
    text source "表示した場所"
  }
  public_dish_media_views["投稿の視聴記録（dish_media_views）"] {
    uuid id PK "視聴記録 ID"
    uuid impression_id FK "表示記録 ID"
    uuid dish_media_id FK "料理メディア ID"
    uuid user_id "利用者 ID"
    timestamp_with_time_zone started_at "視聴の開始日時"
    integer watch_ms "視聴時間"
    boolean is_completed "視聴の完了"
  }
  public_dish_media_analysis_results["投稿の累計（dish_media_analysis_results）"] {
    uuid dish_media_id PK, FK "料理メディア ID"
    bigint impr_total "表示の累計"
    bigint view_total "視聴の累計"
    bigint skip_total "スキップの累計"
    bigint completion_total "視聴完了の累計"
    bigint watch_ms_total "視聴時間の累計"
    bigint save_total "保存の累計"
  }
  public_dish_media_external_embeddings["SNS の投稿の埋め込み（dish_media_external_embeddings）"] {
    uuid dish_media_id PK, FK "料理メディア ID"
    uuid dish_id FK "料理 ID"
    text provider "SNS の種類"
    text external_content_id "SNS の投稿 ID"
    text canonical_url "投稿の URL"
    text embed_status "投稿の状態"
    timestamp_with_time_zone last_verified_at "状態の確認日時"
  }
  public_dishes["店舗ごとの料理（dishes）"]
  public_dishes ||--o{ public_dish_media : "料理 ID"
  public_dish_media ||--o{ public_dish_media_impressions : "料理メディア ID"
  public_dish_media ||--o{ public_dish_media_views : "料理メディア ID"
  public_dish_media_impressions |o--o{ public_dish_media_views : "表示記録 ID"
  public_dish_media ||--o| public_dish_media_analysis_results : "料理メディア ID"
  public_dish_media ||--o| public_dish_media_external_embeddings : "料理メディア ID・料理 ID"
```

### グループ投票

複数人で料理を選ぶ投票の、候補・参加者・回答を持つ。

```mermaid
erDiagram
  public_dish_category_group_vote_sessions["グループ投票（dish_category_group_vote_sessions）"] {
    uuid id PK "グループ投票 ID"
    uuid host_user_id "作成者の利用者 ID"
    text share_token "共有リンクの識別子"
    jsonb search_context "検索の条件"
    text idempotency_key "重複防止キー"
  }
  public_dish_category_group_vote_candidates["グループ投票の候補（dish_category_group_vote_candidates）"] {
    uuid id PK "候補 ID"
    uuid session_id FK "グループ投票 ID"
    text dish_category_id FK "料理カテゴリー ID"
    text display_name "料理名"
    text tagline "紹介文"
    text image_url "画像の URL"
    uuid[] dish_media_ids "料理メディア ID"
  }
  public_dish_category_group_vote_participants["グループ投票の参加者（dish_category_group_vote_participants）"] {
    uuid id PK "参加者 ID"
    uuid session_id FK "グループ投票 ID"
    uuid user_id "利用者 ID"
    text display_name "表示名"
    text comment "コメント"
  }
  public_dish_category_group_vote_candidate_votes["グループ投票の回答（dish_category_group_vote_candidate_votes）"] {
    uuid participant_id PK, FK "参加者 ID"
    uuid candidate_id PK, FK "候補 ID"
    text reaction "回答"
  }
  public_dish_categories["料理カテゴリー（dish_categories）"]
  public_dish_categories ||--o{ public_dish_category_group_vote_candidates : "料理カテゴリー ID"
  public_dish_category_group_vote_sessions ||--o{ public_dish_category_group_vote_candidates : "グループ投票 ID"
  public_dish_category_group_vote_sessions ||--o{ public_dish_category_group_vote_participants : "グループ投票 ID"
  public_dish_category_group_vote_candidates ||--o{ public_dish_category_group_vote_candidate_votes : "候補 ID"
  public_dish_category_group_vote_participants ||--o{ public_dish_category_group_vote_candidate_votes : "参加者 ID"
```

## 領域: 利用者・通知

一般向けアプリの利用者、反応、通報、通知、共有。

### 利用者と反応

利用者と、投稿・レビュー・料理カテゴリーへの反応、通報、協力の回答、共有リンクを持つ。

```mermaid
erDiagram
  public_users["利用者（users）"] {
    uuid id PK "利用者 ID"
    citext username "ユーザー名"
    text display_name "表示名"
    text bio "自己紹介"
    timestamptz last_login_at "最終ログイン日時"
    text avatar_path "プロフィール画像"
    text preferred_locale "既定の言語"
  }
  public_reactions["利用者の反応（reactions）"] {
    uuid id PK "反応 ID"
    uuid user_id "利用者 ID"
    text target_type "対象の種類"
    text target_id "対象の ID"
    text action_type "反応の種類"
    jsonb meta "追加の情報"
    text created_version "アプリの版"
  }
  public_content_reports["投稿・レビュー・コメントの通報（content_reports）"] {
    uuid id PK "通報 ID"
    text target_type "通報対象の種類"
    uuid target_id "通報対象の ID"
    uuid reporter_user_id "通報者の利用者 ID"
    text reason_code "通報理由"
    text reason_text "理由の詳細"
    text status "処理状態"
  }
  public_contribution_tasks["利用者の協力の回答（contribution_tasks）"] {
    uuid id PK "回答 ID"
    text type "協力の種類"
    text task_key "企画の識別子"
    text target_type "対象の種類"
    text target_id "対象の ID"
    jsonb payload "提示した内容"
    jsonb result "回答の内容"
  }
  public_share_links["共有リンク（share_links）"] {
    uuid id PK "共有リンク ID"
    bytea token_digest "識別子のハッシュ"
    smallint schema_version "内容の形式の版"
    text target_type "対象の種類"
    text target_id "対象の ID"
    jsonb target_params "対象の追加情報"
    text preview_locale "表示の言語"
  }
  public_dish_media["料理メディア（dish_media）"]
  public_dish_reviews["料理レビュー（dish_reviews）"]
  public_users |o--o{ public_dish_media : "投稿者の利用者 ID"
  public_users |o--o{ public_dish_reviews : "投稿者の利用者 ID"
```

### 通知

アプリ内通知と受取人、既読の位置、受信の設定、通知先の端末を持つ。

```mermaid
erDiagram
  public_notifications["アプリ内通知（notifications）"] {
    uuid id PK "通知 ID"
    text action_type "通知の契機"
    text target_table "通知対象の種類"
    uuid target_id "通知対象の ID"
    uuid[] actor_ids "操作した利用者 ID"
    text idempotency_key "重複防止キー"
  }
  public_notification_recipients["通知の受取人（notification_recipients）"] {
    uuid notification_id PK, FK "通知 ID"
    uuid recipient_id PK "受取人の利用者 ID"
    timestamptz thread_updated_at "通知の更新日時"
    uuid last_pushed_actor_id "最終配信の操作者 ID"
    timestamptz last_pushed_at "最終配信日時"
  }
  public_user_notification_cursors["通知の既読の位置（user_notification_cursors）"] {
    uuid user_id PK "利用者 ID"
    timestamptz last_read_at "最終確認日時"
  }
  public_user_notification_preferences["通知の受信設定（user_notification_preferences）"] {
    uuid user_id PK "利用者 ID"
    text category PK "通知の種類"
    boolean enabled "受信の設定"
  }
  public_user_device_tokens["通知先の端末（user_device_tokens）"] {
    uuid user_id PK "利用者 ID"
    text expo_push_token PK "通知先の識別子"
  }
  public_notifications ||--o{ public_notification_recipients : "通知 ID"
```

## 領域: 決済・利用料

予約の事前決済と、店舗へ請求する利用料。

### 予約の事前決済

事前決済・デポジット・キャンセル料の受け取りと返金を記録する。カード番号は保存しない。

```mermaid
erDiagram
  payments_accounts["決済の受取口座（payments.accounts）"] {
    uuid id PK "受取口座 ID"
    uuid organization_id FK "事業者 ID"
    text provider "決済会社"
    text provider_account_id "決済会社の口座 ID"
    boolean is_live "本番口座か"
    text onboarding_status "審査の状態"
    boolean can_charge "決済の可否"
  }
  payments_store_accounts["店舗の受取口座（payments.store_accounts）"] {
    uuid store_id PK, FK "店舗 ID"
    uuid account_id FK "受取口座 ID"
    timestamptz linked_at "割り当て日時"
  }
  payments_reservation_policies["予約の決済規則（payments.reservation_policies）"] {
    uuid id PK "決済規則 ID"
    uuid store_id FK "店舗 ID"
    uuid policy_key "規則の共通 ID"
    integer version "版番号"
    text name "規則の名称"
    text kind "規則の種類"
    jsonb conditions "適用条件"
  }
  payments_payments["決済（payments.payments）"] {
    uuid id PK "決済 ID"
    uuid store_id FK "店舗 ID"
    uuid account_id FK "受取口座 ID"
    uuid parent_payment_id FK "元の決済 ID"
    uuid policy_id FK "予約の決済規則 ID"
    text purpose "決済の目的"
    uuid ref_id "対象の ID"
  }
  payments_refunds["返金（payments.refunds）"] {
    uuid id PK "返金 ID"
    uuid payment_id FK "決済 ID"
    text provider_refund_id "決済会社の返金 ID"
    bigint amount_minor "返金額"
    text status "返金の状態"
    text reason "返金の理由"
    uuid requested_by "依頼者 ID"
  }
  payments_disputes["支払いの異議申立て（payments.disputes）"] {
    uuid id PK "異議申立て ID"
    uuid payment_id FK "決済 ID"
    text provider_dispute_id "決済会社の異議 ID"
    bigint amount_minor "異議の金額"
    text status "異議の状態"
    text reason "異議の理由"
    timestamptz evidence_due_at "反論の提出期限"
  }
  payments_operations["決済会社への依頼（payments.operations）"] {
    uuid id PK "依頼 ID"
    uuid payment_id FK "決済 ID"
    text kind "依頼の種類"
    text idempotency_key "重複防止キー"
    bigint amount_minor "金額"
    text status "依頼の状態"
    uuid requested_by "依頼者 ID"
  }
  payments_provider_events["決済会社からの通知（payments.provider_events）"] {
    text id PK "通知 ID"
    text provider "決済会社"
    text type "通知の種類"
    text account_id "決済会社の口座 ID"
    boolean is_live "本番の通知か"
    jsonb payload "通知の本文"
    timestamptz received_at "受信日時"
  }
  business_organizations["事業者（business.organizations）"]
  business_stores["店舗（business.stores）"]
  business_organizations ||--o{ payments_accounts : "事業者 ID"
  payments_accounts ||--o{ payments_store_accounts : "受取口座 ID"
  business_stores ||--o| payments_store_accounts : "店舗 ID"
  business_stores ||--o{ payments_reservation_policies : "店舗 ID"
  payments_accounts |o--o{ payments_payments : "受取口座 ID"
  payments_reservation_policies |o--o{ payments_payments : "予約の決済規則 ID"
  business_stores ||--o{ payments_payments : "店舗 ID"
  payments_payments ||--o{ payments_refunds : "決済 ID"
  payments_payments ||--o{ payments_disputes : "決済 ID"
  payments_payments ||--o{ payments_operations : "決済 ID"
```

### 利用料と請求

料金の版、契約、利用実績、請求書を分けて持つ。料金を改定しても過去の請求は変わらない。

```mermaid
erDiagram
  payments_plan_versions["料金プランの版（payments.plan_versions）"] {
    uuid id PK "料金プランの版 ID"
    text plan_code "プランコード"
    integer version "版番号"
    text name "プラン名"
    boolean is_public "公開中か"
    char currency "通貨"
    jsonb recurring_items "月額の項目"
  }
  payments_price_agreements["個別の料金条件（payments.price_agreements）"] {
    uuid id PK "個別条件 ID"
    uuid store_id FK "店舗 ID"
    text applies_to "対象の項目"
    bigint amount_minor "調整額"
    text label "明細での表示名"
    text reason "理由"
    date effective_from "適用開始日"
  }
  payments_subscriptions["利用契約（payments.subscriptions）"] {
    uuid id PK "利用契約 ID"
    uuid organization_id FK "事業者 ID"
    uuid store_id FK "店舗 ID"
    uuid plan_version_id FK "料金プランの版 ID"
    text status "契約の状態"
    text[] enabled_items "追加した項目"
    timestamptz trial_ends_at "試用の終了日時"
  }
  payments_invoices["利用料の請求書（payments.invoices）"] {
    uuid id PK "請求書 ID"
    uuid organization_id FK "事業者 ID"
    date period_start "請求期間の開始日"
    date period_end "請求期間の終了日"
    text status "請求書の状態"
    char currency "通貨"
    bigint subtotal_minor "小計（税抜）"
  }
  payments_invoice_lines["請求書の明細（payments.invoice_lines）"] {
    uuid id PK "請求明細 ID"
    uuid invoice_id FK "請求書 ID"
    uuid store_id FK "店舗 ID"
    uuid subscription_id FK "利用契約 ID"
    text item "項目コード"
    text rule "割引・調整の規則"
    text name "明細の名称"
  }
  payments_usage_records["従量の利用実績（payments.usage_records）"] {
    bigint id PK "利用実績 ID"
    uuid store_id FK "店舗 ID"
    text item "項目コード"
    bigint quantity "数量"
    timestamptz occurred_at "利用日時"
    text source_key "発生元のキー"
  }
  payments_credit_ledger["利用料の減額台帳（payments.credit_ledger）"] {
    bigint id PK "減額 ID"
    uuid store_id FK "店舗 ID"
    date period_start "対象の請求期間"
    text kind "減額の種類"
    bigint amount_minor "金額"
    uuid source_id "発生元 ID"
    text idempotency_key "重複防止キー"
  }
  payments_billing_customers["請求先（payments.billing_customers）"] {
    uuid organization_id PK, FK "事業者 ID"
    text provider "決済会社"
    text provider_customer_id "支払者 ID"
    text payment_method "支払方法"
    text card_brand "カードの種類"
    text card_last4 "カード番号の下 4 桁"
    text billing_name "請求先の名称"
  }
  payments_eligibility_snapshots["割引条件の日次判定（payments.eligibility_snapshots）"] {
    uuid store_id PK, FK "店舗 ID"
    date date PK "判定日"
    text rule PK "割引規則"
    boolean is_met "条件を満たしたか"
    boolean is_excused "免除日か"
    jsonb detail "判定の内訳"
  }
  payments_tax_rates["消費税率（payments.tax_rates）"] {
    char country PK "国"
    text category PK "税区分"
    date valid_from PK "適用開始日"
    integer rate_bp "税率"
  }
  business_organizations["事業者（business.organizations）"]
  business_stores["店舗（business.stores）"]
  business_stores ||--o{ payments_price_agreements : "店舗 ID"
  business_organizations ||--o{ payments_subscriptions : "事業者 ID"
  payments_plan_versions ||--o{ payments_subscriptions : "料金プランの版 ID"
  business_stores ||--o{ payments_subscriptions : "店舗 ID"
  business_organizations ||--o{ payments_invoices : "事業者 ID"
  payments_invoices ||--o{ payments_invoice_lines : "請求書 ID"
  business_stores |o--o{ payments_invoice_lines : "店舗 ID"
  payments_subscriptions |o--o{ payments_invoice_lines : "利用契約 ID"
  business_stores ||--o{ payments_usage_records : "店舗 ID"
  business_stores ||--o{ payments_credit_ledger : "店舗 ID"
  business_organizations ||--o| payments_billing_customers : "事業者 ID"
  business_stores ||--o{ payments_eligibility_snapshots : "店舗 ID"
```

## 領域: 電話の自動応対

電話の受付、会話の記録、予約の登録（提供準備中）。

### 電話の自動応対

1 回の通話に、発話・復唱の確認・予約の操作を対応させる。

```mermaid
erDiagram
  voice_phone_numbers["自動応対の電話番号（voice.phone_numbers）"] {
    uuid id PK "電話番号 ID"
    uuid store_id FK "店舗 ID"
    text phone_e164 "電話番号"
    text provider "回線の提供元"
    text status "番号の状態"
    timestamptz forwarding_verified_at "転送の確認日時"
  }
  voice_voice_settings["自動応対の設定（voice.voice_settings）"] {
    uuid store_id PK, FK "店舗 ID"
    boolean is_enabled "有効か"
    timestamptz paused_until "一時停止の期限"
    text confirm_mode "予約の確定方法"
    text greeting_name "名乗る店舗名"
    text greeting_extra "冒頭の追加案内"
    integer max_party "受付人数の上限"
  }
  voice_calls["通話（voice.calls）"] {
    uuid id PK "通話 ID"
    uuid store_id FK "店舗 ID"
    uuid reservation_id FK "予約 ID"
    text channel "通話の経路"
    text mode "応対の方式"
    text ledger "予約台帳の区分"
    text provider "音声モデルの提供元"
  }
  voice_turns["通話の発話（voice.turns）"] {
    uuid id PK "発話 ID"
    uuid call_id FK "通話 ID"
    integer seq "通話内の順番"
    text speaker "話者"
    text text "発話の内容"
    boolean is_interrupted "中断されたか"
    integer started_ms "発話の開始時刻"
  }
  voice_tool_calls["予約操作の実行記録（voice.tool_calls）"] {
    uuid id PK "操作 ID"
    uuid call_id FK "通話 ID"
    integer seq "通話内の順番"
    text name "操作名"
    jsonb args "操作の入力"
    jsonb result "操作の結果"
    boolean is_ok "成功したか"
  }
  voice_readbacks["予約内容の復唱（voice.readbacks）"] {
    uuid id PK "復唱 ID"
    uuid call_id FK "通話 ID"
    uuid accepted_turn_id FK "同意した発話 ID"
    text kind "手続きの種類"
    jsonb snapshot "復唱した予約内容"
    text text "復唱の文章"
    text status "復唱の状態"
  }
  voice_provider_rates["音声応対の単価（voice.provider_rates）"] {
    text provider PK "提供元"
    text model PK "モデル名"
    text meter PK "計測項目"
    date effective_from PK "適用開始日"
    text unit "単価の単位"
    numeric amount "単価"
    char currency "通貨"
  }
  business_stores["店舗（business.stores）"]
  booking_reservations["予約（booking.reservations）"]
  business_stores ||--o{ voice_phone_numbers : "店舗 ID"
  business_stores ||--o| voice_voice_settings : "店舗 ID"
  booking_reservations |o--o{ voice_calls : "予約 ID"
  business_stores ||--o{ voice_calls : "店舗 ID"
  voice_calls ||--o{ voice_turns : "通話 ID"
  voice_calls ||--o{ voice_tool_calls : "通話 ID"
  voice_turns |o--o{ voice_readbacks : "同意した発話 ID"
  voice_calls ||--o{ voice_readbacks : "通話 ID"
```

## 領域: 運用の設定

アプリの設定値、運営担当者の権限、動作の記録。

### 運用の設定

アプリの設定値と変更の履歴、運営担当者の権限、生成 AI への指示文を持つ。

```mermaid
erDiagram
  public_config["動作設定（config）"] {
    text key PK "設定キー"
    text value "設定値"
    text description "説明"
    text updated_by "更新者"
  }
  public_static_master_changes["マスタ変更履歴（static_master_changes）"] {
    bigint id PK "変更履歴 ID"
    text table_name "対象の表名"
    text operation "操作区分"
    jsonb before "変更前の内容"
    jsonb after "変更後の内容"
    text changed_by "変更者"
    timestamptz changed_at "変更日時"
  }
  public_roles["ロール（roles）"] {
    uuid id PK "ロール ID"
    text name "ロール名"
    text description "説明"
    text updated_by "更新者"
  }
  public_permissions["権限（permissions）"] {
    uuid id PK "権限 ID"
    text name "権限名"
    text description "説明"
    text updated_by "更新者"
  }
  public_role_permissions["ロールと権限の対応（role_permissions）"] {
    uuid role_id PK, FK "ロール ID"
    uuid permission_id PK, FK "権限 ID"
    text updated_by "更新者"
  }
  public_user_roles["利用者のロール（user_roles）"] {
    uuid user_id PK "利用者 ID"
    uuid role_id PK, FK "ロール ID"
    text updated_by "更新者"
  }
  public_prompt_families["プロンプト分類（prompt_families）"] {
    text id PK "プロンプト分類 ID"
    text name "分類名"
    text description "説明"
    prompt_families_purpose purpose "用途区分"
    integer weight "利用優先度"
    text updated_by "更新者"
  }
  public_prompt_variants["プロンプト改訂版（prompt_variants）"] {
    text id PK "プロンプト改訂版 ID"
    text family_id FK "プロンプト分類 ID"
    integer variant_number "版番号"
    text prompt_text "指示文"
    text improvement_note "改善内容"
    text created_by "作成者"
    jsonb metadata "付加情報"
  }
  public_prompt_usages["生成 AI の利用記録（prompt_usages）"] {
    text id PK "利用記録 ID"
    text family_id "プロンプト分類 ID"
    text variant_id "プロンプト改訂版 ID"
    text target_type "作成の対象"
    text target_id "処理の追跡 ID"
    text generated_text "作成した文章"
    text used_prompt_text "使用した指示文"
  }
  public_permissions ||--o{ public_role_permissions : "権限 ID"
  public_roles ||--o{ public_role_permissions : "ロール ID"
  public_roles ||--o{ public_user_roles : "ロール ID"
  public_prompt_families ||--o{ public_prompt_variants : "プロンプト分類 ID"
```

### 動作の記録

アプリの操作、API の処理、外部 API の呼び出しの記録を持つ。現在の記録先は BigQuery である。

```mermaid
erDiagram
  public_frontend_event_logs["アプリの操作記録（frontend_event_logs）"] {
    text id PK "記録 ID"
    uuid user_id "利用者 ID"
    text event_name "出来事の名称"
    frontend_event_logs_error_level error_level "重要度"
    text path_name "画面のパス"
    text payload "追加の情報"
    text created_app_version "アプリの版"
  }
  public_backend_event_logs["API の動作記録（backend_event_logs）"] {
    text id PK "記録 ID"
    text event_name "出来事の名称"
    backend_event_logs_error_level error_level "重要度"
    text function_name "処理の名称"
    uuid user_id "利用者 ID"
    json payload "追加の情報"
    text request_id "処理の追跡 ID"
  }
  public_external_api_logs["外部 API の利用記録（external_api_logs）"] {
    text id PK "記録 ID"
    text request_id "処理の追跡 ID"
    text function_name "呼び出し元の処理"
    text api_name "外部 API の名称"
    text endpoint "呼び出し先のパス"
    text method "HTTP メソッド"
    json request_payload "送信した内容"
  }
```
