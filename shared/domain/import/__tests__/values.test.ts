import assert from "node:assert/strict";
import test from "node:test";
import { parseAllergens } from "../allergens";
import { parseCount, parseFlag, parseItems, parseList, parseParty, parsePrice } from "../amounts";
import {
	inferDateOrder,
	parseDate,
	parseDays,
	parseDuration,
	parseTime,
	parseTimeRanges,
	parseTimeSpan,
} from "../dateTime";
import { areSamePerson, parseEmails, parseKana, parseName, splitPersonName } from "../person";
import { parsePhones, phoneForExport } from "../phone";
import { parseStatus } from "../status";
import { cleanCell, nameKey, quoteItem } from "../text";
import { cpuMs } from "./helpers";

const numbers = (raw: string, areaCode?: string) => parsePhones(raw, { areaCode }).phones.map(({ e164 }) => e164);

test("電話: 落ちた先頭の 0・全角・ハイフン・国番号を直す", () => {
	for (const raw of [
		"09000000001",
		"9000000001",
		"9000000001.0",
		"090-0000-0001",
		"０９０－００００－０００１",
		"090ー0000ー0001",
		"090 0000 0001",
		"(090)0000-0001",
		"+81 90-0000-0001",
		"+81(0)90-0000-0001",
		"819000000001",
		"010-81-90-0000-0001",
		"TEL:090-0000-0001",
		"携帯 090‐0000‐0001",
		"090.0000.0001",
	])
		assert.deepEqual(numbers(raw), ["+819000000001"], raw);
	assert.deepEqual(numbers("03-0000-0001"), ["+81300000001"]);
	assert.deepEqual(numbers("300000001"), ["+81300000001"]);
	assert.deepEqual(parsePhones("300000001").fixes, ["phone_zero_restored"]);
	assert.deepEqual(numbers("+1 212 000 0001"), ["+12120000001"]);
});

test("電話: 1 つの欄の 2 つを分け、携帯を先にし、書き添えを残す", () => {
	const both = ["+819000000002", "+81300000001"];
	for (const raw of [
		"03-0000-0001 / 090-0000-0002",
		"03-0000-0001、090-0000-0002",
		"03-0000-0001\n090-0000-0002",
		"03-0000-0001 090-0000-0002",
		"自宅03-0000-0001 携帯090-0000-0002",
		"030000000109000000002",
	])
		assert.deepEqual(numbers(raw), both, raw);
	assert.equal(parsePhones("090-0000-0001（奥様）").rest, "(奥様)".replace(/[()]/g, ""));
	assert.equal(parsePhones("03-0000-0001 内線12").rest, "内線12");
	assert.deepEqual(numbers("03-0000-0001 内線12"), ["+81300000001"]);
});

test("電話: 1 通りに決まらないものは直さず、理由を返す", () => {
	const issue = (raw: string) => parsePhones(raw).issue;
	assert.equal(issue("090-0000-001"), "phone_too_short");
	assert.equal(issue("090-0000-00012"), "phone_too_long");
	assert.equal(issue("9.0E+09"), "phone_exponent");
	assert.equal(issue("000-0000-0000"), "phone_placeholder");
	assert.equal(issue("0000-0001"), "phone_no_area_code");
	assert.equal(issue("あとで聞く"), "phone_unknown");
	assert.deepEqual(numbers("0000-0001", "03"), ["+81300000001"]);
	for (const blank of ["", "なし", "-", "非通知", "不明"])
		assert.deepEqual(parsePhones(blank), { phones: [], fixes: [], issue: null, rest: "" });
});

test("電話: 書き出すときは 090-0000-0001 の形にし、読み直すと同じ番号に戻る", () => {
	for (const e164 of ["+819000000001", "+81300000001", "+81450000001", "+81120000001", "+12120000001"]) {
		assert.deepEqual(numbers(phoneForExport(e164)), [e164]);
	}
	assert.equal(phoneForExport("+819000000001"), "090-0000-0001");
	assert.equal(
		phoneForExport("+81460000001", () => "0460-00-0001"),
		"0460-00-0001",
	);
	assert.equal(phoneForExport(null), "");
});

