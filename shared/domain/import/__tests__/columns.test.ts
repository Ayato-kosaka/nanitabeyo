import assert from "node:assert/strict";
import test from "node:test";
import {
	applyAiColumns,
	buildAiColumnRequest,
	guessColumns,
	guessKind,
	maskValue,
	missingFields,
	toColumnMap,
} from "../columns";
import type { ImportKind } from "../fields";
import { mapping, open, read } from "./helpers";

const map = (csv: string, kind: ImportKind) => mapping(open(csv, kind).map);

test("客: 見出しの言い方のゆれを当てる", () => {
	assert.deepEqual(
		map(
			"No.,お客様名【必須】,フリガナ（全角）,携帯電話番号(ハイフンなし),E-mail,生年月日,最終来店日,ご来店回数,アレルギー・苦手食材,備考,住所\n" +
				"1,見本 花子,ミホン ハナコ,09000000001,hanako@example.com,1990/1/1,2026/11/3,3,えび,窓ぎわ,見本市1-1\n",
			"guests",
		),
		{
			"No.": "external_id",
			"お客様名【必須】": "name",
			"フリガナ（全角）": "name_kana",
			"携帯電話番号(ハイフンなし)": "phone",
			"E-mail": "email",
			生年月日: "birthday",
			最終来店日: "last_visit_on",
			ご来店回数: "visit_count",
			"アレルギー・苦手食材": "allergies",
			備考: "note",
			住所: null,
		},
	);
	assert.deepEqual(
		map(
			"姓,名,セイ,メイ,TEL1,TEL2,会社名,メルマガ配信停止\n見本,花子,ミホン,ハナコ,03-0000-0001,090-0000-0002,,\n",
			"guests",
		),
		{
			姓: "last_name",
			名: "first_name",
			セイ: "last_name_kana",
			メイ: "first_name_kana",
			TEL1: "phone",
			TEL2: "phone2",
			会社名: "company",
			メルマガ配信停止: "marketing_opt_out",
		},
	);
	assert.deepEqual(
		map(
			"Last Name,First Name,Phone Number,Email Address,Visits\nMihon,Hanako,090-0000-0001,h@example.com,2\n",
			"guests",
		),
		{
			"Last Name": "last_name",
			"First Name": "first_name",
			"Phone Number": "phone",
			"Email Address": "email",
			Visits: "visit_count",
		},
	);
});

test("予約: 日付と時刻、日時 1 つ、大人と子ども", () => {
	assert.deepEqual(
		map(
			"予約番号,来店日,来店時間,人数,予約者名,電話番号,コース名,卓番,ステータス,予約経路,ご要望,店舗メモ,受付日時\n" +
				"A-1,2026/12/31,18:00,4,見本 花子,09000000001,見本コース,T1,確定,電話,窓ぎわ,常連,2026/12/01 10:00\n",
			"future_reservations",
		),
		{
			予約番号: "external_id",
			来店日: "date",
			来店時間: "time",
			人数: "party",
			予約者名: "name",
			電話番号: "phone",
			コース名: "course",
			卓番: "table",
			ステータス: "status",
			予約経路: "source",
			ご要望: "guest_request",
			店舗メモ: "staff_note",
			受付日時: "received_at",
		},
	);
	assert.deepEqual(
		map('来店日時,大人,子供,お名前,会計金額\n2026/11/3 18:00,2,1,見本 花子,"12,000"\n', "past_reservations"),
		{
			来店日時: "date_time",
			大人: "adults",
			子供: "children",
			お名前: "name",
			会計金額: "bill",
		},
	);
});

