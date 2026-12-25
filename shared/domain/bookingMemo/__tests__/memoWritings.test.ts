/**
 * #2282 書き方の揺れに対する、読み取りの規則の確認。
 *
 * 実例の表（bookingMemo.test.ts）は空白で区切った書き方に偏っていたため、«空白が無い»«1 つの文に 2 つの
 * 用件»«打ち消し» を、組み合わせと言い換えの表で確かめる。守ることは次の 2 つ。
 * 1. 誤った値を «確か» として渡さない。
 * 2. メモに書かれた言葉を、どこにも表示しないまま捨てない。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { completionRequestOf, readBookingMemo, type BookingMemo, type MemoContext, type MemoKey } from "..";
import { MAX_ALLERGY_LENGTH } from "../../ledger/commands";
import { formatMinute, toInstant } from "../../serviceDate";
import { SAMPLE_STORE } from "../../voice/sampleStore";

const CONTEXT: MemoContext = {
	store: SAMPLE_STORE,
	nowMs: toInstant("2027-01-06", 900, "Asia/Tokyo").getTime(),
	selectedDate: "2027-01-06",
};
const read = (text: string, changes: Partial<MemoContext> = {}) => readBookingMemo(text, { ...CONTEXT, ...changes });

/** «値»・«値?理由»・«x理由»・«-»（記載なし） */
function show(memo: BookingMemo, key: MemoKey): string {
	const item = memo[key];
	if (item.state === "missing") return item.why ? `x${item.why}` : "-";
	const { value } = item;
	const text =
		key === "minute"
			? formatMinute(value as number)
			: Array.isArray(value)
				? value.join("・") || "なし"
				: typeof value === "object" && value !== null && "partySize" in value
					? `${value.partySize}(${value.childCount})`
					: String(value);
	return item.state === "sure" ? text : `${text}?${item.why}`;
}
const BASE = { date: "2027-01-07", minute: "19:00", party: "4(0)" };
/** 担当者に見える文字のすべて。読み取った値・候補・申し送り・要望 */
const visible = (memo: BookingMemo): string => JSON.stringify(memo);

const expectAll = (cases: readonly (readonly [string, Partial<Record<MemoKey, string>> & { rest?: string }])[]) => {
	const results = cases.map(([text, expected]) => {
		const memo = read(text);
		const got = Object.fromEntries(
			Object.keys(expected).map((key) => [key, key === "rest" ? memo.rest.join("|") : show(memo, key as MemoKey)]),
		);
		return [text, got];
	});
	assert.deepEqual(results, cases);
};

test("人数・時刻・日付と氏名の間に空白が無くても、助数詞を氏名に含めない", () => {
	expectAll([
		["明日19時4名佐藤様 090-0000-5678", { ...BASE, name: "佐藤", phone: "+819000005678" }],
		["4名鈴木様", { party: "4(0)", name: "鈴木" }],
		["4人鈴木さん", { party: "4(0)", name: "鈴木" }],
		["大人4名鈴木様", { party: "4(0)", name: "鈴木" }],
		["本日20時 大人4名鈴木様 090-0000-1111", { date: "2027-01-06", minute: "20:00", party: "4(0)", name: "鈴木" }],
		["2名様田中様", { party: "2(0)", name: "田中" }],
		["4人佐藤様", { party: "4(0)", name: "佐藤" }],
		["二名田中様", { party: "2(0)", name: "田中" }],
		["2名高橋様/明日/19時", { date: "2027-01-07", minute: "19:00", party: "2(0)", name: "高橋" }],
		["明日19時鈴木様4名", { ...BASE, name: "鈴木" }],
		["明日7時半鈴木様4名", { minute: "19:30?by_hours", party: "4(0)", name: "鈴木" }],
		["1/7鈴木様19:00 4名", { ...BASE, name: "鈴木" }],
		["1月7日鈴木様19時30分4名", { date: "2027-01-07", minute: "19:30", party: "4(0)", name: "鈴木" }],
		["木曜鈴木様19時4名", { date: "2027-01-07?weekday_only", minute: "19:00", party: "4(0)", name: "鈴木" }],
		["明日鈴木様19時4名", { ...BASE, name: "鈴木" }],
		["鈴木様4名明日19時", { ...BASE, name: "鈴木" }],
		["明日19時4名鈴木 太郎様", { ...BASE, name: "鈴木 太郎" }],
		["明日19時4名鈴木太郎様", { ...BASE, name: "鈴木太郎" }],
		["明日19時4めいすずきさま", { ...BASE, name: "すずき" }],
		["明日19時4名スミス様", { ...BASE, name: "スミス" }],
		// 登録の無い名字は、氏名の始まりを決めきれない
		["明日19時4名御手洗様", { ...BASE, name: "御手洗?unclear_name" }],
		// 敬称が無い
		["明日19時4名鈴木", { ...BASE, name: "鈴木?guessed_name" }],
		["鈴木4名明日19時", { ...BASE, name: "鈴木?guessed_name" }],
		// 月日に続けて書いた数は、日として成り立つ位置で分ける
		["1/74名鈴木様19時", { ...BASE, name: "鈴木" }],
		["1/719時4名鈴木様", { ...BASE, name: "鈴木" }],
		["2/3名 鈴木様", { date: "-", party: "3(0)?around", name: "鈴木" }],
		["折り返し不要田中太郎様", { name: "田中太郎?unclear_name", rest: "折り返し不要" }],
	]);
});

