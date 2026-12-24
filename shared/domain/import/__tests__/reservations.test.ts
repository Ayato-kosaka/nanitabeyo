import assert from "node:assert/strict";
import test from "node:test";
import { toPreviousRows, type PlanAction } from "../plan";
import { planReservationImport, type ExistingReservation, type ReservationPlanInput } from "../planReservations";
import type { ExistingGuest } from "../match";
import {
	convertReservations,
	type ImportedReservation,
	type ReservationConvertOptions,
	type ReservationImportKind,
} from "../reservations";
import { codes, open } from "./helpers";

/** 2026-12-24 15:00（東京） */
const NOW = Date.parse("2026-12-24T06:00:00Z");
const COURSES = [
	{ id: "c1", name: "見本コース" },
	{ id: "c2", name: "飲み放題" },
];
const TABLES = [
	{ id: "t1", name: "T1" },
	{ id: "t2", name: "T2" },
	{ id: "k1", name: "個室A" },
];
function reservations(kind: ReservationImportKind, csv: string, more: Partial<ReservationConvertOptions> = {}) {
	const { table, map } = open(csv, kind);
	const options = {
		kind,
		nowMs: NOW,
		timeZone: "Asia/Tokyo",
		dayEndHour: 29,
		courses: COURSES,
		tables: TABLES,
		...more,
	};
	return { table, rows: convertReservations(table, map, options) };
}
function plan(kind: ReservationImportKind, csv: string, more: Partial<ReservationPlanInput> = {}) {
	const { table, rows } = reservations(kind, csv);
	const made = planReservationImport({
		kind,
		nowMs: NOW,
		counts: table.counts,
		rows,
		existing: [],
		guests: [],
		...more,
	});
	assert.ok(made.summary.isBalanced, JSON.stringify(made.summary));
	assert.equal(made.actions.length, table.counts.data);
	return made;
}
const typesOf = (actions: readonly PlanAction<ImportedReservation>[]) =>
	actions.map((action) => (action.type === "skip" ? action.reason : action.type));

const FUTURE = [
	"予約番号,来店日,来店時間,人数,予約者名,フリガナ,電話番号,コース名,卓番,ステータス,予約経路,ご要望,アレルギー,店舗メモ,担当者",
	'A-1,2026/12/31(木),18:00〜20:00,大人2名 子供1名,見本 花子様,ﾐﾎﾝ ﾊﾅｺ,9000000001,見本コース×3、飲み放題×2,T1+T2,予約確定,電話,誕生日です,"えび、そば",常連,受付 太郎',
	"A-2,R8.12.31,25時30分,4名,見本 太郎,,090-0000-0002,知らないコース,特別室,仮予約,ネット,,,,",
	"A-3,2027/1/1,1:00,2,鈴木 次郎,,090-0000-0003,席のみ,個室A,,,,,,",
	"A-4,12/30,1900,5〜6名,鈴木 三郎,,,,,,,,,,",
	"A-5,2026/12/31,,2,鈴木 四郎,,,,,,,,,,",
	"A-6,2026/13/31,18:00,2,鈴木 五郎,,,,,,,,,,",
	"A-7,2026/12/31,18:00,,鈴木 六郎,,,,,,,,,,",
].join("\n");