test("メニュー・営業時間", () => {
	assert.deepEqual(
		map(
			"カテゴリ,商品名,価格（税込）,テイクアウト価格,説明文,アレルゲン,おすすめ\n前菜,季節のサラダ,880,860,旬の野菜,卵,○\n",
			"menus",
		),
		{
			カテゴリ: "section",
			商品名: "name",
			"価格（税込）": "price",
			テイクアウト価格: "takeout_price",
			説明文: "description",
			アレルゲン: "allergens",
			おすすめ: "is_signature",
		},
	);
	assert.deepEqual(
		map("店舗名,曜日,ランチ営業時間,ディナー営業時間,定休日\n見本 本店,月,11:30-14:00,17:00-23:00,\n", "hours"),
		{
			店舗名: "store",
			曜日: "day",
			ランチ営業時間: "range",
			ディナー営業時間: "range2",
			定休日: "is_closed",
		},
	);
	assert.deepEqual(
		map(
			"店舗名,月,火,水,木,金,土,日,祝\n見本 本店,休,17:00-23:00,17:00-23:00,17:00-23:00,17:00-23:00,11:30-23:00,11:30-22:00,\n",
			"hours",
		),
		{
			店舗名: "store",
			月: "day_1",
			火: "day_2",
			水: "day_3",
			木: "day_4",
			金: "day_5",
			土: "day_6",
			日: "day_0",
			祝: "day_holiday",
		},
	);
});

const NO_HEADER = Array.from(
	{ length: 12 },
	(_, i) => `見本 ${"花太次三"[i % 4]}子,ミホン ハナコ,0900000${String(i).padStart(4, "0")},guest${i}@example.com`,
).join("\n");

test("見出しが無いファイルは、中身の形だけで当て、確度を低くする", () => {
	const table = read(NO_HEADER, { kind: "guests" });
	const guesses = guessColumns(table, "guests");
	assert.deepEqual(
		guesses.map(({ field }) => field),
		["name", "name_kana", "phone", "email"],
	);
	assert.ok(guesses.every(({ confidence, basis }) => confidence < 0.9 && basis === "content"));
	assert.deepEqual(missingFields("guests", guesses), []);
});

test("見出しと中身が食い違う列に印を付ける", () => {
	const rows = Array.from({ length: 10 }, (_, i) => `見本 花子,1990/1/${i + 1}`).join("\n");
	const [, phone] = guessColumns(read(`氏名,電話番号\n${rows}`), "guests");
	assert.equal(phone.isSuspicious, true);
	assert.ok(phone.confidence < 0.9);
});

test("足りない項目と、種類の取り違えに気づく", () => {
	const { map: found, table } = open("氏名,電話番号,生年月日\n見本 花子,09000000001,1990/1/1\n", "future_reservations");
	assert.deepEqual(missingFields("future_reservations", found.columns).length, 3);
	assert.equal(guessKind(table), "guests");
	assert.equal(guessKind(read("カテゴリ,商品名,価格\n前菜,季節のサラダ,880\n")), "menus");
	assert.equal(guessKind(read("予約日,予約時間,人数,氏名\n2026/12/31,18:00,2,見本 花子\n")), "future_reservations");
});

test("前に決めた当てはめを、同じ見出しのファイルで使い回す", () => {
	const csv = "氏名,電話番号,謎の列\n見本 花子,09000000001,A\n";
	const table = read(csv);
	const saved = toColumnMap(table, "guests", [
		{ index: 0, field: "name" },
		{ index: 1, field: "phone" },
		{ index: 2, field: "tags" },
	]);
	const again = guessColumns(read(csv), "guests", JSON.parse(JSON.stringify(saved)));
	assert.deepEqual(
		again.map(({ field, basis }) => [field, basis]),
		[
			["name", "saved"],
			["phone", "saved"],
			["tags", "saved"],
		],
	);
	assert.notEqual(
		guessColumns(read("氏名,電話番号,別の列\n見本 花子,09000000001,A\n"), "guests", saved)[2].field,
		"tags",
	);
	// 知らない項目・重なりは捨てる
	const odd = toColumnMap(table, "guests", [
		{ index: 0, field: "name" },
		{ index: 1, field: "name" },
		{ index: 2, field: "no_such_field" },
	]);
	assert.deepEqual(
		odd.columns.map(({ field }) => field),
		["name", null, null],
	);
});

