import assert from "node:assert/strict";
import test from "node:test";
import {
	csvCell,
	csvChunks,
	guestSheet,
	hoursSheet,
	reservationSheet,
	STATUS_LABELS,
	templateCsv,
	toCsv,
	type CsvSheet,
	type GuestExportRow,
	type HoursExportRow,
	type ReservationExportRow,
} from "../export";
import { guessColumns, missingFields } from "../columns";
import { IMPORT_FIELDS, IMPORT_KINDS } from "../fields";
import { convertGuests } from "../guests";
import { convertHours } from "../hours";
import { planGuestImport } from "../plan";
import { planHoursImport, type HoursPlanInput } from "../planHours";
import { convertMenus } from "../menus";
import { convertReservations } from "../reservations";
import { parseStatus } from "../status";
import { codes, open, read } from "./helpers";

const STORES = [
	{ id: "s1", names: ["見本 本店", "本店"] },
	{ id: "s2", names: ["見本 駅前店"] },
];
const hours = (csv: string, more: Partial<HoursPlanInput> = {}) => {
	const { table, map } = open(csv, "hours");
	const rows = convertHours(table, map, { today: "2026-12-24", stores: STORES });
	const plan = planHoursImport({ counts: table.counts, rows, ...more });
	assert.ok(plan.summary.isBalanced, JSON.stringify(plan.summary));
	return { rows, plan };
};
const slot = (start: number, end: number) => ({ startMinute: start * 60, endMinute: end * 60 });

test("営業時間: 1 行 1 店 1 曜日。昼と夜の行をまとめ、店の結合したセルを引き継ぐ", () => {
	const { rows, plan } = hours(
		[
			"店舗名,曜日,開店,閉店,定休日",
			"見本　本店,月,,,○",
			",火〜金,11:00,14:00,",
			",火〜金,17:00,翌1:00,",
			",土日,11:00,23:00,",
			",祝日,11:00,22:00,",
			"見本 駅前店,毎日,11:00,22:00,",
			"知らない店,月,11:00,22:00,",
			"見本 駅前店,月,15:00,23:00,",
		].join("\n"),
	);
	assert.deepEqual(codes(rows[6], "blocked"), ["store_unknown"]);
	assert.deepEqual(
		plan.actions.map((action) => (action.type === "skip" ? action.reason : action.type)),
		["create", "create", "into_row", "create", "create", "create", "blocked", "conflicts_with_row"],
	);
	const [main, station] = plan.stores;
	assert.deepEqual(main.week[1], { isClosed: true, slots: [] });
	assert.deepEqual(main.week[3], { isClosed: false, slots: [slot(11, 14), slot(17, 25)] });
	assert.deepEqual(main.week.holiday, { isClosed: false, slots: [slot(11, 22)] });
	assert.deepEqual([main.missingDays, main.isPartial, station.missingDays], [[], false, []]);
});

test("営業時間: 曜日が横に並ぶ形と、一部の曜日だけのファイル", () => {
	const wide = hours(
		"店舗,月,火,水,木,金,土,日\n本店,定休日,11:30〜14:00/17:00〜23:00,17:00〜23:00,17:00〜23:00,17:00〜翌2:00,11:30〜23:00,11:30〜22:00\n",
	).plan.stores[0];
	assert.deepEqual(wide.week[2], { isClosed: false, slots: [slot(11.5, 14), slot(17, 23)] });
	assert.deepEqual(wide.week[5], { isClosed: false, slots: [slot(17, 26)] });
	assert.equal(wide.isPartial, false);

	const partial = hours("店舗,曜日,営業時間\n本店,土日,11:00-23:00\n").plan.stores[0];
	assert.deepEqual([partial.missingDays, partial.isPartial], [[1, 2, 3, 4, 5], true]);
});

test("営業時間: 1 行 1 店で «定休日» に曜日を書く形", () => {
	const { plan } = hours(
		["店舗,営業日,営業時間,定休日,L.O.", "本店,月～土,17:00～24:00,日,23:00", "見本 駅前店,,11:00～22:00,火・水,"].join(
			"\n",
		),
	);
	const [main, station] = plan.stores;
	assert.deepEqual(
		[main.week[0], main.week[6], main.isPartial],
		[{ isClosed: true, slots: [] }, { isClosed: false, slots: [slot(17, 24)] }, false],
	);
	assert.deepEqual([station.week[2]?.isClosed, station.week[1]?.isClosed, station.isPartial], [true, false, false]);
	for (const word of ["年中無休", "不定休", "なし"]) {
		const [store] = hours(`店舗,営業時間,定休日\n本店,11:00-22:00,${word}\n`).plan.stores;
		assert.ok(Object.values(store.week).every((day) => day && !day.isClosed) && !store.isPartial, word);
	}
	// 曜日ごとの時間を 1 つの欄に書いたものは、混ぜずに直してもらう
	const { rows } = hours("店舗,曜日,営業時間\n本店,毎日,月〜金 11:00〜14:00 / 土日 11:00〜22:00\n");
	assert.deepEqual(codes(rows[0], "blocked"), ["hours_invalid", "required_missing"]);
});

