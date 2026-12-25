/**
 * #2282 メモの実例の表。左が担当者の書いた文、右が読み取った結果。
 *
 * 右の «?» の後ろは «要確認» の理由と候補、«x» は «書かれていたが使えない» 理由。
 * 理由の無い値は «確か» として画面に出るので、推定した値に «?» が付いていることを確かめる。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { completeMemo, completionRequestOf, readBookingMemo, type BookingMemo, type MemoContext } from "..";
import { formatMinute, toInstant } from "../../serviceDate";
import { SAMPLE_STORE } from "../../voice/sampleStore";

/** 夜 17:00〜23:00（最終入店 21:30）、火曜定休、土日は昼 11:30〜14:00 も。枠 30 分。2027-01-06（水）15:00 */
const CONTEXT: MemoContext = {
	store: SAMPLE_STORE,
	nowMs: toInstant("2027-01-06", 900, "Asia/Tokyo").getTime(),
	selectedDate: "2027-01-06",
};
const read = (text: string, changes: Partial<MemoContext> = {}) => readBookingMemo(text, { ...CONTEXT, ...changes });

type Shown = Partial<Record<keyof BookingMemo, string>>;
const SHOW: { [K in Exclude<keyof BookingMemo, "rest">]?: (value: never) => string } = {
	minute: formatMinute,
	party: ({ partySize, childCount }: { partySize: number; childCount: number }) => `${partySize}(${childCount})`,
	course: (id: string | null) => id ?? "席のみ",
	allergies: (items: readonly string[]) => items.join("・") || "なし",
};
function show({ rest, ...memo }: BookingMemo): Shown {
	const shown: Shown = {};
	for (const [name, item] of Object.entries(memo)) {
		const key = name as keyof typeof memo;
		const text = (SHOW[key] ?? String) as (value: unknown) => string;
		if (item.state === "sure") shown[key] = text(item.value);
		else if (item.state === "check") {
			const options = item.options.length > 1 ? ` ${item.options.map(text).join(" ")}` : "";
			shown[key] = `${text(item.value)}?${item.why}${options}`;
		} else if (item.why) shown[key] = `x${item.why}`;
	}
	return rest.length > 0 ? { ...shown, rest: rest.join("|") } : shown;
}