test("AI に渡す材料に、客の情報が 1 つも入らない", () => {
	const secrets = [
		"見本",
		"花子",
		"ミホン",
		"ハナコ",
		"0000001",
		"hanako",
		"example",
		"窓ぎわ",
		"常連",
		"1990",
		"金",
		"佐々木",
	];
	const csv =
		"お客様名,カナ,TEL,メール,生年月日,備考,名字\n" +
		Array.from(
			{ length: 8 },
			() => "見本 花子,ミホン ハナコ,090-0000-0001,hanako@example.com,1990/1/1,窓ぎわ 常連 佐々木様の紹介,金",
		).join("\n");
	const request = buildAiColumnRequest(read(csv), "guests");
	const samples = JSON.stringify(request.columns.map(({ samples: found }) => found));
	for (const secret of secrets) assert.ok(!samples.includes(secret), `${secret} が入っている: ${samples}`);
	assert.deepEqual(request.columns[0], { index: 0, header: "お客様名", samples: ["漢漢 漢漢"], filledRatio: 1 });
	assert.deepEqual(request.columns[2].samples, ["000-0000-0000"]);

	// 見出しの無いファイルを «1 行目は見出し» と指定されても、1 行目の客を渡さない
	for (const headerRowNo of [undefined, null, 1]) {
		const text = JSON.stringify(buildAiColumnRequest(read(NO_HEADER, { headerRowNo }), "guests").columns);
		for (const secret of ["見本", "ミホン", "guest", "example"])
			assert.ok(!text.includes(secret), `${headerRowNo}: ${text}`);
	}
});

test("AI に渡す見本: 状態や曜日だけの列は言葉のまま、名前は種類だけ", () => {
	const rows = ["確定", "キャンセル", "来店済み", "確定", "確定", "無断キャンセル"]
		.map((status) => `金,${status}`)
		.join("\n");
	const [name, status] = buildAiColumnRequest(read(`お名前,状況\n${rows}\n見本,確定`), "future_reservations").columns;
	assert.ok(status.samples.includes("確定"));
	assert.ok(name.samples.length > 0);
	assert.equal(maskValue("金 太郎"), "漢 漢漢");
	assert.equal(maskValue("大人2名"), "大人0名");
	assert.equal(maskValue("平成2年1月1日"), "平成0年0月0日");
});

test("AI の答えは下書き。はっきり当てた列は変えず、知らない項目・重なり・範囲の外を捨てる", () => {
	const guesses = guessColumns(
		read("氏名,電話番号,連絡手段,謎\n見本 花子,09000000001,あ,い\n見本 太郎,09000000002,う,え\n"),
		"guests",
	);
	const merged = applyAiColumns(guesses, "guests", [
		{ index: 0, field: "note", confidence: 1 },
		{ index: 2, field: "tags", confidence: 0.99 },
		{ index: 3, field: "tags" },
		{ index: 3, field: "drop table" },
		{ index: 9, field: "note" },
	]);
	assert.deepEqual(
		merged.map(({ field, basis }) => [field, basis]),
		[
			["name", "header"],
			["phone", "header"],
			["tags", "ai"],
			[null, null],
		],
	);
	assert.ok(merged[2].confidence <= 0.85);
});

test("予約: «予約日» は、来店日の列があれば受け付けた日、無ければ来店の日", () => {
	const received = map(
		"予約番号,予約日,来店日,来店時間,人数,氏名\nA-1,2026/12/01,2026/12/31,18:00,2,見本 花子\n",
		"future_reservations",
	);
	assert.deepEqual([received.予約日, received.来店日], ["received_at", "date"]);
	const swapped = map(
		"来店日,予約日,来店時間,人数,氏名\n2026/12/31,2026/12/01,18:00,2,見本 花子\n",
		"future_reservations",
	);
	assert.deepEqual([swapped.予約日, swapped.来店日], ["received_at", "date"]);
	const visit = map("予約日,予約時間,人数,氏名\n2026/12/31,18:00,2,見本 花子\n", "future_reservations");
	assert.equal(visit.予約日, "date");
	const both = map(
		"予約日時,ご来店日時,人数,氏名\n2026/12/01 10:00,2026/12/31 18:00,2,見本 花子\n",
		"future_reservations",
	);
	assert.deepEqual([both.予約日時, both.ご来店日時], ["received_at", "date_time"]);
});