test("営業時間: 特別な日と、いまの営業時間との比べ", () => {
	const csv = "店舗,日付,営業時間\n本店,2026/12/31,17:00-22:00\n本店,2027/1/1,休み\n";
	const { plan } = hours(csv, {
		existing: { s1: { week: {}, exceptions: { "2027-01-01": { isClosed: true, slots: [] } } } },
	});
	assert.deepEqual(plan.stores[0].exceptions, [
		{ date: "2026-12-31", isClosed: false, slots: [slot(17, 22)] },
		{ date: "2027-01-01", isClosed: true, slots: [] },
	]);
	assert.deepEqual(
		plan.actions.map(({ type }) => type),
		["create", "unchanged"],
	);
});

const text = ({ headers, rows }: CsvSheet) => toCsv(headers, rows);

test("営業時間を書き出して取り込むと、同じ営業時間に戻る", () => {
	const rows: HoursExportRow[] = [
		{ storeName: "見本 本店", on: { day: 1 }, slots: [] },
		{ storeName: "見本 本店", on: { day: 2 }, slots: [slot(11, 14), slot(15, 16), slot(17, 25)] },
		{ storeName: "見本 本店", on: { day: "holiday" }, slots: [slot(11, 14)] },
		{ storeName: "見本 本店", on: { date: "2027-01-01" }, slots: [] },
	];
	const [store] = hours(text(hoursSheet(rows))).plan.stores;
	assert.deepEqual(store.week, {
		1: { isClosed: true, slots: [] },
		2: { isClosed: false, slots: rows[1].slots },
		holiday: { isClosed: false, slots: rows[2].slots },
	});
	assert.deepEqual(store.exceptions, [{ date: "2027-01-01", isClosed: true, slots: [] }]);
});

test("CSV: 式になる文字を無害にし、数はそのまま、改行と引用符を囲む", () => {
	for (const danger of [
		"=1+1",
		"+81",
		"-1",
		"@SUM(A1)",
		"\t=1",
		"\r=1",
		"＝1+1",
		"＋1",
		"  =1",
		'=HYPERLINK("http://example.com","x")',
	]) {
		const cell = csvCell(danger);
		const inner = cell.startsWith('"') ? cell.slice(1) : cell;
		assert.ok(inner.startsWith("'"), JSON.stringify(cell));
	}
	assert.equal(csvCell(-5), "-5");
	assert.equal(csvCell("見本, 花子"), '"見本, 花子"');
	assert.equal(csvCell('彼は "鈴木"\n様'), '"彼は ""鈴木""\n様"');
	assert.deepEqual([csvCell(null), csvCell(true), csvCell(false), csvCell(Number.NaN)], ["", "○", "", ""]);
	const csv = toCsv(["氏名"], [["見本 花子"]]);
	assert.deepEqual([...new TextEncoder().encode(csv)].slice(0, 3), [0xef, 0xbb, 0xbf]);
	assert.equal(csv, "\ufeff氏名\r\n見本 花子\r\n");
});

test("CSV: 大きい表を小分けに書き出し、つなぐと同じになる", () => {
	const rows = Array.from({ length: 1201 }, (_, i) => [i, `客${i}`]);
	const chunks = [...csvChunks(["番号", "氏名"], rows)];
	assert.equal(chunks.length, 3);
	assert.equal(chunks.join(""), toCsv(["番号", "氏名"], rows));
	assert.deepEqual([...csvChunks(["番号"], [])], ["\ufeff番号\r\n"]);
});

const GUEST: GuestExportRow = {
	id: "00000000-0000-4000-8000-000000000001",
	name: "=見本 花子",
	nameKana: "ミホン ハナコ",
	company: null,
	phoneE164: "+819000000001",
	email: "hanako@example.com",
	birthday: "1990-01-01",
	allergies: ["えび", "そば"],
	preferences: "窓ぎわ",
	note: "-10 分遅れることが多い\n静かな席",
	tags: ["常連"],
	isVip: true,
	isBlocked: false,
	marketingOptIn: true,
	marketingAgreedOn: "2026-04-01",
	visitCount: 9,
	noShowCount: 1,
	cancelCount: 2,
	firstVisitOn: "2025-01-01",
	lastVisitOn: "2026-11-03",
};

