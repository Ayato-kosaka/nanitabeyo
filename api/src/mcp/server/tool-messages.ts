import type { ApiErrorCode } from '@shared/contracts/errors';
import type { MergeCode } from '@shared/domain/ledger/merge';
import type { LedgerReasonCode } from '@shared/domain/ledger/reasons';

/**
 * #2281 操作を受け付けられなかったときに、AI サービスへ返す文。
 *
 * 【設計】AI サービスが次に何をすればよいかを判断できるように、«理由 + 次の手順» で書く。
 * お客様の氏名・連絡先・ほかの予約の内容は入れない（AI サービスの記録に残る）。
 */
export const REASON_TEXT: Readonly<
  Record<
    | LedgerReasonCode
    | 'forbidden'
    | 'id_reused'
    | 'unsupported_version'
    | 'unavailable',
    string
  >
> = {
  web_closed:
    'この時間帯はネット予約の受付対象外です。店舗へ電話してください。',
  party_out_of_range:
    '受付可能な人数の範囲外です。人数を変更するか、店舗へ電話してください。',
  too_far: 'まだ予約の受付を開始していない日です。近い日付を指定してください。',
  too_late: '予約の受付締切を過ぎています。別の日時を指定してください。',
  closed_day: '休業日です。別の日を指定してください。',
  outside_hours: '営業時間外です。空席の一覧にある時刻を指定してください。',
  course_unavailable:
    'このコースは、指定の日時と人数では選択できません。コースか日時を変更してください。',
  course_cutoff:
    'このコースの予約締切を過ぎています。別のコースか日時を指定してください。',
  course_sold_out:
    'このコースは、この日の予定数に達しました。別のコースか日を指定してください。',
  arrival_limit:
    '同じ時刻の来店組数が上限に達しています。別の時刻を指定してください。',
  concurrent_limit:
    '店内の人数が上限に達しています。別の時刻を指定してください。',
  early_min_party:
    'この席は、大人数の予約に限定している期間です。別の席か日時を指定してください。',
  private_hire:
    '貸切の予約が入っている時間帯です。別の日時を指定してください。',
  private_hire_conflict: 'ほかの予約があるため、貸切にできません。',
  kept_for_store: '店舗用に確保している席です。',
  no_table_for_party:
    'この人数で利用できる卓がありません。人数か席の種類を変更してください。',
  full: '満席です。別の日時を指定してください。',
  unavailable:
    '現在、この内容では予約を受け付けられません。店舗へ電話してください。',
  not_found: '対象が見つかりません。一覧を取得し直してください。',
  already_exists: '同じ内容がすでに登録されています。',
  invalid_input: '入力内容に不足か誤りがあります。',
  wrong_service_date: '指定の日付と、予約の日付が異なります。',
  invalid_transition:
    '現在の状態では、この操作を行えません。予約の状態を確認してください。',
  before_start: 'まだこの操作を行える時刻になっていません。',
  media_owned:
    'グルメサイトが管理している予約のため、この操作はできません。グルメサイト側で操作してください。',
  not_editable: '終了した予約は変更できません。',
  merged_away:
    '重複した予約の統合でキャンセルした予約のため、変更できません。統合で残した予約を変更してください。',
  change_deadline_passed: '変更の締切を過ぎています。店舗へ電話してください。',
  payment_open: 'お支払いの処理が完了していないため、操作できません。',
  payment_settled:
    'キャンセル料を受領済みです。店舗管理画面で返金してから操作してください。',
  payment_released:
    'カードの登録が解除されています。お客様に再登録を依頼してください。',
  table_inactive: '利用停止中の卓です。別の卓を指定してください。',
  table_required: '卓を指定してください。',
  table_occupied:
    '指定の卓は、同じ時間帯に別の予約があります。別の卓か時刻を指定してください。',
  table_blocked:
    '指定の卓は、この時間帯は利用できません。別の卓か時刻を指定してください。',
  over_capacity: '指定の卓の定員を超えています。別の卓を指定してください。',
  under_min_party:
    '指定の卓の最少人数に達していません。別の卓を指定してください。',
  tables_not_joinable: '指定の卓は、連結して利用する設定になっていません。',
  turnover_short: '前後の予約と時刻が近接しています。',
  seat_type_mismatch: 'お客様のご希望と異なる席の種類です。',
  not_movable: '移動できない予約が含まれています。',
  plan_stale: '割り当て案の作成後に卓が変更されました。',
  blocks_reservations: 'この時間帯には予約が登録されています。',
  unassigned_remaining: '卓が未定の予約があります。',
  open_reservations: '完了していない予約があります。',
  day_state: 'この日はすでに締めています。店舗管理画面で確認してください。',
  waitlist_closed: 'このキャンセル待ちは、すでに終了しています。',
  duplicate_guest: '同じ電話番号の予約が、この日にすでに登録されています。',
  moves_unconfirmed:
    'ほかの予約の席を移すと受けられます。店舗管理画面で、移動する予約を確認してから登録してください。',
  moves_changed:
    '確認の後に席の割り当てが変わったため、登録していません。空席を再度確認してください。',
  moves_offline:
    '店舗の端末の通信が切れているため、ほかの予約の席を移して登録できません。',
  batch_not_found: '元に戻す対象の操作が見つかりません。',
  batch_changed: 'その後に変更があったため、元に戻せません。',
  forbidden:
    'この操作の権限がありません。店舗の管理者に権限を確認してください。',
  id_reused: '同じ操作を重複して受信しました。予約の状態を確認してください。',
  unsupported_version: 'この操作は、現在の版では受け付けられません。',
};