/** 並べ方のすべて */
function ordersOf<T>(items: readonly T[]): T[][] {
	if (items.length <= 1) return [[...items]];
	return items.flatMap((item, i) =>
		ordersOf([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
	);
}

test("日付・時刻・人数・氏名の順序と区切りを変えても、同じ結果になる", () => {
	const wrong: string[] = [];
	for (const date of ["明日", "1/7", "1月7日"]) {
		for (const party of ["4名", "4人様", "大人4名"]) {
			for (const name of ["佐藤さん", "田中太郎様", "スミス様"]) {
				for (const order of ordersOf([date, "19時", party, name])) {
					for (const gap of ["", " ", "/", "\n"]) {
						// «1/7/19時» は、年月日の書き方と区別できない
						if (gap === "/" && date === "1/7") continue;
						const text = order.join(gap);
						const memo = read(text);
						const got = (["date", "minute", "party", "name"] as const).map((key) => show(memo, key)).join(" ");
						const expected = `2027-01-07 19:00 4(0) ${name.replace(/様|さん/, "")}`;
						if (got !== expected || memo.rest.length > 0) wrong.push(`${JSON.stringify(text)} → ${got} ${memo.rest}`);
					}
				}
			}
		}
	}
	assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} 件`);
});

test("名乗り方と、担当者・紹介者の氏名を区別する", () => {
	expectAll([
		["明日19時に鈴木と申します4名です", { ...BASE, name: "鈴木", rest: "" }],
		["4名です鈴木と申します", { party: "4(0)", name: "鈴木" }],
		["鈴木で4名 明日19時", { ...BASE, name: "鈴木?guessed_name" }],
		["明日19時、鈴木で4名お願いします", { ...BASE, name: "鈴木?guessed_name", rest: "" }],
		["明日20時 2名 受付:山本 高橋様 090-0000-8765", { party: "2(0)", name: "高橋", rest: "受付:山本" }],
		["明日19時 4名 受付：佐藤 小林様", { ...BASE, name: "小林", rest: "受付:佐藤" }],
		["対応 山本 鈴木様 明日19時 4名", { ...BASE, name: "鈴木", rest: "対応 山本" }],
		["担当佐藤 小林様 明日19時 4名", { ...BASE, name: "小林", rest: "担当佐藤" }],
		["12/25受 山本 明日19時 4名 鈴木様", { ...BASE, name: "鈴木", rest: "12/25受 山本" }],
		["鈴木様 明日19時 4名 (山本受)", { ...BASE, name: "鈴木", rest: "山本受" }],
		// 担当者名の見出しに続いていても、敬称が «様» ならお客様
		["受付 鈴木様 明日19時 4名", { ...BASE, name: "鈴木" }],
		["山本 鈴木様 明日19時 4名", { ...BASE, name: "鈴木?unclear_name" }],
		["窓側 鈴木様 明日19時 4名", { ...BASE, name: "鈴木", request: "窓側" }],
		["鈴木様 4名 明日19時 お名前はゆいちゃん", { ...BASE, name: "ゆいちゃん?several" }],
		["お名前:後で連絡 明日19時 4名", { ...BASE, name: "-", rest: "お名前:後で連絡" }],
		["佐藤さんの紹介 小林様 明日19時 4名", { ...BASE, name: "小林", rest: "佐藤さんの紹介" }],
	]);
	const { name } = read("山本 鈴木様");
	assert.ok(name.state === "check");
	assert.deepEqual(name.options, ["鈴木", "山本 鈴木"]);
});

test("名字の表に無い氏名も、敬称があれば候補にする。氏名ではない呼び方は候補にしない", () => {
	expectAll([
		["一ノ瀬様 4名", { name: "一ノ瀬" }],
		["竹ノ内様 4名", { name: "竹ノ内" }],
		["井ノ上様 4名", { name: "井ノ上" }],
		["関ヶ原様 4名", { name: "関ヶ原" }],
		["李様 4名", { name: "李?unclear_name" }],
		["王様 4名", { name: "王?unclear_name" }],
		["金様 4名", { name: "金?unclear_name" }],
		["何様 4名", { name: "何?unclear_name" }],
		["個室鈴木様 4名", { name: "鈴木?unclear_name" }],
		["4名 団体様", { name: "-", rest: "団体様" }],
		["誕生日仕様 4名", { name: "-" }],
		["お子様 4名", { name: "-" }],
	]);
});

test("アレルギーの記載は、書き方によらず必ず確認の対象にする", () => {
	const items: readonly (readonly [string, string])[] = [
		["アレルギーあり（えび、かに）", "えび・かに?allergy"],
		["アレルギー（えび、かに）", "えび・かに?allergy"],
		["アレルギー(えび)", "えび?allergy"],
		["アレルギーえび", "えび?allergy"],
		["アレルギー有：えび", "えび?allergy"],
		["アレルギー有(えび)", "えび?allergy"],
		["アレルギー えび かに", "えび・かに?allergy"],
		["アレルギー：えび\nかに", "えび・かに?allergy"],
		["ｱﾚﾙｷﾞｰ えび", "えび?allergy"],
		["えび、かにNG", "えび・かに?allergy"],
		["えび・かにNG", "えび・かに?allergy"],
		["えび かに NG", "えび・かに?allergy"],
		["えび、かに、そばNG", "えび・かに・そば?allergy"],
		["えび、かにアレルギー", "えび・かに?allergy"],
		["卵、乳、小麦アレルギーあり", "卵・乳・小麦?allergy"],
		["そばと落花生のアレルギー", "そば・落花生?allergy"],
		["えび不可", "えび?allergy"],
		["えび✕", "えび?allergy"],
		["えび×", "えび?allergy"],
		["えびアレ", "えび?allergy"],
		["えび抜き、かに抜き", "えび・かに?allergy"],
		["小麦粉と卵がだめ", "小麦粉・卵?allergy"],
		["生魚が苦手", "生魚?allergy"],
		["甲殻類NG", "甲殻類?allergy"],
		["備考：えびアレルギー", "えび?allergy"],
		["備考:えび、かにアレルギー、窓側", "えび・かに?allergy"],
		// 品名を特定できない
		["アレルギーあり", "アレルギーあり?allergy_unclear"],
		["アレルギー:確認中", "アレルギー:確認中?allergy_unclear"],
		["アレルギー要確認", "アレルギー要確認?allergy_unclear"],
		// 重い症状
		["ナッツでアナフィラキシー", "ナッツ・アナフィラキシー?severe"],
		["えび、かにでアナフィラキシー", "えび・かに・アナフィラキシー?severe"],
		["アナフィラキシーあり", "アナフィラキシー?severe"],
		["エピペン持参", "エピペン持参?severe"],
		["重度のえびアレルギー", "えび?severe"],
		// 無いと明記されている
		["アレルギーなし", "なし"],
		["アレルギー：なし", "なし"],
		["そばアレルギーなし", "なし?allergy"],
	];
	expectAll(
		items.flatMap(([words, allergies]) => [
			[`明日19時 4名 鈴木様 ${words}`, { ...BASE, name: "鈴木", allergies }] as const,
			[`${words}\n明日19時 4名 鈴木様`, { ...BASE, name: "鈴木", allergies }] as const,
		]),
	);
	expectAll([
		[
			"明日19時 4名 鈴木様 お子様が卵と乳のアレルギー",
			{ ...BASE, party: "4(0)?with_children", allergies: "卵・乳?allergy", rest: "お子様が卵と乳のアレルギー" },
		],
	]);
	// 席や時刻の «不可» は、アレルギーではない
	assert.equal(show(read("個室不可 4名"), "allergies"), "-");
	for (const words of [
		"ナッツでアナフィラキシー",
		"アナフィラキシーあり",
		"エピペン持参",
		"重度のえびアレルギー",
		"そばアレルギーなし",
	])
		assert.ok(read(`明日19時 4名 鈴木様 ${words}`).rest.includes(words), words);
});

test("長いアレルギーの記載は、登録できる長さに収め、全文を申し送りに残す", () => {
	const written = `アレルギー:${"確認中のため当日にご本人へ伺う件".repeat(9)}`;
	const memo = read(`明日19時 4名 ${written}`);
	const items = memo.allergies.state === "check" ? memo.allergies.value : [];
	assert.equal(items.length, 1);
	assert.equal(items[0].length, MAX_ALLERGY_LENGTH);
	assert.deepEqual(memo.rest, [written]);
});

test("アレルギーや苦手な食材が人数の直後に続いても、人数を失わない", () => {
	expectAll([
		["明日19時 田中様 4名 えびアレルギー", { ...BASE, allergies: "えび?allergy" }],
		["大人4名 えびアレルギー", { party: "4(0)" }],
		["4名、えびアレルギーあり", { party: "4(0)" }],
		["4名 生魚が苦手", { party: "4(0)" }],
		["4名 小麦粉と卵がだめ", { party: "4(0)" }],
		["4名 1名えびアレルギー", { party: "4(0)", allergies: "えび?allergy", rest: "1名えびアレルギー" }],
		[
			"明日19時4名鈴木様えびアレルギー",
			{ date: "2027-01-07?in_remark", minute: "19:00?in_remark", party: "4(0)?in_remark" },
		],
		// 空白が無ければ、来店の人数か、アレルギーのある人数か分からない
		["明日19時 鈴木様 4名えびアレルギー", { party: "4(0)?in_remark", allergies: "えび?allergy" }],
	]);
});

test("文字で入力した 12名・23名などは確定する。録音から変換した文では «四、五人» の可能性を残す", () => {
	for (const size of [11, 12, 13, 23, 34, 45, 56]) {
		assert.equal(show(read(`明日19時 ${size}名 田中様`), "party"), `${size}(0)`);
	}
	assert.equal(show(read("明日19時 45名 田中様", { isSpoken: true }), "party"), "45(0)?around");
	assert.equal(show(read("明日19時 四五名 田中様"), "party"), "5(0)?around");
});

test("お子様の記載があれば、お子様 0 名と確定しない", () => {
	expectAll([
		["4名（乳児1名含む） 田中様", { party: "4(1)" }],
		["4名 (大人3 子1) 田中様", { party: "4(1)" }],
		["4名（大人3名、子供1名） 田中様", { party: "4(1)" }],
		["4名（子2） 田中様", { party: "4(2)" }],
		["4名 子ども2名含む", { party: "4(2)" }],
		["大人4 小学生1 未就学児1", { party: "6(2)" }],
		["4名 お子様あり", { party: "4(0)?with_children", rest: "お子様あり" }],
		["4名 子連れ", { party: "4(0)?with_children", rest: "子連れ" }],
		["4名 赤ちゃんもいます", { party: "4(0)?with_children" }],
		["4名 子ども椅子2つ", { party: "4(0)?with_children", request: "子ども椅子2つ" }],
	]);
});

test("席の希望の打ち消しを、反対の内容で入力しない", () => {
	expectAll(
		["不可", "NG", "以外", "なし", "✕", "はNG", "は不可", "禁止"].map((not) => [
			`明日19時 4名 田中様 個室${not}`,
			{ ...BASE, seatTypeId: "-", rest: `個室${not}` },
		]),
	);
	expectAll([
		["明日19時 4名 個室希望", { seatTypeId: "room", rest: "" }],
		["明日19時 4名 半個室", { seatTypeId: "-", rest: "半個室" }],
		["明日19時 4名 テーブル4番", { seatTypeId: "table", rest: "テーブル4番" }],
		["明日19時 4名 8品コース不可", { course: "-", rest: "8品コース不可" }],
		// 席のみとコースのどちらか決まっていない
		["明日19時 4名 席のみか5000円コース", { course: "null?several" }],
		["明日19時 4名 コースか席のみか検討中", { course: "null?course_unclear", rest: "コースか席のみか検討中" }],
		["明日19時 4名 席のみ 予算5000円", { course: "null", rest: "予算5000円" }],
		// 以前の話・条件の付いた話は、今回の希望と決めない
		["明日19時 4名 前回は個室", { seatTypeId: "room?in_remark", rest: "前回は個室" }],
		["明日19時 4名\n備考:前回は個室", { seatTypeId: "room?in_remark", rest: "前回は個室" }],
		["明日19時 4名\n備考:個室不可", { seatTypeId: "-", rest: "個室不可" }],
	]);
});

test("別の用件に付いた日付・時刻・人数を、予約の内容として扱わない", () => {
	expectAll([
		[
			"1月8日19時4名鈴木 電話は明日の午前中に",
			{ date: "2027-01-08", minute: "19:00", party: "4(0)", name: "鈴木?guessed_name", rest: "電話は明日の午前中に" },
		],
		["明日19時 4名 鈴木様 21時に電車", { ...BASE, rest: "21時に電車" }],
		["明日19時 4名 鈴木様 9時までに退店", { ...BASE, rest: "9時までに退店" }],
		["明日19時 4名 鈴木様 15日に人数確定の連絡", { ...BASE, rest: "15日に人数確定の連絡" }],
		["明日19時 4名 鈴木様 昨日来店", { ...BASE, rest: "昨日来店" }],
		["明日19時 4名 鈴木様 前回は12/20", { ...BASE, rest: "前回は12/20" }],
		["明日19時 4名 鈴木様 20時ケーキ", { ...BASE, request: "20時ケーキ" }],
		["季節のコース4名 明日19時 6名", { party: "6(0)" }],
		// ほかに記載が無ければ候補として示し、確認を求める
		["4名 鈴木様 明日19時から打ち合わせ", { date: "2027-01-07?in_remark", minute: "19:00?in_remark" }],
		["おまかせ8品と季節の5品 2名ずつ 明日19時", { party: "2(0)?in_remark", rest: "2名ずつ" }],
	]);
});

test("予約の変更・キャンセルのメモは、新規の予約として扱わない", () => {
	expectAll([
		["明日19時の予約をキャンセル 鈴木様", { purpose: "cancel?not_new" }],
		["明日 19時 キャンセル 鈴木様", { purpose: "cancel?not_new" }],
		["明日19時の鈴木様の予約を20時に変更", { purpose: "change?not_new", name: "鈴木" }],
		["席の変更希望 鈴木様 19時", { purpose: "change?not_new", rest: "席の変更希望" }],
		// 空白で区切った用件は、人数の取り消しとは読まない
		["明日19時 4名 キャンセル 鈴木様", { purpose: "cancel?not_new", party: "4(0)", name: "鈴木" }],
		["1名キャンセル 鈴木様", { purpose: "change?not_new", party: "-", rest: "1名キャンセル" }],
		["1人増えます 鈴木様", { purpose: "change?not_new", rest: "1人増えます" }],
		["明日19時 4名 鈴木様 もう1名増えるかも", { ...BASE, purpose: "-", rest: "もう1名増えるかも" }],
		["明日19時 4名 鈴木様 キャンセル待ち", { ...BASE, purpose: "-", rest: "キャンセル待ち" }],
		["明日19時 4名 鈴木様 キャンセル料は説明済み", { ...BASE, purpose: "-", rest: "キャンセル料は説明済み" }],
		["明日19時 4名 鈴木様", { ...BASE, purpose: "-" }],
	]);
});

/** どの項目にも当てはまらない用件。どこに書いても、読み取った項目を変えず、文のまま表示する */
const REMARKS = [
	"コース希望",
	"折り返し不要",
	"電話は明日の午前中に",
	"確認の電話希望",
	"折り返しは15時以降",
	"領収書必要",
	"遅れるかも",
	"テーブル4番",
	"前回はT4",
	"駐車場2台",
	"2名は30分遅れ",
	"9時までに退店",
	"予算5000円",
	"飲み放題付き",
	"プロポーズ予定",
	"常連",
	"予約番号1234",
	"電車で来店予定",
	"担当者不在",
	"かに",
	"もも",
	"部長",
	"ハラール",
	"代表は別の方",
	"個室がなければ相談",
	"支払いは会社",
	"21時に電車",
	"30歳",
	"2時間",
	"下4桁5678",
	"犬が苦手",
];
test("どの項目にも当てはまらない用件は、位置と区切りによらず、すべて担当者に表示する", () => {
	const wrong: string[] = [];
	const base = ["明日", "19時", "4名", "鈴木様"];
	for (const remark of REMARKS) {
		for (const gap of [" ", "、", "\n", "・", "。"]) {
			for (let at = 0; at <= base.length; at++) {
				const text = [...base.slice(0, at), remark, ...base.slice(at)].join(gap);
				const memo = read(text);
				const got = (["date", "minute", "party", "name"] as const).map((key) => show(memo, key)).join(" ");
				if (got !== "2027-01-07 19:00 4(0) 鈴木") wrong.push(`${JSON.stringify(text)} → ${got}`);
				if (!visible(memo).includes(remark)) wrong.push(`${JSON.stringify(text)} → 失われた: ${memo.rest}`);
			}
		}
	}
	assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} 件`);
});