test("顧客を書き出して取り込んでも、客は増えず、値も変わらない（電話の無い客も）", () => {
	const people = [
		GUEST,
		{
			...GUEST,
			id: "00000000-0000-4000-8000-000000000002",
			name: "鈴木 次郎",
			nameKana: null,
			phoneE164: null,
			email: null,
		},
	];
	const { table, map } = open(text(guestSheet(people)), "guests");
	assert.ok(
		map.columns.every(({ field }) => field !== null),
		JSON.stringify(map.columns),
	);
	const rows = convertGuests(table, map, { today: "2026-12-24" });
	assert.deepEqual([rows[0].record?.name, rows[0].record?.phoneE164], [GUEST.name, GUEST.phoneE164]);
	const existing = people.map(
		({ visitCount: _v, noShowCount: _n, cancelCount: _c, marketingAgreedOn: _m, ...one }) => ({
			...one,
			importedVisitCount: 2,
		}),
	);
	const { actions, summary } = planGuestImport({ counts: table.counts, rows, existing });
	assert.deepEqual(
		actions.map(({ type }) => type),
		["unchanged", "unchanged"],
	);
	assert.equal(summary.keptFields, 0);
});

const RESERVATION: ReservationExportRow = {
	code: "A-0001",
	receivedAt: "2026-12-01 10:00",
	serviceDate: "2026-12-31",
	startMinute: 1530,
	endMinute: 1620,
	partySize: 3,
	childCount: 1,
	status: "confirmed",
	sourceLabel: "電話",
	courses: [{ name: "見本コース", quantity: 3 }],
	tableNames: ["T1", "T2"],
	billAmount: null,
	staffName: null,
	occasion: "誕生日",
	guestName: "見本 花子",
	guestNameKana: "ミホン ハナコ",
	guestPhoneE164: "+819000000001",
	guestEmail: null,
	guestCompany: null,
	allergies: ["えび"],
	guestRequest: "窓ぎわ",
	staffNote: null,
};

test("予約を書き出して読むと、同じ予約に戻る", () => {
	const { table, map } = open(text(reservationSheet([RESERVATION], { canReadGuest: true })), "future_reservations");
	assert.ok(
		map.columns.every(({ field }) => field !== null),
		JSON.stringify(map.columns),
	);
	const [{ record, notes }] = convertReservations(table, map, {
		kind: "future_reservations",
		nowMs: Date.parse("2026-12-24T06:00:00Z"),
		timeZone: "Asia/Tokyo",
		dayEndHour: 29,
		tables: [
			{ id: "t1", name: "T1" },
			{ id: "t2", name: "T2" },
		],
	});
	assert.deepEqual(notes, []);
	assert.deepEqual(
		[record?.serviceDate, record?.startMinute, record?.durationMinutes, record?.partySize, record?.childCount],
		["2026-12-31", 1530, 90, 3, 1],
	);
	assert.deepEqual(
		[record?.guestPhoneE164, record?.tableIds, record?.courses[0].quantity],
		["+819000000001", ["t1", "t2"], 3],
	);
});

test("顧客の書き出しの権限が無い人には、予約の名前・電話・要望を伏せ、列は残す", () => {
	const hidden = text(reservationSheet([RESERVATION], { canReadGuest: false }));
	for (const secret of ["見本 花子", "ミホン", "090", "えび", "窓ぎわ"]) assert.ok(!hidden.includes(secret), secret);
	assert.ok(hidden.includes("A-0001") && hidden.includes("見本コース×3"));
	const shown = text(reservationSheet([RESERVATION], { canReadGuest: true }));
	assert.equal(hidden.split("\r\n")[0], shown.split("\r\n")[0]);
});

test("書き出しの状態の言葉を、取り込みがそのまま読める", () => {
	for (const [status, label] of Object.entries(STATUS_LABELS)) {
		const expected = { hold: "requested", paid: "left", deleted: "cancelled" }[status] ?? status;
		assert.equal(parseStatus(label).status, expected, label);
	}
});

test("ひな形は、どの種類もそのまま取り込める", () => {
	for (const kind of IMPORT_KINDS) {
		const table = read(templateCsv(kind), { kind });
		const guesses = guessColumns(table, kind);
		assert.ok(
			guesses.every(({ basis, confidence }) => basis === "header" && confidence === 1),
			`${kind}: ${JSON.stringify(guesses)}`,
		);
		assert.deepEqual(missingFields(kind, guesses), []);
	}
});