test("この先の予約: 日付・時刻・人数・コース・卓を読む", () => {
	const { rows } = reservations("future_reservations", FUTURE);
	const [first, second, third, fourth, noTime, badDate, noParty] = rows;
	const record = first.record as ImportedReservation;
	assert.deepEqual(
		[
			record.externalId,
			record.serviceDate,
			record.startMinute,
			record.durationMinutes,
			record.partySize,
			record.childCount,
		],
		["A-1", "2026-12-31", 1080, 120, 3, 1],
	);
	assert.equal(new Date(record.startMs).toISOString(), "2026-12-31T09:00:00.000Z");
	assert.deepEqual(
		[record.guestName, record.guestNameKana, record.guestPhoneE164],
		["見本 花子", "ミホン ハナコ", "+819000000001"],
	);
	assert.deepEqual(record.courses, [
		{ courseId: "c1", name: "見本コース", quantity: 3, unitAmount: null },
		{ courseId: "c2", name: "飲み放題", quantity: 2, unitAmount: null },
	]);
	assert.deepEqual([record.tableIds, record.status, record.sourceMedia], [["t1", "t2"], "confirmed", "電話"]);
	assert.deepEqual([record.guestRequest, record.allergies], ["誕生日です", ["えび", "そば"]]);
	assert.equal(record.staffNote, "常連\n担当: 受付 太郎");
	assert.deepEqual(codes(first, "check"), []);

	assert.deepEqual([second.record?.serviceDate, second.record?.startMinute], ["2026-12-31", 1530]);
	assert.deepEqual(codes(second, "check").sort(), ["course_unknown", "status_tentative", "table_unknown"]);
	assert.deepEqual(
		[second.record?.tableIds, second.record?.courses[0].courseId, second.record?.courses[0].name],
		[[], null, "知らないコース"],
	);
	assert.match(second.record?.staffNote ?? "", /前の台帳の卓: 特別室/);

	// 暦の 1/1 1:00 は、12/31 の営業日の 25:00
	assert.deepEqual([third.record?.serviceDate, third.record?.startMinute], ["2026-12-31", 1500]);
	assert.equal(new Date(third.record?.startMs ?? 0).toISOString(), "2026-12-31T16:00:00.000Z");
	assert.deepEqual(
		[codes(third, "check"), third.record?.courses, third.record?.tableIds],
		[["time_late_night"], [], ["k1"]],
	);

	assert.deepEqual(
		[fourth.record?.serviceDate, fourth.record?.startMinute, fourth.record?.partySize],
		["2026-12-30", 1140, 6],
	);
	assert.deepEqual(codes(fourth, "check"), ["date_no_year", "count_range"]);

	assert.deepEqual([noTime.record, codes(noTime, "blocked")], [null, ["time_missing"]]);
	assert.deepEqual([badDate.record, codes(badDate, "blocked")], [null, ["date_invalid"]]);
	assert.deepEqual([noParty.record, codes(noParty, "blocked")], [null, ["count_missing"]]);
});

test("日時の欄に終わりの時刻まで書いてあると、滞在の長さになる", () => {
	const [row] = reservations(
		"future_reservations",
		"来店日時,氏名,人数\n2026年12月31日(木) 18:00〜20:30,見本 花子,2\n",
	).rows;
	assert.deepEqual([row.record?.startMinute, row.record?.durationMinutes], [1080, 150]);
});

test("コースの名前に値段が付いている・区切りがゆれている", () => {
	const courses = (cell: string) =>
		reservations("future_reservations", `日付,時刻,人数,コース\n2026/12/31,18:00,2,"${cell}"\n`).rows[0].record
			?.courses;
	assert.deepEqual(courses("見本コース 5,000円"), [
		{ courseId: "c1", name: "見本コース", quantity: 2, unitAmount: 5000 },
	]);
	assert.deepEqual(courses("見本コース×2/飲み放題×1"), [
		{ courseId: "c1", name: "見本コース", quantity: 2, unitAmount: null },
		{ courseId: "c2", name: "飲み放題", quantity: 1, unitAmount: null },
	]);
	assert.deepEqual(courses("席のみのご予約"), []);
});

test("日時が 1 つの欄・終わりの時刻・人数の内訳・滞在の分数", () => {
	const { rows } = reservations(
		"future_reservations",
		[
			"来店日時,退店予定時刻,大人,子供,お名前",
			"2026/12/31 18:30,20:30,2,1,見本 花子",
			"2027/01/01 00:30,2:00,2,0,見本 太郎",
			"46387.770833,2026/12/31 20:00,2,,見本 次郎",
		].join("\n"),
	);
	assert.deepEqual(
		rows.map(({ record }) => [
			record?.serviceDate,
			record?.startMinute,
			record?.durationMinutes,
			record?.partySize,
			record?.childCount,
		]),
		[
			["2026-12-31", 1110, 120, 3, 1],
			["2026-12-31", 1470, 90, 2, 0],
			["2026-12-31", 1110, 90, 2, 0],
		],
	);
	assert.deepEqual(codes(rows[1]), ["time_late_night"]);
	const [row] = reservations("future_reservations", "日付,時刻,人数,滞在時間\n2026/12/31,18:00,2,2時間半\n").rows;
	assert.equal(row.record?.durationMinutes, 150);
});