test("単位の無い数字は人数と決めず、担当者に表示する", () => {
	expectAll([
		["予約 鈴木様 4 19時 明日", { party: "-", minute: "19:00", rest: "4" }],
		["明日19時 4、5名 鈴木様", { party: "5(0)?around", rest: "" }],
	]);
});

test("項目として読み取った言葉と、あいさつは、申し送りに重ねて入れない", () => {
	for (const text of [
		"お世話になっております。明日の19時に4名で予約をお願いします。鈴木と申します。よろしくお願いいたします。",
		"明日19時で4名、個室希望、鈴木様より電話",
		"すみません明日の19時に予約したいんですけど4人で鈴木と申します",
		"1/7(木) 19:00~ 4名様 鈴木様 カウンター席",
		"明日の夜7時に4名で伺いたいです、鈴木です",
	])
		assert.deepEqual(read(text).rest, [], text);
});

test("コースを決めずに «コース» とだけ書かれたメモは、書かれた内容を担当者に表示する", () => {
	expectAll([
		["明日19時 4名 鈴木様 コース", { ...BASE, course: "-", rest: "コース" }],
		["明日19時 鈴木様4名コースで", { ...BASE, course: "-", rest: "鈴木様4名コースで" }],
		["明日19時 4名 鈴木様 コースの予約をお願いします", { ...BASE, course: "-", rest: "コースの予約をお願いします" }],
		["明日19時 4名 鈴木様 席のみ", { ...BASE, course: "null", rest: "" }],
	]);
});