test("名前: 敬称と書き添えを外し、漢字は 1 字も変えない", () => {
	assert.equal(parseName("見本　花子　様").name, "見本 花子");
	assert.equal(parseName("髙﨑 神子さま").name, "髙﨑 神子");
	assert.equal(parseName("鵜殿").name, "鵜殿");
	assert.equal(parseName("見本 花子殿").name, "見本 花子");
	const withKana = parseName("見本 花子（ミホン ハナコ）");
	assert.deepEqual([withKana.name, withKana.kana], ["見本 花子", "ミホン ハナコ"]);
	const withNote = parseName("見本花子(窓ぎわ希望)様");
	assert.deepEqual([withNote.name, withNote.rest], ["見本花子", "窓ぎわ希望"]);
	const company = parseName("株式会社見本商事 山田 花子様");
	assert.deepEqual([company.company, company.name], ["株式会社見本商事", "山田 花子"]);
	assert.equal(parseName("(株)見本商事").name, "(株)見本商事");
	for (const [raw, name, rest] of [
		["見本 花子 様 2名", "見本 花子", "2名"],
		["見本様ご家族", "見本", "ご家族"],
		["見本 花子　御一行様", "見本 花子", "御一行様"],
		["見本 他3名", "見本", "他3名"],
		["13名様", "13名", ""],
	])
		assert.deepEqual([parseName(raw).name, parseName(raw).rest], [name, rest], raw);
	assert.equal(parseName("テスト").issue, "name_test");
	assert.equal(parseName("?橋 花子").issue, "name_broken");
	assert.equal(parseName("名無し").name, null);
});

test("読み: ひらがな・半角・濁点をカタカナにそろえる", () => {
	assert.equal(parseKana("ﾐﾎﾝ ﾊﾅｺ").kana, "ミホン ハナコ");
	assert.equal(parseKana("ﾀﾞｲｺﾞ ｼﾞﾛｳ").kana, "ダイゴ ジロウ");
	assert.equal(parseKana("みほん　はなこ").kana, "ミホン ハナコ");
	assert.equal(parseKana("ミホン ハナコ").isChanged, false);
	assert.equal(parseKana("見本 花子").issue, "kana_not_kana");
});

test("姓と名: 空白があれば確か、無ければ当て推量と言う", () => {
	assert.deepEqual(splitPersonName("見本 花子"), { last: "見本", first: "花子", certainty: "sure" });
	assert.deepEqual(splitPersonName("見本はなこ"), { last: "見本", first: "はなこ", certainty: "likely" });
	assert.equal(splitPersonName("見本花子")?.certainty, "guess");
	assert.equal(splitPersonName("Hanako"), null);
});

test("同じ人か: 異体字・空白・名字だけ・かなは同じ、家族は別", () => {
	const same = (a: [string, string?], b: [string, string?]) =>
		areSamePerson({ name: a[0], nameKana: a[1] ?? null }, { name: b[0], nameKana: b[1] ?? null });
	assert.ok(same(["高橋 花子"], ["髙橋花子"]));
	assert.ok(same(["斉藤 花子"], ["齋藤　花子"]));
	assert.ok(same(["見本"], ["見本 花子"]));
	assert.ok(same(["ミホン"], ["見本 花子", "ミホン ハナコ"]));
	assert.ok(same(["みほん はなこ"], ["ミホンハナコ"]));
	assert.ok(!same(["見本 太郎"], ["見本 花子"]));
	assert.ok(!same(["森"], ["森田 花子"]));
	assert.ok(!same(["山田 花子"], ["鈴木 花子"]));
	assert.equal(nameKey("渡邉 花子"), nameKey("渡辺花子"));
});