test("ひな形の見本の行は、消し忘れても取り込まない。書き換えた行は店の行として読む", () => {
	const options = { today: "2026-12-24", stores: STORES, defaultStoreId: "s1" };
	const convert = {
		guests: (csv: string) => {
			const { table, map } = open(csv, "guests");
			return convertGuests(table, map, options);
		},
		reservations: (csv: string, kind: "future_reservations" | "past_reservations") => {
			const { table, map } = open(csv, kind);
			return convertReservations(table, map, { kind, nowMs: 0, timeZone: "Asia/Tokyo", dayEndHour: 29 });
		},
		menus: (csv: string) => {
			const { table, map } = open(csv, "menus");
			return convertMenus(table, map);
		},
		hours: (csv: string) => {
			const { table, map } = open(csv, "hours");
			return convertHours(table, map, options);
		},
	};
	for (const kind of IMPORT_KINDS) {
		const read = (csv: string) =>
			kind === "future_reservations" || kind === "past_reservations"
				? convert.reservations(csv, kind)
				: convert[kind](csv);
		const [example] = read(templateCsv(kind));
		assert.deepEqual([example.skipReason, example.record, example.notes], ["example", null, []], kind);
		const [edited] = read(templateCsv(kind).replace("（記入例）", "").replace("見本 本店", "本店"));
		assert.deepEqual([edited.skipReason, edited.record === null], [null, false], kind);
	}
	// 見本の区分・店の名前が、次の行の空欄へ引き継がれない
	const [, next] = convert.menus(`${templateCsv("menus")}ランチ,,見本の丼,,,900,,,,\n`);
	assert.deepEqual([next.record?.name, next.record?.sectionName], ["見本の丼", null]);
	const [, hoursRow] = convert.hours(`${templateCsv("hours")},火,11:00-14:00,,\n`);
	assert.equal(hoursRow.record?.storeId, "s1");
});

test("どの項目も、自分の見出しと言葉で自分に当たる", () => {
	for (const kind of IMPORT_KINDS)
		for (const { id, label } of IMPORT_FIELDS[kind]) {
			if (id === "extra") continue;
			// 料理名の列が無い表では «提供の時間帯» の列を料理名とみなすため、料理名の列を並べて確かめる
			const other = id === "serving_slots" ? "料理名" : "謎の列";
			const [guess] = guessColumns(read(`${label},${other}\n,\nx,y\n`, { kind, headerRowNo: 1 }), kind);
			assert.equal(guess.field, id, `${kind}: ${label}`);
		}
});

test("書き出しの往復: 区切り・括弧・«なし» の入ったアレルギーと印が、割れも消えもしない", () => {
	const tricky = [
		"ナッツ・種実類",
		"法人/VIP",
		"なし",
		"あり",
		"甲殻類アレルギー",
		"a、b",
		"(仮",
		"「特」",
		"=式",
		"はい",
	];
	const { table, map } = open(text(guestSheet([{ ...GUEST, allergies: tricky, tags: tricky }])), "guests");
	const [{ record }] = convertGuests(table, map, { today: "2026-12-24" });
	assert.deepEqual([record?.allergies, record?.tags], [tricky, tricky]);
	for (const allergies of [[], ["なし"], ["有"], ["×"]]) {
		const one = open(text(guestSheet([{ ...GUEST, allergies }])), "guests");
		assert.deepEqual(convertGuests(one.table, one.map, { today: "2026-12-24" })[0].record?.allergies, allergies);
	}
});

test("書き出しの往復: コース・卓の名前に区切りがあっても割れない", () => {
	const names = ["飲み放題（2時間、席のみ）", "A/Bコース", "見本コース×2", "なし", "席のみ", "肉、魚"];
	const tableNames = ["個室 A/B", "1と2", "T1、奥", "窓 と 奥"];
	const row = { ...RESERVATION, courses: names.map((name, i) => ({ name, quantity: i + 1 })), tableNames };
	const { table, map } = open(text(reservationSheet([row], { canReadGuest: true })), "past_reservations");
	const [{ record }] = convertReservations(table, map, {
		kind: "past_reservations",
		nowMs: Date.parse("2027-02-01T00:00:00Z"),
		timeZone: "Asia/Tokyo",
		dayEndHour: 29,
		courses: names.map((name, i) => ({ id: `c${i}`, name })),
		tables: tableNames.map((name, i) => ({ id: `t${i}`, name })),
	});
	assert.deepEqual(
		record?.courses.map(({ courseId, quantity }) => [courseId, quantity]),
		names.map((_, i) => [`c${i}`, i + 1]),
	);
	assert.deepEqual(record?.tableIds, ["t0", "t1", "t2", "t3"]);
});

test("書き出しの往復: 伏せた項目を、客の名前や電話として取り込まない", () => {
	const { table, map } = open(text(reservationSheet([RESERVATION], { canReadGuest: false })), "future_reservations");
	const [{ record }] = convertReservations(table, map, {
		kind: "future_reservations",
		nowMs: Date.parse("2026-12-24T06:00:00Z"),
		timeZone: "Asia/Tokyo",
		dayEndHour: 29,
	});
	assert.deepEqual(
		[record?.guestName, record?.guestNameKana, record?.guestPhoneE164, record?.allergies, record?.guestRequest],
		[null, null, null, [], null],
	);
});