test("区切らずに続けて書かれた文から希望を抜き出すときも、希望の前の用件と希望の数を失わない", () => {
	expectAll([
		[
			"明日19時4名折り返し不要窓側希望",
			{ date: "2027-01-07?in_remark", party: "4(0)?in_remark", request: "明日19時4名折り返し不要窓側希望" },
		],
		["明日19時4名できれば窓側希望", { date: BASE.date, request: "明日19時4名できれば窓側希望" }],
		["明日19時4名車椅子1名駐車場2台必要", { party: BASE.party, request: "明日19時4名車椅子1名駐車場2台必要" }],
		["明日19時4名鈴木様遅れるかも誕生日", { ...BASE, request: "遅れるかも誕生日" }],
		// 希望の前が日付・時刻・人数だけなら、希望だけを入力する
		["明日19時4名で窓側希望", { party: BASE.party, request: "窓側希望" }],
		["明日の19時に4名で、できれば窓側の席でお願いします", { request: "できれば窓側の席でお願いします" }],
	]);
});

test("書き換えの矢印の後ろを新しい値とし、元の文のまま表示する", () => {
	expectAll([
		["6名→4名 明日19時 鈴木様", { ...BASE, rest: "" }],
		["鈴木様 明日18時→19時 4名", { ...BASE, rest: "" }],
		["鈴木様 090-0000-1111→090-0000-2222", { phone: "+819000002222?several", rest: "" }],
	]);
});

test("補完: 食べられないもの・健康に関する記載は、書き方によらず渡さない", () => {
	const context = { today: "2027-01-06", courses: SAMPLE_STORE.courses };
	for (const words of [
		"えびが食べられません",
		"えび、かにNG",
		"えび",
		"アレルギーあり（そば）",
		"妊娠中",
		"車椅子1名",
	]) {
		const text = `鈴木様 仕事の後 ${words} 折り返し不要`;
		assert.equal(completionRequestOf(text, read(text), context)?.text, "（氏名）、仕事の後、折り返し不要", words);
	}
	const text = "鈴木様 仕事の後 受付:山本 折り返し不要";
	assert.equal(completionRequestOf(text, read(text), context)?.text, "（氏名）、仕事の後、折り返し不要");
});

test("長い文・同じ言葉の繰り返しでも、短い時間で読み終える", () => {
	const started = performance.now();
	for (const word of [
		"鈴木様",
		"4名",
		"から",
		"した",
		"えび、",
		"アレルギー",
		"明日19時",
		"一二三",
		"と申します",
		"(",
		"受付 ",
	])
		read(word.repeat(Math.ceil(1000 / word.length)));
	assert.ok(performance.now() - started < 5000, `${performance.now() - started} ms`);
});