const PAST = [
	"来店日,来店時間,人数,名前,電話番号,状態,会計金額,備考",
	'2026/11/3,18:00,2,見本 花子,9000000001,来店済み,"12,000円",',
	"2026/11/4,18:00,2,見本 太郎,,,,",
	"2026/11/5,18:00,2,見本 次郎,090-0000-0002,無断キャンセル,,",
	"2026/11/6,18:00,2,見本 三郎,,キャンセル,,",
	"2026/11/7,18:00,2,見本 四郎,,未来店,,",
	"2026/11/8,,2,見本 五郎,,来店,,",
	"2027/1/8,18:00,2,見本 六郎,,予約,,",
].join("\n");

test("過去の予約: 状態を読み、分からないものは来店したとみなし、怪しいものは印を付ける", () => {
	const { rows } = reservations("past_reservations", PAST, { defaultStartMinute: 1080 });
	assert.deepEqual(
		rows.map(({ record }) => record?.status),
		["left", "left", "no_show", "cancelled", "no_show", "left", "left"],
	);
	assert.equal(rows[0].record?.billAmount, 12000);
	assert.deepEqual(codes(rows[4], "check"), ["status_assumed"]);
	assert.deepEqual([rows[5].record?.startMinute, codes(rows[5], "fixed")], [1080, ["time_missing"]]);
	assert.equal(reservations("past_reservations", PAST).rows[5].record, null, "既定の時刻を決めなければ入れない");
});

test("計画: 過ぎた予約・取り消した予約・まだ来ていない予約を、理由つきで飛ばす", () => {
	const csv = [
		"日付,時刻,人数,名前,状態",
		"2026/12/24,14:00,2,見本 花子,確定",
		"2026/12/24,18:00,2,見本 花子,確定",
		"2026/12/25,18:00,2,見本 太郎,キャンセル",
	].join("\n");
	assert.deepEqual(typesOf(plan("future_reservations", csv).actions), ["already_past", "create", "cancelled"]);
	assert.deepEqual(typesOf(plan("past_reservations", csv).actions), ["create", "not_past_yet", "not_past_yet"]);
});

test("計画: コースごとに行が分かれた 1 件の予約をまとめる。同じ人の別の予約は残す", () => {
	const csv = [
		"予約番号,日付,時刻,人数,名前,電話,コース,卓",
		"A-1,2026/12/31,18:00,4,見本 花子,09000000001,見本コース,T1",
		"A-1,2026/12/31,18:00,4,見本 花子,09000000001,飲み放題,T2",
		",2026/12/31,19:00,2,見本 太郎,09000000002,,",
		",2026/12/31,19:00,2,見本 太郎,09000000002,,",
		",2026/12/31,19:00,6,見本 太郎,09000000002,,",
	].join("\n");
	const made = plan("future_reservations", csv);
	assert.deepEqual(typesOf(made.actions), ["create", "into_row", "create", "into_row", "create"]);
	const [first, , second, , third] = made.actions;
	assert.ok(first.type === "create" && second.type === "create" && third.type === "create");
	assert.deepEqual(
		first.record.courses.map(({ courseId }) => courseId),
		["c1", "c2"],
	);
	assert.deepEqual(first.record.tableIds, ["t1", "t2"]);
	assert.notEqual(second.record.externalId, third.record.externalId);
});

