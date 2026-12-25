/**
 * #2282 電話のメモから読み取った予約の内容。
 *
 * 【設計】
 * - 1 項目ごとに «確か・要確認・読み取れない» を持つ。要確認には理由とほかの候補が付き、画面はそれを
 *   そのまま示す。推定した値を、確かな値と同じ見た目で渡さない。
 * - ⚠️ 値には客の氏名・電話番号・アレルギーが入る。ログ・Realtime・外部のサービスへ出さない。
 */
import type { CalendarOverride, HolidayRule, ServicePeriod } from "../availability";

export type MemoWhy =
	// 日付
	/** «次の土曜» のように 2 通りに読める */
	| "which_week"
	/** 曜日だけ。直近のその曜日とした */
	| "weekday_only"
	/** 日だけで、今月は過ぎている。次の月とした */
	| "next_month"
	/** 年が書かれておらず、半年以上先になる */
	| "far_ahead"
	/** 日付と曜日（週）が一致しない */
	| "date_mismatch"
	/** 日付が変わった後の営業中の «今日»«明日» */
	| "after_midnight"
	/** «来週»«2 月» だけで、日が決まらない */
	| "date_too_wide"
	| "date_past"
	| "no_such_date"
	// 時刻
	/** 午前・午後の指定が無い。営業時間と照合した */
	| "by_hours"
	/** 昼と夜のどちらの営業時間にも当てはまる */
	| "day_or_night"
	/** 受付時刻の刻みに無い */
	| "off_grid"
	/** その日の営業時間の外 */
	| "outside_hours"
	/** «19 時から 21 時»。来店の時刻だけを読み取った */
	| "time_range"
	// 人数
	/** お子様を含む人数か、別に数えた人数か */
	| "with_children"
	/** 話した人を含む人数か */
	| "with_speaker"
	/** 大人とお子様の合計が、全体の人数と一致しない */
	| "party_mismatch"
	// 氏名・電話番号
	/** 敬称も «お名前» の見出しも無い */
	| "guessed_name"
	/** 敬称の前に別の言葉が続いていて、氏名の始まりを決めきれない */
	| "unclear_name"
	/** 音声の聞き取りでは、氏名の表記と番号を取り違えることがある */
	| "spoken"
	| "phone_short"
	| "phone_long"
	| "phone_prefix"
	// コース・アレルギー
	/** 金額だけが一致した */
	| "by_price"
	/** «おまかせで»。コースの指定か、店舗に任せるという意味か分からない */
	| "course_unclear"
	/** 登録に無いコース */
	| "unknown_course"
	/** 誤ると健康に影響するので、必ず確認する */
	| "allergy"
	/** アレルギーの記載はあるが、品名を特定できない。値は書かれた文 */
	| "allergy_unclear"
	/** アナフィラキシーなど、重い症状の記載がある */
	| "severe"
	// 用件
	/** 予約の変更・キャンセルの記載がある。新規の登録の対象ではないことがある */
	| "not_new"
	// 共通
	/** «21 時に電車» のように、ほかの用件の中に書かれている */
	| "in_remark"
	/** «7 時ごろ»«9 日以降» */
	| "around"
	/** 2 つ以上の値が書かれている */
	| "several"
	/** 規則では読み取れず、補完した値 */
	| "completed";

export type MemoRead<T> =
	| { state: "sure"; value: T }
	/** options は value も含む。1 つなら、ほかの候補は無い */
	| { state: "check"; value: T; options: readonly T[]; why: MemoWhy }
	/** why は «書かれていたが使えない» とき（過去の日付など） */
	| { state: "missing"; why: MemoWhy | null };

export type MemoParty = { partySize: number; childCount: number };

/** 新規の予約ではないと読める用件 */
export type MemoPurpose = "change" | "cancel";

export type BookingMemo = {
	/** 変更・キャンセルの記載。新規の予約のメモなら missing */
	purpose: MemoRead<MemoPurpose>;
	/** 営業日 */
	date: MemoRead<string>;
	/** 営業日の 0:00 からの分 */
	minute: MemoRead<number>;
	party: MemoRead<MemoParty>;
	/** 敬称を除いた、書かれたままの表記 */
	name: MemoRead<string>;
	/** 使える番号は E.164。桁が合わない番号は、書かれた数字のまま */
	phone: MemoRead<string>;
	/** コースの ID。null は席のみ */
	course: MemoRead<string | null>;
	seatTypeId: MemoRead<string>;
	/** 空の配列は «無い» と明記されている */
	allergies: MemoRead<readonly string[]>;
	request: MemoRead<string>;
	/** どの項目にも当てはまらなかった文。書かれたまま、捨てずに担当者へ示す */
	rest: readonly string[];
};
export type MemoKey = Exclude<keyof BookingMemo, "rest">;
export const MEMO_KEYS = [
	"purpose",
	"date",
	"minute",
	"party",
	"name",
	"phone",
	"course",
	"seatTypeId",
	"allergies",
	"request",
] as const satisfies readonly MemoKey[];

/** 読み取りに要る店舗の設定。1 日分の台帳（LedgerState）から作る */
export type MemoStore = {
	timeZone: string;
	dayEndHour: number;
	slotMinutes: number;
	periods: readonly ServicePeriod[];
	/** 営業日 → 臨時休業・特別営業。端末に無い日は、通常の営業時間で照合する */
	overrides: Readonly<Record<string, readonly CalendarOverride[]>>;
	holidayRule: HolidayRule;
	seatTypes: readonly { id: string; name: string }[];
	courses: readonly { id: string; name: string; priceAmount: number | null }[];
};

export type MemoContext = {
	store: MemoStore;
	nowMs: number;
	/** 入力欄で選択している営業日。日付が書かれていないときの営業時間に使う */
	selectedDate: string;
	/** 録音から変換した文か。氏名と電話番号を、必ず確認の対象にする */
	isSpoken?: boolean;
};