test("メール: 2 つ・全角・打ち間違い", () => {
	assert.deepEqual(parseEmails("Hanako@Example.com; taro@example.com").emails, [
		"hanako@example.com",
		"taro@example.com",
	]);
	assert.deepEqual(parseEmails("ｈａｎａｋｏ＠ｅｘａｍｐｌｅ．ｃｏｍ").emails, ["hanako@example.com"]);
	assert.equal(parseEmails("hanako@gmial.com").issue, "email_suspicious");
	assert.equal(parseEmails("hanako@example").issue, "email_invalid");
	assert.deepEqual(parseEmails("なし"), { emails: [], issue: null });
});

const day = (
	raw: string,
	purpose: "birthday" | "past" | "future" | "any" = "any",
	order: "mdy" | "dmy" | null = null,
) => parseDate(raw, { purpose, order, today: "2026-12-24" });

test("日付: 西暦・和暦・表計算ソフトの通し番号", () => {
	const cases: [string, string][] = [
		["1990/1/1", "1990-01-01"],
		["1990-01-01", "1990-01-01"],
		["1990.1.1", "1990-01-01"],
		["１９９０年１月１日", "1990-01-01"],
		["19900101", "1990-01-01"],
		["平成2年1月1日", "1990-01-01"],
		["H2.1.1", "1990-01-01"],
		["平2/1/1", "1990-01-01"],
		["昭和64年1月7日", "1989-01-07"],
		["令和元年5月1日", "2019-05-01"],
		["R8.4.1", "2026-04-01"],
		["R080401", "2026-04-01"],
		["二〇二六年四月一日", "2026-04-01"],
		["2026年4月1日(水)", "2026-04-01"],
		["2026/04/01 水曜日", "2026-04-01"],
		["32874", "1990-01-01"],
		["46113", "2026-04-01"],
		["Apr 1, 2026", "2026-04-01"],
		["1-Apr-2026", "2026-04-01"],
		["2026/4/1 0:00:00", "2026-04-01"],
		["1990年1月1日生まれ", "1990-01-01"],
		["2026/4/1 水", "2026-04-01"],
		["2026年3月31日 火", "2026-03-31"],
		["2026年3月31日日", "2026-03-31"],
		["19900101.0", "1990-01-01"],
	];
	for (const [raw, expected] of cases) {
		const result = day(raw);
		assert.equal(result.date, expected, raw);
		assert.equal(result.minute, null, raw);
	}
	assert.deepEqual(day("R8.4.1").fixes, ["date_era"]);
	assert.deepEqual(day("46113").fixes, ["date_serial"]);
});

test("日付: 時刻つき・時差つき", () => {
	for (const raw of [
		"2026/12/31 18:30",
		"2026年12月31日18時30分",
		"2026-12-31T09:30:00Z",
		"46387.770833",
		"2026/12/31（木） 午後6:30",
		"202612311830",
	]) {
		const result = day(raw);
		assert.deepEqual([result.date, result.minute], ["2026-12-31", 1110], raw);
	}
	const range = day("2026年12月31日(木) 18:00〜20:00");
	assert.deepEqual([range.date, range.minute, range.endMinute], ["2026-12-31", 1080, 1200]);
	assert.equal(day("2026/12/31 23:00-翌1:00").endMinute, 1500);
	assert.deepEqual([day("2026/12/31 25:30").date, day("2026/12/31 25:30").minute], ["2026-12-31", 1530]);
});