const EXAMPLES: readonly (readonly [string, Shown])[] = [
	[
		"明日の7時半 大人4人子ども1人 鈴木様 090-0000-1234",
		{ date: "2027-01-07", minute: "19:30?by_hours", party: "5(1)", name: "鈴木", phone: "+819000001234" },
	],
	["来週の金曜 19時 4名 佐藤様", { date: "2027-01-15", minute: "19:00", party: "4(0)", name: "佐藤" }],
	["25日 19時 2名 田中さん", { date: "2027-01-25", minute: "19:00", party: "2(0)", name: "田中" }],
	[
		"1/9(土) 12:00 3名様 タカハシ様 03-0000-1234",
		{ date: "2027-01-09", minute: "12:00", party: "3(0)", name: "タカハシ", phone: "+81300001234" },
	],
	["鈴木様/4名/19時/090-0000-1234", { minute: "19:00", party: "4(0)", name: "鈴木", phone: "+819000001234" }],
	[
		"お名前:鈴木太郎\n日時:1/9 18:30\n人数:4\nTEL:09000001234\nコース:おまかせ8品のコース\n備考:窓側希望、ベビーカーあり",
		{
			date: "2027-01-09",
			minute: "18:30",
			party: "4(0)?with_children",
			name: "鈴木太郎",
			phone: "+819000001234",
			course: "chef8",
			rest: "窓側希望、ベビーカーあり",
		},
	],
	["1月9日 1830 4P 山田様", { date: "2027-01-09", minute: "18:30", party: "4(0)", name: "山田" }],
	["明日 7時 大4小1 佐々木様", { date: "2027-01-07", minute: "19:00?by_hours", party: "5(1)", name: "佐々木" }],
	["19時から21時 6名 金曜日", { date: "2027-01-08?weekday_only", minute: "19:00?time_range", party: "6(0)" }],
	["金曜 19-21時 6名", { date: "2027-01-08?weekday_only", minute: "19:00?time_range", party: "6(0)" }],
	["予約 鈴木 4名 19時 明日", { date: "2027-01-07", minute: "19:00", party: "4(0)", name: "鈴木?guessed_name" }],
	["鈴木 太郎 様 明後日 夜8時 2名", { date: "2027-01-08", minute: "20:00", party: "2(0)", name: "鈴木 太郎" }],
	[
		"大人2名 子ども1名 今週土曜 12時半 渡辺様 080 0000 1234",
		{ date: "2027-01-09", minute: "12:30", party: "3(1)", name: "渡辺", phone: "+818000001234" },
	],
	[
		"次の土曜 7時 4、5人 個室希望 高橋様",
		{
			date: "2027-01-09?which_week 2027-01-09 2027-01-16",
			minute: "19:00?by_hours",
			party: "5(0)?around 4(0) 5(0)",
			name: "高橋",
			seatTypeId: "room",
		},
	],
	["1/9 7pm 2名 Smith様", { date: "2027-01-09", minute: "19:00", party: "2(0)", name: "Smith" }],
	[
		"見本商事の田中様 1/15 19時 8名 接待 個室",
		{
			date: "2027-01-15",
			minute: "19:00",
			party: "8(0)",
			name: "田中",
			seatTypeId: "room",
			request: "接待",
			rest: "見本商事",
		},
	],
	[
		"5000円のコース 4名 1/9 18時 伊藤様",
		{ date: "2027-01-09", minute: "18:00", party: "4(0)", name: "伊藤", course: "season5?by_price" },
	],
	[
		"席のみ 2名 明日19時 小林様",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "小林", course: "席のみ" },
	],
	[
		"季節のコース 2名 明日19時 小林様 えびアレルギー",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "小林", course: "season5", allergies: "えび?allergy" },
	],
	["アレルギー:えび、かに", { allergies: "えび・かに?allergy" }],
	["アレルギーなし 2名", { party: "2(0)", allergies: "なし" }],
	[
		"明日の夜7時に4名で予約したい、名前は鈴木です、電話番号は090-0000-1234です",
		{ date: "2027-01-07", minute: "19:00", party: "4(0)", name: "鈴木", phone: "+819000001234" },
	],
	[
		"明日7時半、大人四名、お子様一名で、鈴木様。お電話番号はゼロキュウゼロのゼロゼロゼロゼロのいちにーさんよん。窓側の席をご希望です。",
		{
			date: "2027-01-07",
			minute: "19:30?by_hours",
			party: "5(1)",
			name: "鈴木",
			phone: "+819000001234?spoken",
			request: "窓側の席をご希望です",
		},
	],
	["2月30日 19時 2名 山本様", { date: "xno_such_date", minute: "19:00", party: "2(0)", name: "山本" }],
	["昨日 19時 2名", { date: "xdate_past", minute: "19:00", party: "2(0)" }],
	["来週 19時 2名 中村様", { date: "xdate_too_wide", minute: "19:00", party: "2(0)", name: "中村" }],
	["5日 19時 2名 中村様", { date: "2027-02-05?next_month", minute: "19:00", party: "2(0)", name: "中村" }],
	["1/9 19:15 2名 中村様", { date: "2027-01-09", minute: "19:00?off_grid 19:00 19:30", party: "2(0)", name: "中村" }],
	["1/9 1時 2名", { date: "2027-01-09", minute: "13:00?by_hours", party: "2(0)" }],
	["1/9 15時 2名", { date: "2027-01-09", minute: "15:00?outside_hours", party: "2(0)" }],
	["火曜 7時 2名", { date: "2027-01-12?weekday_only", minute: "19:00?by_hours", party: "2(0)" }],
	[
		"4名 誕生日ケーキ 1/16 18時 加藤様 ",
		{ date: "2027-01-16", minute: "18:00", party: "4(0)", name: "加藤", request: "誕生日ケーキ" },
	],
	[
		"電話 090-0000-123 吉田様 1/9 19時 2名",
		{ date: "2027-01-09", minute: "19:00", party: "2(0)", name: "吉田", phone: "0900000123?phone_short" },
	],
	["お客様2名 奥様 誕生日", { party: "2(0)", request: "誕生日", rest: "奥様" }],
	[
		"土曜 7時すぎ 2名 吉田様",
		{ date: "2027-01-09?weekday_only", minute: "19:00?around 19:00 19:30", party: "2(0)", name: "吉田" },
	],
	[
		"4人と子ども1人 土曜 19時 吉田様",
		{ date: "2027-01-09?weekday_only", minute: "19:00", party: "5(1)?with_children 4(1) 5(1)", name: "吉田" },
	],
	[
		"1月10日の土曜 19時 2名",
		{ date: "2027-01-10?date_mismatch 2027-01-10 2027-01-09", minute: "19:00", party: "2(0)" },
	],
	[
		"・日時 1/9 19:00\n・人数 4名(うち子1)\n・名前 鈴木様\n・電話 090-0000-1234\n・車椅子1名",
		{ date: "2027-01-09", minute: "19:00", party: "4(1)", name: "鈴木", phone: "+819000001234", request: "車椅子1名" },
	],
	[
		"鈴木様 明日19時 4名 駐車場の場所を後で連絡",
		{ date: "2027-01-07", minute: "19:00", party: "4(0)", name: "鈴木", rest: "駐車場の場所を後で連絡" },
	],
	[
		"080-0000-1234 スズキ様 今日 これから 2名",
		{ date: "2027-01-06", minute: "15:00?outside_hours", party: "2(0)", name: "スズキ", phone: "+818000001234" },
	],
	[
		"+81 90-0000-1234 明日 19:00 2名 鈴木様",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "鈴木", phone: "+819000001234" },
	],
	[
		"0312345678 明日 19:00 2名 鈴木様",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "鈴木", phone: "+81312345678" },
	],
	[
		"五十嵐様 三浦様 明日 19:00 2名",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "五十嵐?several 五十嵐 三浦" },
	],
	[
		"今日20時 1名 カウンター 林様",
		{ date: "2027-01-06", minute: "20:00", party: "1(0)", name: "林", seatTypeId: "counter" },
	],
	[
		"2027年2月14日 17時30分 二名 清水様 記念日",
		{ date: "2027-02-14", minute: "17:30", party: "2(0)", name: "清水", request: "記念日" },
	],
	["明日の午後6時、5人、山口と申します", { date: "2027-01-07", minute: "18:00", party: "5(0)", name: "山口" }],
	[
		"１／９　１９：００　４名　鈴木様　０９０－００００－１２３４",
		{ date: "2027-01-09", minute: "19:00", party: "4(0)", name: "鈴木", phone: "+819000001234" },
	],
	["12/28 19:30 二名 長谷川様", { date: "2027-12-28?far_ahead", minute: "19:30", party: "2(0)", name: "長谷川" }],
	["今度の日曜 お昼12時 大人2 子ども2 森様", { date: "2027-01-10", minute: "12:00", party: "4(2)", name: "森" }],
	[
		"再来週の水曜 18時30分 10名 宴会 株式会社見本 田中様",
		{ date: "2027-01-20", minute: "18:30", party: "10(0)", name: "田中", rest: "宴会|株式会社見本" },
	],
	["明日7時から4名 鈴木様", { date: "2027-01-07", minute: "19:00?by_hours", party: "4(0)", name: "鈴木" }],
	["明日7時〜4名 鈴木様", { date: "2027-01-07", minute: "19:00?by_hours", party: "4(0)", name: "鈴木" }],
	["明日 19:00~21:00 4名", { date: "2027-01-07", minute: "19:00?time_range", party: "4(0)" }],
	[
		"4名様 1月9日(土) 19時~ 鈴木様 テーブル席",
		{ date: "2027-01-09", minute: "19:00", party: "4(0)", name: "鈴木", seatTypeId: "table" },
	],
	[
		"今日の8時 3人 カウンターで",
		{ date: "2027-01-06", minute: "20:00?by_hours", party: "3(0)", seatTypeId: "counter" },
	],
	[
		"あさって夕方6時 2人 アレルギー:なし 山田様",
		{ date: "2027-01-08", minute: "18:00", party: "2(0)", name: "山田", allergies: "なし" },
	],
	["しあさって 昼1時 2名", { date: "2027-01-09", minute: "13:00", party: "2(0)" }],
	["1/9 25時 2名", { date: "2027-01-09", minute: "25:00?outside_hours", party: "2(0)" }],
	["明日 夜 7時 2名 鈴木", { date: "2027-01-07", minute: "19:00", party: "2(0)", name: "鈴木?guessed_name" }],
	["鈴木様（男性）明日19時2名", { date: "2027-01-07", minute: "19:00", party: "2(0)", name: "鈴木", rest: "男性" }],
	[
		"（株）見本商事 鈴木様 明日19時2名",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "鈴木", rest: "(株)見本商事" },
	],
	["白洲 次郎 様 明日19時2名", { date: "2027-01-07", minute: "19:00", party: "2(0)", name: "白洲 次郎?guessed_name" }],
	["明日19時 2名 ジョン・スミス様", { date: "2027-01-07", minute: "19:00", party: "2(0)", name: "ジョン・スミス" }],
	["John Smith様 明日 7:30pm 2pax", { date: "2027-01-07", minute: "19:30", party: "2(0)", name: "John Smith" }],
	["予約名 さとう 明日 19時 2名", { date: "2027-01-07", minute: "19:00", party: "2(0)", name: "さとう" }],
	["たなか様 明日 19時 2名", { date: "2027-01-07", minute: "19:00", party: "2(0)", name: "たなか" }],
	["明日の19時に4人で佐藤です", { date: "2027-01-07", minute: "19:00", party: "4(0)", name: "佐藤" }],
	[
		"9日の7時に4人、じゃなくて5人で、佐藤です",
		{ date: "2027-01-09", minute: "19:00?by_hours", party: "5(0)", name: "佐藤" },
	],
	[
		"明日19時か20時 4名 鈴木様",
		{ date: "2027-01-07", minute: "19:00?several 19:00 20:00", party: "4(0)", name: "鈴木" },
	],
	[
		"第一希望 1/9 19時 第二希望 1/10 19時 4名",
		{ date: "2027-01-09?several 2027-01-09 2027-01-10", minute: "19:00", party: "4(0)" },
	],
	["4名→5名 1/9 19時 鈴木様", { date: "2027-01-09", minute: "19:00", party: "5(0)", name: "鈴木" }],
	["4名に変更 鈴木様", { purpose: "change?not_new", party: "4(0)", name: "鈴木" }],
	["1人増えます 鈴木様", { purpose: "change?not_new", name: "鈴木", rest: "1人増えます" }],
	[
		"大人4名、お子様2名（5歳、3歳） 1/9 18時 鈴木様 子ども椅子2つ",
		{ date: "2027-01-09", minute: "18:00", party: "6(2)", name: "鈴木", request: "子ども椅子2つ", rest: "5歳、3歳" },
	],
	["子ども3人 大人3人 計6人 1/9 18時", { date: "2027-01-09", minute: "18:00", party: "6(3)" }],
	["全部で6名（うち子ども2名）1/9 18時", { date: "2027-01-09", minute: "18:00", party: "6(2)" }],
	["4名くらい 1/9 18時", { date: "2027-01-09", minute: "18:00", party: "4(0)?around" }],
	["4〜6名 1/9 18時", { date: "2027-01-09", minute: "18:00", party: "6(0)?around 4(0) 6(0)" }],
	[
		"2/14 19時 2名 夜景の見える席 プロポーズ予定 サプライズの花束あり 鈴木様",
		{
			date: "2027-02-14",
			minute: "19:00",
			party: "2(0)",
			name: "鈴木",
			request: "夜景の見える席、サプライズの花束あり",
			rest: "プロポーズ予定",
		},
	],
	[
		"明日19時 2名 鈴木様 遅れるかも",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "鈴木", rest: "遅れるかも" },
	],
	[
		"明日19時 2名 鈴木様 飲み放題付き",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "鈴木", rest: "飲み放題付き" },
	],
	[
		"明日19時 2名 鈴木様 予算5000円",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "鈴木", rest: "予算5000円" },
	],
	["おまかせで 2名 明日19時", { date: "2027-01-07", minute: "19:00", party: "2(0)", course: "chef8?course_unclear" }],
	[
		"3品コース 2名 明日19時",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", course: "xunknown_course", rest: "3品コース" },
	],
	["8品コース 2名 明日19時", { date: "2027-01-07", minute: "19:00", party: "2(0)", course: "chef8" }],
	[
		"おまかせ8品と季節の5品 2名ずつ 明日19時",
		{
			date: "2027-01-07",
			minute: "19:00",
			party: "2(0)?in_remark",
			course: "chef8?several chef8 season5",
			rest: "2名ずつ",
		},
	],
	["カウンター以外 2名 明日19時", { date: "2027-01-07", minute: "19:00", party: "2(0)", rest: "カウンター以外" }],
	[
		"そばアレルギー1名 卵NG 明日19時 4名",
		{ date: "2027-01-07", minute: "19:00", party: "4(0)", allergies: "そば・卵?allergy", rest: "そばアレルギー1名" },
	],
	[
		"妊婦さんがいます 明日19時 4名 生ものNG",
		{ date: "2027-01-07", minute: "19:00", party: "4(0)", allergies: "生もの?allergy", rest: "妊婦さんがいます" },
	],
	["TEL 1234567 鈴木様", { name: "鈴木", phone: "1234567?phone_short" }],
	["鈴木様 090-0000-1234 / 03-0000-5678", { name: "鈴木", phone: "+819000001234?several +819000001234 +81300005678" }],
	[
		"鈴木様 携帯09000001234 明日19時4名",
		{ date: "2027-01-07", minute: "19:00", party: "4(0)", name: "鈴木", phone: "+819000001234" },
	],
	[
		"電話:090 0000 1234 名前:鈴木 人数:4 日付:25 時間:19",
		{ date: "2027-01-25", minute: "19:00", party: "4(0)", name: "鈴木", phone: "+819000001234" },
	],
	["日付 9 時間 1930 人数 2", { date: "2027-01-09", minute: "19:30", party: "2(0)" }],
	[
		"+1 212-555-0123 Smith様 明日19時 2名",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", name: "Smith", phone: "+12125550123" },
	],
	[
		"鈴木様より電話。明日19時、4名。折り返し不要。",
		{ date: "2027-01-07", minute: "19:00", party: "4(0)", name: "鈴木", rest: "折り返し不要" },
	],
	[
		"お世話になっております。来週木曜日の夜7時、5名でお願いします。佐々木",
		{ date: "2027-01-14", minute: "19:00", party: "5(0)", name: "佐々木?guessed_name" },
	],
	[
		"2名 個室か半個室 明日19時",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", seatTypeId: "room", rest: "個室か半個室" },
	],
	["月末の金曜 19時 2名", { date: "2027-01-29", minute: "19:00", party: "2(0)" }],
	["毎週金曜 19時 2名", { date: "2027-01-08?in_remark", minute: "19:00", party: "2(0)", rest: "毎週金曜" }],
	["大晦日 18時 4名 渡邊様", { date: "2027-12-31?far_ahead", minute: "18:00", party: "4(0)", name: "渡邊" }],
	["成人の日 18時 4名 渡邊様", { date: "2027-01-11", minute: "18:00", party: "4(0)", name: "渡邊" }],
	["明日 19時30 2名", { date: "2027-01-07", minute: "19:30", party: "2(0)" }],
	["明日 7時30分 2名", { date: "2027-01-07", minute: "19:30?by_hours", party: "2(0)" }],
	["明日 6:30 2名", { date: "2027-01-07", minute: "18:30?by_hours", party: "2(0)" }],
	["土曜 12時 2名", { date: "2027-01-09?weekday_only", minute: "12:00", party: "2(0)" }],
	["土曜 1時半 2名", { date: "2027-01-09?weekday_only", minute: "13:30?by_hours", party: "2(0)" }],
	["正午 土曜 2名", { date: "2027-01-09?weekday_only", minute: "12:00", party: "2(0)" }],
	["午後1時 土曜 2名", { date: "2027-01-09?weekday_only", minute: "13:00", party: "2(0)" }],
	[
		"木曜日 19：00　４めいさま　すずきさま",
		{ date: "2027-01-07?weekday_only", minute: "19:00", party: "4(0)", name: "すずき" },
	],
	["鈴木 一郎様 明日19時 四名様", { date: "2027-01-07", minute: "19:00", party: "4(0)", name: "鈴木 一郎" }],
	["やっぱり明日ではなく明後日 19時 2名 鈴木様", { date: "2027-01-08", minute: "19:00", party: "2(0)", name: "鈴木" }],
	[
		"アレルギー:確認中 明日19時 2名",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", allergies: "アレルギー:確認中?allergy_unclear" },
	],
	[
		"アレルギー えび、かに 明日19時 2名",
		{ date: "2027-01-07", minute: "19:00", party: "2(0)", allergies: "えび・かに?allergy" },
	],
];