/** 受け付けたうえで、担当者に知らせること */
export const OUTCOME_TEXT: Partial<Readonly<Record<MergeCode, string>>> = {
  already_done: 'すでに同じ内容が登録されていたため、変更はありません。',
  not_needed: '終了した予約のため、卓の変更は行っていません。',
  fields_merged: 'ほかの担当者の変更と合わせて登録しました。',
  table_moved:
    '指定の卓に別の予約があるため、別の卓に割り当てました。卓を確認してください。',
  unassigned:
    '空いている卓が無いため、未配席で登録しました。卓を指定してください。',
  overlapped: 'ほかの予約と、卓の時間が重なっています。',
  same_phone: '同じ電話番号の予約が、近い時間にもう 1 件あります。',
};

/** 道具の中で起こりうるものだけを書く。無い code は «受け付けられませんでした» と code だけを返す */
export const ERROR_TEXT: Partial<Readonly<Record<ApiErrorCode, string>>> = {
  STORE_NOT_FOUND:
    '店舗が見つかりません。一覧にある店舗の ID を指定してください。',
  RESERVATION_NOT_FOUND:
    '予約が見つかりません。予約の ID か管理用の鍵を確認してください。',
  PERMISSION_DENIED:
    'この操作の権限がありません。店舗の管理者に権限を確認してください。',
  ORGANIZATION_SUSPENDED:
    'この事業者の利用は停止しています。店舗管理画面で確認してください。',
  STORE_CLOSED: '閉店した店舗では、この操作を行えません。',
  HOLD_EXPIRED:
    '席の仮押さえの期限が切れました。prepare_reservation からやり直してください。',
  GUEST_LIMIT_REACHED:
    '同じ連絡先の予約が上限に達しています。店舗へ電話してください。',
  GUEST_EMAIL_REQUIRED:
    'メールアドレスがありません。予約者に確認し、email に指定してください。',
  TERMS_CHANGED:
    'キャンセル料などの条件が変わりました。prepare_reservation で内容を確認し直してください。',
  FEE_CHANGED:
    'キャンセル料が変わりました。金額を確認し直してから操作してください。',
  ANSWERS_INVALID:
    '店舗からの質問への回答に不足があります。get_restaurant の質問を確認し、answers に回答を指定してください。',
  COUPON_NOT_USABLE: 'このクーポンは利用できません。',
  TRY_AGAIN:
    'ほかの操作と重なったため、完了できませんでした。同じ内容で再度実行してください。',
  TOO_MANY_REQUESTS:
    '短時間に多数の操作がありました。1 分ほど待ってから実行してください。',
  SERVICE_UNAVAILABLE:
    '一時的に利用できません。時間を置いて再度実行してください。',
  NOT_CONFIGURED: 'この環境では利用できない機能です。',
};