test("日付: 1 通りに決まらないものは、印を付けるか返す", () => {
	assert.equal(day("2026/2/30").issue, "date_invalid");
	assert.equal(day("8/4/1", "birthday").date, null);
	assert.deepEqual([day("5/3", "birthday").partial, day("5/3", "birthday").issue], ["5/3", "date_no_year"]);
	assert.deepEqual([day("1/5", "future").date, day("1/5", "future").guesses], ["2027-01-05", ["date_no_year"]]);
	assert.equal(day("12/30", "past").date, "2025-12-30");
	assert.deepEqual(day("90/01/01", "birthday").date, "1990-01-01");
	assert.equal(day("26/12/31", "future").date, "2026-12-31");
	assert.equal(day("8/12/31", "future").date, "2026-12-31");
	assert.equal(day("2099/1/1", "birthday").issue, "date_future");
	for (const raw of ["1990年", "1990/5", "平成2年", "平成2年5月"])
		assert.deepEqual([day(raw).partial, day(raw).issue], [raw, "date_partial"], raw);
	for (const blank of ["", "不明", "0000/00/00", "1900/1/0"])
		assert.deepEqual([day(blank).date, day(blank).issue], [null, null], blank);
});

test("日付: 月と日の順は、列の全部を見て決める", () => {
	assert.equal(inferDateOrder(["1/2/2026", "3/25/2026"]), "mdy");
	assert.equal(inferDateOrder(["1/2/2026", "25/3/2026"]), "dmy");
	assert.equal(inferDateOrder(["1/2/2026", "2026/1/2"]), null);
	assert.equal(day("1/2/2026", "any", "dmy").date, "2026-02-01");
	assert.deepEqual(day("1/2/2026", "any", "mdy").guesses, []);
	assert.deepEqual(day("1/2/2026").guesses, ["date_order_guessed"]);
});

test("時刻: 18時半・午後6時・1800・翌1時・通し番号", () => {
	const cases: [string, number][] = [
		["18:00", 1080],
		["18:00:00", 1080],
		["１８：００", 1080],
		["18時半", 1110],
		["18時", 1080],
		["午後6時30分", 1110],
		["6:30 PM", 1110],
		["1830", 1110],
		["0.75", 1080],
		["25:30", 1530],
		["翌1:30", 1530],
		["18:00〜", 1080],
		["1899/12/30 18:00:00", 1080],
		["夜7時", 1140],
		["正午", 720],
		["0:00", 0],
	];
	for (const [raw, minute] of cases) assert.equal(parseTime(raw).minute, minute, raw);
	assert.equal(parseTime("18:75").issue, "time_invalid");
	assert.equal(parseTime("夜").issue, "time_invalid");
	for (const raw of ["18.5", "18:5"]) assert.equal(parseTime(raw).issue, "time_invalid", raw);
	assert.equal(parseTime("18;00").minute, 1080);
	assert.deepEqual(parseTime(""), { minute: null, fixes: [], issue: null });
});

test("営業時間: 昼と夜・翌日まで・ラストオーダー・休み", () => {
	assert.deepEqual(parseTimeRanges("11:30〜14:00 / 17:00〜翌1:00（L.O. 0:30）").slots, [
		{ startMinute: 690, endMinute: 840 },
		{ startMinute: 1020, endMinute: 1500 },
	]);
	assert.deepEqual(parseTimeRanges("17時から24時").slots, [{ startMinute: 1020, endMinute: 1440 }]);
	assert.deepEqual(parseTimeRanges("１１：００－１５：００（ラストオーダー１４：３０）"), {
		slots: [{ startMinute: 660, endMinute: 900 }],
		lastOrderMinute: 870,
		isClosed: false,
		issue: null,
	});
	assert.equal(parseTimeRanges("定休日").isClosed, true);
	assert.equal(parseTimeRanges("17:00〜ラスト").issue, "hours_invalid");
	assert.deepEqual(parseTimeRanges("17:00〜翌朝5:00").slots, [{ startMinute: 1020, endMinute: 1740 }]);
	assert.equal(parseTimeRanges("応相談").issue, "hours_invalid");
});