test("名前: 括弧の中の «セイ・メイ・カナ・姓・名» で、読みと姓名を取り違えない", () => {
	const row = "見本,花子,ミホン,ハナコ,09000000001";
	for (const headers of [
		"お名前（姓）,お名前（名）,お名前（セイ）,お名前（メイ）,電話",
		"氏名(姓),氏名(名),氏名(姓カナ),氏名(名カナ),電話",
		"姓,名,姓（カナ）,名（カナ）,電話",
		"お客様姓,お客様名（名）,セイ,メイ,電話",
	]) {
		const found = Object.values(map(`${headers}\n${row}\n`, "guests"));
		assert.deepEqual(found, ["last_name", "first_name", "last_name_kana", "first_name_kana", "phone"], headers);
	}
	const [name, kana] = Object.values(map("お名前,お名前（カナ）\n見本 花子,ミホン ハナコ\n", "guests"));
	assert.deepEqual([name, kana], ["name", "name_kana"]);
});

test("足りない項目: 過去の予約の人数、開店だけで閉店の無い営業時間に、始める前に気づく", () => {
	const missing = (csv: string, kind: ImportKind) => missingFields(kind, open(csv, kind).map.columns).length;
	assert.equal(missing("来店日,氏名\n2026/11/3,見本 花子\n", "past_reservations"), 1);
	assert.equal(missing("来店日,人数,氏名\n2026/11/3,2,見本 花子\n", "past_reservations"), 0);
	assert.ok(missing("曜日,開店\n月,11:00\n", "hours") > 0);
	assert.equal(missing("曜日,開店,閉店\n月,11:00,22:00\n", "hours"), 0);
});

test("メニュー: 品名の列が無い表の «メニュー» は品名。ただし確度は下げて確かめてもらう", () => {
	const guesses = guessColumns(read("メニュー,価格\nサラダ,880\nスープ,500\n"), "menus");
	assert.deepEqual(
		guesses.map(({ field }) => field),
		["name", "price"],
	);
	assert.ok(guesses[0].confidence < 0.9);
	assert.deepEqual(Object.values(map("メニュー,品名,価格\nランチ,サラダ,880\n", "menus")), [
		"serving_slots",
		"name",
		"price",
	]);
});

test("AI に渡す見出し: 中身が見出しの所にある列だけを伏せ、本当の見出しは渡す", () => {
	const rows = Array.from({ length: 6 }, (_, i) => `見本 花子,09000000${String(i).padStart(3, "0")},窓ぎわ`).join("\n");
	// 見出しの無いファイルを、店が «1 行目が見出し» と決めた
	const wrong = buildAiColumnRequest(read(`見本 太郎,090-0000-0009,左きき\n${rows}`, { headerRowNo: 1 }), "guests");
	assert.doesNotMatch(JSON.stringify(wrong.columns), /見本|太郎|0009|左きき/);
	const headers = (csv: string) =>
		buildAiColumnRequest(read(csv, { headerRowNo: 1 }), "guests").columns.map(({ header }) => header);
	assert.deepEqual(headers(`氏名,電話番号,連絡のしかた\n${rows.replace(/窓ぎわ/g, "SMS 1")}`), [
		"氏名",
		"電話番号",
		"連絡のしかた",
	]);
	// 1 列だけが客の名前（紹介した人など）でも、その名前は渡さない
	const mixed = headers(`氏名,電話番号,見本 三郎\n${rows.replace(/窓ぎわ/g, "鈴木 次郎")}`);
	assert.deepEqual(mixed, ["氏名", "電話番号", "漢漢 漢漢"]);
	const surnames = headers(`氏名,電話番号,三田\n${rows.replace(/窓ぎわ/g, "鈴木")}`);
	assert.ok(!surnames.includes("三田"), JSON.stringify(surnames));
});