test("メモの実例", () => {
	assert.ok(EXAMPLES.length >= 60);
	assert.deepEqual(
		EXAMPLES.map(([text]) => [text, show(read(text))]),
		EXAMPLES,
	);
});

test("日付が無いときは、入力欄で選択している日の営業時間と照合する", () => {
	// 1/9（土）は昼も営業している
	assert.equal(show(read("1時 2名", { selectedDate: "2027-01-09" })).minute, "13:00?by_hours");
	assert.equal(show(read("1時 2名")).minute, "13:00?outside_hours");
});

test("昼と夜のどちらにも当てはまる時刻は夜とし、昼も候補に残す", () => {
	const allDay = [{ ...SAMPLE_STORE.periods[1], startMinute: 7 * 60, endMinute: 23 * 60, lastEntryMinute: 22 * 60 }];
	const store = { ...SAMPLE_STORE, periods: allDay };
	assert.equal(show(read("明日 7時半 2名", { store })).minute, "19:30?day_or_night 7:30 19:30");
	assert.equal(show(read("明日 朝7時半 2名", { store })).minute, "7:30");
});

test("臨時休業・特別営業の日は、その日の営業時間と照合する", () => {
	const special = { kind: "special_hours" as const, startMinute: 11 * 60, endMinute: 15 * 60 };
	const overrides = { "2027-01-07": [special] };
	assert.equal(show(read("明日 1時 2名", { store: { ...SAMPLE_STORE, overrides } })).minute, "13:00?by_hours");
	const closed = { "2027-01-07": [{ kind: "closed" as const, startMinute: null, endMinute: null }] };
	assert.equal(show(read("明日 7時 2名", { store: { ...SAMPLE_STORE, overrides: closed } })).minute, "19:00?by_hours");
});