test("曜日: 月〜金・平日・土日祝・毎日", () => {
	assert.deepEqual(parseDays("月〜金").days, [1, 2, 3, 4, 5]);
	assert.deepEqual(parseDays("平日").days, [1, 2, 3, 4, 5]);
	assert.deepEqual(parseDays("金土").days, [5, 6]);
	assert.deepEqual(parseDays("土・日・祝日"), { days: [0, 6], includesHoliday: true, issue: null });
	assert.deepEqual(parseDays("月曜日").days, [1]);
	assert.deepEqual(parseDays("Mon-Wed").days, [1, 2, 3]);
	assert.deepEqual(parseDays("土〜月").days, [0, 1, 6]);
	assert.equal(parseDays("第3火曜").issue, "day_unknown");
});

test("滞在: 2時間・120分・2:00・1.5h", () => {
	for (const raw of ["2時間", "120分", "120", "2:00", "2.0時間", "2h", "2時間制", "2"])
		assert.equal(parseDuration(raw).minutes, 120, raw);
	assert.equal(parseDuration("1時間半").minutes, 90);
	assert.equal(parseDuration("5分").issue, "duration_invalid");
});

test("人数: 大人と子ども・範囲・およそ", () => {
	const party = (raw: string) => {
		const result = parseParty(raw);
		return [result.party, result.children, result.issue];
	};
	for (const raw of ["4", "4名", "４名様", "四名", "4.0", "4人"]) assert.deepEqual(party(raw), [4, null, null], raw);
	assert.deepEqual(party("大人2名 子供1名(3歳)"), [3, 1, null]);
	assert.deepEqual(party("4名(うち子供1名)"), [4, 1, null]);
	assert.deepEqual(party("大人2+子ども2"), [4, 2, null]);
	assert.deepEqual(party("5〜6名"), [6, null, "count_range"]);
	assert.deepEqual(party("10名くらい"), [10, null, "count_approx"]);
	assert.deepEqual(party("4(1)"), [4, 1, "count_child_unclear"]);
	assert.deepEqual(party("4名(男2女2)"), [4, null, null]);
	assert.deepEqual(party("2名(お子様なし)"), [2, null, null]);
	assert.deepEqual(party("2人+赤ちゃん"), [2, null, "count_child_unclear"]);
	assert.deepEqual(party("5名（大人4名・子供1名）"), [5, 1, null]);
	assert.deepEqual(party("大人4 子供1 計5"), [5, 1, null]);
	assert.deepEqual(party("大人4名、小学生1名"), [5, 1, null]);
	assert.deepEqual(party("大人2名、他3名"), [5, null, "count_child_unclear"]);
	assert.deepEqual(party("大人2名(男1女1)"), [2, null, null]);
	assert.equal(party("2名(うち子供5名)")[2], "count_invalid");
	assert.equal(party("たくさん")[2], "count_invalid");
	assert.equal(party("0")[2], "count_invalid");
	assert.deepEqual(parseCount("1,204回"), { value: 1204, issue: null });
	assert.equal(parseCount("多数").issue, "count_invalid");
});

test("値段: 税込と税抜・¥・カンマ・時価・大きさ", () => {
	const price = (raw: string) => {
		const { amount, tax, issue } = parsePrice(raw);
		return [amount, tax, issue];
	};
	for (const raw of ["1,200", "¥1,200", "￥１，２００", "1200円", "1,200円-", "1200.00", "1，200円"])
		assert.deepEqual(price(raw), [1200, null, null], raw);
	assert.deepEqual(price("1,320円（税込）"), [1320, "included", null]);
	assert.deepEqual(price("1,200円+税"), [1200, "excluded", null]);
	assert.deepEqual(price("税抜1,200"), [1200, "excluded", null]);
	assert.deepEqual(price("1,200円（税込1,320円）"), [1320, "included", null]);
	assert.deepEqual(price("1,320円(税込) 1,200円(税抜)"), [1320, "included", null]);
	assert.deepEqual(price("時価"), [null, null, "price_on_request"]);
	assert.deepEqual(price("1,000円〜"), [1000, null, "price_range"]);
	assert.deepEqual(parsePrice("並 800円 / 大 1,000円").sizes, [
		{ name: "並", amount: 800 },
		{ name: "大", amount: 1000 },
	]);
	assert.deepEqual(price("お一人様 3,500円"), [3500, null, null]);
	assert.deepEqual(price("2個 500円"), [500, null, null]);
	assert.equal(price("-100")[2], "price_invalid");
	assert.equal(price("無料")[0], 0);
	assert.deepEqual(price(""), [null, null, null]);
});