test("計画: 客とは電話と名前で結び、新しい客は 1 人にまとめ、名前だけの予約に顧客を作らない", () => {
	const csv = [
		"日付,時刻,人数,名前,電話",
		"2026/12/30,18:00,2,見本 花子,9000000001",
		"2026/12/31,18:00,2,鈴木 次郎,9000000002",
		"2027/1/2,18:00,2,鈴木次郎,9000000002",
		"2027/1/3,18:00,2,鈴木 三郎,",
		"2027/1/4,18:00,2,見本 太郎,9000000001",
	].join("\n");
	const guests = [
		{
			id: "g1",
			name: "見本 花子",
			nameKana: null,
			phoneE164: "+819000000001",
			email: null,
			birthday: null,
		} as ExistingGuest,
	];
	const made = plan("future_reservations", csv, { guests });
	assert.deepEqual(made.guestLinks, {
		2: { guestId: "g1" },
		3: { newGuest: 0 },
		4: { newGuest: 0 },
		5: null,
		6: { newGuest: 1 },
	});
	assert.deepEqual(
		made.newGuests.map(({ name }) => name),
		["鈴木 次郎", "見本 太郎"],
	);
	assert.deepEqual(JSON.parse(JSON.stringify(made)), made);
});

test("計画: もう台帳にある予約を 2 回作らない。取り消した予約も生き返らせない", () => {
	const csv = "日付,時刻,人数,名前,電話\n2026/12/30,18:00,2,見本 花子,9000000001\n";
	const { rows } = reservations("future_reservations", csv);
	const existing: ExistingReservation[] = [
		{ ...(rows[0].record as ImportedReservation), id: "r1", source: "phone", status: "cancelled" },
	];
	assert.deepEqual(typesOf(plan("future_reservations", csv, { existing }).actions), ["already_in_ledger"]);
});

test("上げ直し: 変わった所だけを変え、店が動かした日時は残す", () => {
	const header = "予約番号,日付,時刻,人数,名前,電話,店舗メモ\n";
	const file = (rows: string[]) => header + rows.join("\n");
	const first = file([
		"A-1,2026/12/30,18:00,2,見本 花子,9000000001,",
		"A-2,2026/12/30,19:00,2,見本 太郎,9000000002,",
		"A-3,2026/12/30,20:00,2,見本 次郎,9000000003,",
		"A-4,2026/12/30,21:00,2,見本 三郎,9000000004,",
	]);
	const made = plan("future_reservations", first);
	const ids = Object.fromEntries(made.actions.map(({ rowNo }) => [rowNo, `r${rowNo}`]));
	const previous = toPreviousRows(made.actions, ids);
	const existing = previous.map(
		({ targetId, record }): ExistingReservation => ({ ...record, id: targetId, source: "import" }),
	);
	assert.deepEqual(
		typesOf(plan("future_reservations", first, { previous, existing }).actions),
		Array(4).fill("unchanged"),
	);

	const moved = existing
		.filter(({ externalId }) => externalId !== "A-3")
		.map((one) => (one.externalId === "A-2" ? { ...one, startMinute: 1170, startMs: one.startMs + 1_800_000 } : one));
	const again = plan(
		"future_reservations",
		file([
			"A-1,2026/12/30,18:30,3,見本 花子,9000000001,",
			"A-2,2026/12/31,19:00,4,見本 太郎,9000000002,",
			"A-3,2026/12/30,20:00,2,見本 次郎,9000000003,",
			"A-5,2026/12/30,21:00,2,見本 四郎,9000000005,",
		]),
		{ previous, existing: moved },
	);
	assert.deepEqual(typesOf(again.actions), ["update", "update", "removed_by_store", "create"]);
	const [hanako, taro] = again.actions;
	assert.ok(hanako.type === "update" && taro.type === "update");
	assert.deepEqual(Object.keys(hanako.patch).sort(), ["partySize", "startMinute", "startMs"]);
	assert.deepEqual(
		taro.patch,
		{ partySize: 4 },
		"日付だけがファイルの値になり、時刻が店の値のまま残ると別の時刻の予約になる",
	);
	assert.deepEqual(taro.kept.map(({ field }) => field).sort(), ["serviceDate", "startMs"]);
	assert.deepEqual(again.missingTargetIds, ["r5"]);
});