test("録音から変換した文では、氏名と電話番号を必ず確認の対象にする", () => {
	const text = "明日の19時に4名で鈴木様、電話番号は090-0000-1234です";
	assert.deepEqual(show(read(text, { isSpoken: true })), {
		date: "2027-01-07",
		minute: "19:00",
		party: "4(0)",
		name: "鈴木?spoken",
		phone: "+819000001234?spoken",
	});
});

test("空の文・記号だけの文・長い文でも、例外にせず «読み取れない» と返す", () => {
	for (const text of ["", "  \n ", "。、／", "()", "???", "0", "12345678901234567890", "あ".repeat(2000)]) {
		const { rest, ...memo } = read(text);
		for (const item of Object.values(memo)) assert.equal(item.state, "missing", text.slice(0, 20));
		assert.ok(Array.isArray(rest));
	}
});

const COMPLETION = { today: "2027-01-06", courses: SAMPLE_STORE.courses };

test("補完: 氏名・電話番号・アレルギーを伏せた文だけを渡す", () => {
	const text = "鈴木様 090-0000-1234 そばアレルギー\n会社の歓送迎会、時間は仕事の後、4名";
	const request = completionRequestOf(text, read(text), COMPLETION);
	assert.deepEqual(request && [request.text, request.wanted], [
		"（氏名）\n会社の歓送迎会、仕事の後、4名",
		["date", "minute", "course", "request"],
	]);
	// 氏名を読み取れていない文には、どこかに氏名が書かれているかもしれない
	assert.equal(completionRequestOf("しみずやま 仕事の後 4名", read("しみずやま 仕事の後 4名"), COMPLETION), null);
	// 推測した氏名は、取り違えているかもしれない
	assert.equal(completionRequestOf("鈴木 仕事の後 4名", read("鈴木 仕事の後 4名"), COMPLETION), null);
	// 書き方の崩れた番号が残る文
	const broken = "鈴木様 仕事の後 4名 0-9-0-0-0-0-0";
	assert.equal(completionRequestOf(broken, read(broken), COMPLETION), null);
	// 必要な項目がそろっていれば、渡さない
	const full = "鈴木様 明日 19時 4名";
	assert.equal(completionRequestOf(full, read(full), COMPLETION), null);
});

test("補完: 読み取れなかった項目だけを «要確認» で埋め、使えない値は捨てる", () => {
	const memo = read("鈴木様 4名 仕事の後");
	const completed = completeMemo(
		memo,
		{ date: "2027-01-08", minute: 1140, partySize: 9, courseId: "season5", request: " 歓送迎会 " },
		COMPLETION,
	);
	assert.deepEqual(show(completed), {
		date: "2027-01-08?completed",
		minute: "19:00?completed",
		party: "4(0)",
		name: "鈴木",
		course: "season5?completed",
		request: "歓送迎会?completed",
		rest: "仕事の後",
	});
	const broken = { date: "2027-02-30", minute: 19.5, courseId: "unknown", request: "" };
	assert.deepEqual(completeMemo(memo, broken, COMPLETION), memo);
	assert.deepEqual(completeMemo(memo, { date: "2027-01-05", minute: null }, COMPLETION), memo);
});