test("はい/いいえ・並び・状態・欄の外側", () => {
	for (const raw of ["○", "◯", "1", "有", "TRUE", "はい", "レ"]) assert.equal(parseFlag(raw).value, true, raw);
	for (const raw of ["×", "0", "無", "false", "いいえ"]) assert.equal(parseFlag(raw).value, false, raw);
	assert.equal(parseFlag("").value, null);
	assert.equal(parseFlag("たぶん").issue, "flag_unknown");
	assert.deepEqual(parseList("えび、そば・えび／かに"), ["えび", "そば", "かに"]);
	const status = (raw: string) => parseStatus(raw).status;
	assert.equal(status("無断キャンセル"), "no_show");
	assert.equal(status("ノーショウ"), "no_show");
	assert.equal(status("CXL"), "cancelled");
	assert.equal(status("キャンセル済み"), "cancelled");
	assert.equal(status("来店済み"), "left");
	assert.equal(status("未来店"), "confirmed");
	assert.equal(status("仮予約"), "requested");
	assert.equal(status("予約確定"), "confirmed");
	assert.equal(parseStatus("謎").isUnknown, true);
	assert.equal(cleanCell('="09000000001"'), "09000000001");
	assert.equal(cleanCell("'+819000000001"), "+819000000001");
	assert.equal(cleanCell("#N/A"), "");
});

test("アレルギー: 知らない言葉を必ず返す", () => {
	assert.deepEqual(parseAllergens("海老・蕎麦、玉子"), {
		codes: ["shrimp", "buckwheat", "egg"],
		unknown: [],
		isNone: false,
	});
	assert.deepEqual(parseAllergens("卵 小麦 醤油"), { codes: ["egg", "wheat"], unknown: ["醤油"], isNone: false });
	assert.deepEqual(parseAllergens("なし").isNone, true);
});

test("数: 離れた所にある数字を、つないで 1 つの数にしない", () => {
	const party = (raw: string) => [parseParty(raw).party, parseParty(raw).issue];
	assert.deepEqual(party("4名 2卓"), [4, "count_extra"]);
	assert.deepEqual(party("4名×2"), [8, "count_multiplied"]);
	assert.deepEqual(party("男2 女2"), [4, null]);
	assert.deepEqual(party("4名 2階 個室1"), [4, "count_extra"]);
	assert.equal(party("2卓")[0], null, "卓の数は人数ではない");
	for (const raw of ["3回 2024年", "12 34", "1回(5月)"]) {
		const { value, issue } = parseCount(raw);
		assert.ok(value === null || issue !== null || value < 100, `${raw} → ${value}`);
	}
	for (const raw of ["2名 090-0000-0001", "10-12-31", "4名 18:00"]) {
		const { party: read, issue } = parseParty(raw);
		assert.ok(read === null || (read < 100 && issue !== null), `${raw} → ${read} ${issue}`);
	}
});

test("数: 算用数字と漢数字が混じっても、1 つの数として読む。読めない数は空にして知らせる", () => {
	const amounts: [string, number][] = [
		["1万円", 10_000],
		["1万5千円", 15_000],
		["1万5,000円", 15_000],
		["2千5百円", 2_500],
		["千二百円", 1_200],
		["１．５万円", 15_000],
		["三千円", 3_000],
		["1万2千3百円", 12_300],
	];
	for (const [raw, expected] of amounts) assert.equal(parsePrice(raw).amount, expected, raw);
	for (const raw of ["$10", "10ドル", "€8.50", "USD 12"]) {
		assert.deepEqual([parsePrice(raw).amount, parsePrice(raw).issue], [null, "price_invalid"], raw);
	}
	assert.equal(parseCount("十二回").value, 12);
	assert.equal(parseParty("十名").party, 10);
});

test("時刻: «午後» «夜» を始めにだけ書いた範囲と、日をまたぐ時刻", () => {
	const minutes = (raw: string) => {
		const { slots, issue } = parseTimeRanges(raw);
		return slots.length > 0 ? slots.map(({ startMinute, endMinute }) => [startMinute, endMinute]) : issue;
	};
	assert.deepEqual(minutes("午後5時〜11時"), [[1020, 1380]]);
	assert.deepEqual(minutes("午前11時〜3時"), [[660, 900]]);
	assert.deepEqual(minutes("夜6時〜2時"), [[1080, 1560]]);
	assert.deepEqual(minutes("5pm-11"), [[1020, 1380]]);
	assert.deepEqual(minutes("午前11時〜午後10時"), [[660, 1320]]);
	assert.deepEqual(minutes("ランチ 11:30〜14:30 ディナー 17:30〜22:00 2部制"), [
		[690, 870],
		[1050, 1320],
	]);
	// 昼か夜中か決まらないものは、当てずに店へ返す
	assert.equal(minutes("11:00〜2:00"), "hours_ambiguous");
	assert.equal(minutes("5-11pm"), "hours_ambiguous");
	// 2 つ目の営業時間が読めないのに、1 つ目だけを入れない
	assert.equal(minutes("11:00〜14:00、17:00〜"), "hours_invalid");
	assert.equal(parseTimeRanges("17:00〜23:00 L.O.30分前").lastOrderMinute, 1350);
	for (const [raw, minute] of [
		["夜12時", 1440],
		["夜1時", 1500],
		["深夜11時", 1380],
		["昼12時", 720],
		["午後12時", 720],
		["深夜0時", 1440],
	] as const)
		assert.equal(parseTime(raw).minute, minute, raw);
	assert.deepEqual(parseTimeSpan("午後5時", "11時").slot, { startMinute: 1020, endMinute: 1380 });
	assert.equal(parseTimeSpan("11:00", "2:00").issue, "hours_ambiguous");
});

test("名前: 敬称を外した残りが 1 字のかなになるものは、名前の一部", () => {
	for (const name of ["アサマ", "カサマ", "ミサマ", "みさん", "アサマ タロウ"]) {
		assert.equal(parseName(name).name, name);
		assert.equal(parseKana(name).kana, parseKana(parseKana(name).kana ?? "").kana, name);
	}
	assert.equal(parseKana("アサマ").kana, "アサマ");
	assert.equal(parseKana("ミホンサマ").kana, "ミホン");
	assert.equal(parseKana("ミホン ハナコ さま").kana, "ミホン ハナコ");
});

test("同じ人か: 前が同じだけの別の名前を、名字だけの記録とみなさない", () => {
	const same = (a: [string, string?], b: [string, string?]) =>
		areSamePerson({ name: a[0], nameKana: a[1] ?? null }, { name: b[0], nameKana: b[1] ?? null });
	for (const [a, b] of [
		["見本愛", "見本愛子"],
		["見本 愛", "見本 愛子"],
		["見本一", "見本一郎"],
		["ミホンユウ", "ミホンユウコ"],
		["見本 ゆう", "見本 ゆうこ"],
	])
		assert.ok(!same([a], [b]), `${a} / ${b}`);
	assert.ok(same(["見本"], ["見本花子"]));
	assert.ok(same(["みほん"], ["ミホン ハナコ"]));
	assert.ok(!same(["見本 花子", "ミホン"], ["見本 太郎", "ミホン"]), "読みの欄が名字だけの家族");
	assert.ok(same(["見本 花子", "ミホン ハナコ"], ["見本 華子", "ミホン ハナコ"]), "読みが姓名ともに同じなら字の違い");
});

test("状態: 打ち消した言葉を、打ち消す前の意味で読まない", () => {
	for (const raw of ["未予約", "キャンセル不可", "取消なし", "未会計"])
		assert.equal(parseStatus(raw).isUnknown, true, raw);
	for (const raw of ["未着席", "未入店", "未来店"]) assert.equal(parseStatus(raw).isBeforeVisit, true, raw);
	assert.equal(parseStatus("未確定").status, "requested");
	assert.equal(parseStatus("お断り").status, "cancelled");
});

test("電話: FAX の番号を電話にせず、打ち間違いの字と国番号を直す", () => {
	assert.deepEqual(numbers("03-0000-0001 FAX 03-0000-0009"), ["+81300000001"]);
	assert.match(parsePhones("03-0000-0001 FAX 03-0000-0009").rest, /FAX.*0009/);
	assert.deepEqual(numbers("TEL/FAX 03-0000-0001"), ["+81300000001"]);
	assert.deepEqual(numbers("ｏ9o-0000-0001"), ["+819000000001"]);
	assert.ok(parsePhones("O9O-0000-0OO1").fixes.includes("phone_letter_fixed"));
	assert.deepEqual(numbers("+44 20 0000 0001"), ["+442000000001"]);
});

test("メール: ラベルと、名前つきの 2 つ以上を読む", () => {
	assert.deepEqual(parseEmails("PC:a@example.com 携帯:b@example.com").emails, ["a@example.com", "b@example.com"]);
	assert.deepEqual(parseEmails("見本 花子 <a@example.com>, 見本 太郎 <b@example.com>").emails, [
		"a@example.com",
		"b@example.com",
	]);
});

test("並び: 括弧と「」の中で割らない。囲んだものは、そのまま 1 つ", () => {
	assert.deepEqual(parseList("ナッツ(くるみ、落花生)、えび"), ["ナッツ(くるみ、落花生)", "えび"]);
	for (const item of ["法人/VIP", "ナッツ・種実類", "なし", "「特」", "a、b", "見本(", " 前後の空白 "])
		assert.deepEqual(
			parseItems(`${quoteItem(item)}、別の印`).map(({ text }) => text),
			[item, "別の印"],
			item,
		);
});

test("長い欄: 1 万字の欄でも、読む時間が字の数の 2 乗で増えない", () => {
	const units = [
		"1",
		"あ",
		"(",
		"、",
		"1名",
		"1時",
		"- ",
		"a@",
		"2026/",
		"様 ",
		"「",
		"1:00〜",
		"円 ",
		" 　",
		"一",
		"/",
		"キャンセル",
	];
	const parsers: Readonly<Record<string, (raw: string) => unknown>> = {
		parseParty,
		parseCount,
		parsePrice,
		parseFlag,
		parseList,
		parseAllergens,
		parseName,
		parseKana,
		parseEmails,
		parsePhones,
		parseStatus,
		parseTime,
		parseTimeRanges,
		parseDays,
		parseDuration,
		cleanCell,
		nameKey,
		splitPersonName,
		parseDate: (raw) => parseDate(raw, { purpose: "any", order: null, today: "2026-12-24" }),
	};
	for (const [name, parse] of Object.entries(parsers))
		for (const unit of units) {
			const raw = unit.repeat(Math.ceil(10_000 / unit.length));
			const start = cpuMs();
			parse(raw);
			const elapsed = cpuMs() - start;
			assert.ok(elapsed < 150, `${name} ${JSON.stringify(unit)}: ${Math.round(elapsed)} ミリ秒`);
		}
});
