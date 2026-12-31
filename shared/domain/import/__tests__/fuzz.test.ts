import assert from "node:assert/strict";
import test from "node:test";
import { guessColumns, toColumnMap } from "../columns";
import { IMPORT_FIELDS, IMPORT_KINDS } from "../fields";
import { convertGuests, type ImportedGuest } from "../guests";
import { convertHours, type ImportedHours } from "../hours";
import type { ExistingGuest } from "../match";
import {
	guestSheet,
	menuSheet,
	reservationSheet,
	toCsv,
	type CsvSheet,
	type GuestExportRow,
	type MenuExportRow,
	type ReservationExportRow,
} from "../export";
import { convertMenus, type ImportedMenuItem } from "../menus";
import type { ImportRow } from "../notes";
import { planGuestImport, toPreviousRows, type ImportPlan } from "../plan";
import { planHoursImport } from "../planHours";
import { planMenuImport } from "../planMenus";
import { planReservationImport } from "../planReservations";
import { readTable, type ImportTable } from "../read";
import { convertReservations, type ImportedReservation } from "../reservations";
import { planRevert, toAppliedRows } from "../revert";

/** 同じ種なら同じ並び。失敗した回を繰り返せるように、時計や乱数を使わない */
function random(seed: number) {
	let state = seed * 7919 + 1;
	const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
	return { next, pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] };
}

const NAMES = [
	"見本 花子",
	"見本花子",
	"見本",
	"ミホン ハナコ",
	"見本 太郎",
	"鈴木 次郎様",
	"髙橋 三郎",
	"高橋三郎",
	"株式会社見本 山田",
	"",
	"テスト",
	"?橋",
];
const PHONES = [
	"9000000001",
	"090-0000-0001",
	"090-0000-0002",
	"03-0000-0001",
	"0300000001/09000000002",
	"",
	"",
	"なし",
	"090-0000-00",
	"0000-0001",
];
const EMAILS = ["", "", "h@example.com", "H@Example.com", "t@example.com;u@example.com", "壊れた"];
const DATES = ["", "1990/1/1", "平成2年1月1日", "32874", "5/3", "2026/2/30", "R8.4.1", "不明"];
const NOTES = ["", "窓ぎわ", "静かな席", '"', "=1+1", "a\nb", "窓ぎわ\n左きき"];
const GUEST_HEADERS = [
	"顧客番号",
	"氏名",
	"電話番号",
	"メール",
	"生年月日",
	"備考",
	"来店回数",
	"アレルギー",
	"最終来店日",
	"配信停止",
];

function guestCsv(seed: number, rowCount: number): string {
	const { pick } = random(seed);
	const quote = (cell: string) => `"${cell.replace(/"/g, '""')}"`;
	const rows = Array.from({ length: rowCount }, () =>
		[
			pick(["", "", "1001", "1002", "1003"]),
			pick(NAMES),
			pick(PHONES),
			pick(EMAILS),
			pick(DATES),
			pick(NOTES),
			pick(["", "1", "3回", "多数"]),
			pick(["", "えび", "えび、そば", "なし"]),
			pick(DATES),
			pick(["", "", "1"]),
		]
			.map(quote)
			.join(","),
	);
	return [GUEST_HEADERS.join(","), ...rows].join("\n");
}
function readGuests(csv: string) {
	const result = readTable(csv, { kind: "guests", headerRowNo: 1 });
	assert.ok(result.ok);
	const { table } = result;
	const map = toColumnMap(table, "guests", guessColumns(table, "guests"));
	return { counts: table.counts, rows: convertGuests(table, map, { today: "2026-12-24", areaCode: "03" }) };
}
function apply(plan: ImportPlan<ImportedGuest>, before: readonly ExistingGuest[], prefix: string) {
	const store = new Map(before.map((one) => [one.id, one]));
	const ids: Record<number, string> = {};
	for (const action of plan.actions) {
		if (action.type === "create") {
			ids[action.rowNo] = `${prefix}${action.rowNo}`;
			store.set(ids[action.rowNo], { ...action.record, id: ids[action.rowNo] });
		} else if (action.type === "update") {
			const target = store.get(action.targetId);
			assert.ok(target);
			store.set(target.id, { ...target, ...action.patch, id: target.id });
		}
	}
	return {
		guests: [...store.values()],
		previous: toPreviousRows(plan.actions, ids),
		applied: toAppliedRows(plan.actions, ids),
	};
}

test("でたらめな顧客の表でも、数が合い、上げ直しで何も変わらず、取り消すと元へ戻る", () => {
	for (let seed = 1; seed <= 300; seed += 1) {
		const label = `種 ${seed}`;
		const older = readGuests(guestCsv(seed + 5000, 6));
		const before = apply(planGuestImport({ ...older, existing: [], answerForRest: "separate" }), [], "old").guests;

		const file = readGuests(guestCsv(seed, 25));
		const open = planGuestImport({ ...file, existing: before });
		assert.ok(open.summary.isBalanced, label);
		assert.equal(open.actions.length, file.counts.data, label);
		assert.equal(new Set(open.actions.map(({ rowNo }) => rowNo)).size, file.counts.data, label);

		const plan = planGuestImport({ ...file, existing: before, answerForRest: "separate" });
		assert.ok(plan.summary.isReady, label);
		const after = apply(plan, before, "new");

		const again = planGuestImport({
			...file,
			existing: after.guests,
			previous: after.previous,
			answerForRest: "separate",
		});
		assert.equal(
			again.summary.create + again.summary.updated,
			0,
			`${label}: ${JSON.stringify(again.actions.filter(({ type }) => type === "create" || type === "update"))}`,
		);
		assert.deepEqual([again.summary.skip, again.summary.intoRow], [plan.summary.skip, plan.summary.intoRow], label);
		assert.deepEqual(again.missingTargetIds, [], label);

		// 控えが消えていても、電話かメールのある人は、店に聞かずに 2 人にはならない
		const lost = planGuestImport({ ...file, existing: after.guests });
		for (const action of lost.actions)
			if (action.type === "create")
				assert.deepEqual([action.record.phoneE164, action.record.email], [null, null], label);

		const revert = planRevert(
			after.applied,
			after.guests.map((one) => ({ id: one.id, record: one, isInUse: false })),
		);
		assert.deepEqual(revert.keep, [], label);
		const store = new Map(after.guests.map((one) => [one.id, one]));
		for (const { id, patch } of revert.restore) store.set(id, { ...(store.get(id) as ExistingGuest), ...patch, id });
		for (const id of revert.removeIds) store.delete(id);
		assert.deepEqual([...store.values()], before, label);
	}
});

const length = (text: string | null) => [...(text ?? "")].length;
const isDate = (date: string | null) =>
	date === null || (/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)));

/** DB の決まり（booking のスキーマと restaurant_menu_items の CHECK）に反する値を 1 つも作らないこと */
function checkGuest(one: ImportedGuest) {
	assert.ok(length(one.name) >= 1 && length(one.name) <= 100);
	assert.ok(one.phoneE164 === null || /^\+[1-9][0-9]{6,14}$/.test(one.phoneE164), one.phoneE164 ?? "");
	assert.ok(length(one.preferences) <= 1000 && length(one.note) <= 4000);
	assert.ok(isDate(one.birthday) && isDate(one.firstVisitOn) && isDate(one.lastVisitOn));
	assert.ok(one.importedVisitCount >= 0 && !(one.marketingOptIn && one.marketingAgreedOn === null));
}
function checkReservation(one: ImportedReservation) {
	assert.ok(one.externalId !== "" && isDate(one.serviceDate) && Number.isFinite(one.startMs));
	assert.ok(one.partySize >= 1 && one.partySize <= 1000 && one.childCount >= 0 && one.childCount <= one.partySize);
	assert.ok(one.durationMinutes === null || (one.durationMinutes >= 15 && one.durationMinutes <= 720));
	assert.ok(length(one.guestRequest) <= 2000 && length(one.staffNote) <= 2000 && length(one.occasion) <= 100);
	assert.ok(one.billAmount === null || one.billAmount >= 0);
	assert.ok(one.courses.every(({ name, quantity }) => name !== "" && length(name) <= 100 && quantity >= 1));
}
function checkMenu(one: ImportedMenuItem) {
	assert.ok(
		length(one.name) >= 1 && length(one.name) <= 100 && length(one.description) <= 1000 && length(one.priceNote) <= 50,
	);
	for (const price of [one.priceAmount, one.lunchPriceAmount, one.takeoutPriceAmount, one.deliveryPriceAmount])
		assert.ok(price === null || price >= 0);
	assert.ok(one.lunchPriceAmount === null || one.priceAmount !== null);
	assert.equal(one.allergenStatus === "listed", one.allergens.length + one.mayContain.length > 0);
	assert.ok(one.sizes.every(({ name }) => name !== "" && length(name) <= 50));
}
function checkHours(one: ImportedHours) {
	const all = [...one.days, ...(one.exception ? [one.exception] : [])];
	assert.ok(all.every(({ isClosed, slots }) => isClosed === (slots.length === 0)));
	assert.ok(
		all.every(({ slots }) => slots.every(({ startMinute, endMinute }) => startMinute < endMinute && endMinute <= 2880)),
	);
}
const checkAll = <R>(rows: readonly ImportRow<R>[], check: (record: R) => void) => {
	for (const { record } of rows) if (record) check(record);
	return rows;
};

const CELLS = [
	"",
	" ",
	"見本 花子",
	"090-0000-0001",
	"2026/12/31",
	"18:00",
	"25:99",
	"4名",
	"-1",
	"1e9",
	"○",
	"=1+1",
	"火",
	"月〜金",
	"11:00-14:00",
	"休",
	"時価",
	"1,000円〜",
	"NaN",
	"\ufffd",
	"😀",
	"𠮷野",
	"あ".repeat(5000),
	"0",
	"null",
	"((((",
	"][",
	"\\",
	"%",
	"２０２６年",
	"令和元年",
	"1/1/1",
	"大人",
	"×3",
	"+",
	"'",
];

test("どの種類も、でたらめな欄で落ちず、DB の決まりに反する値を作らず、行の数が合う", () => {
	const nowMs = Date.parse("2026-12-24T06:00:00Z");
	for (let seed = 1; seed <= 400; seed += 1) {
		const { next, pick } = random(seed);
		for (const kind of IMPORT_KINDS) {
			const width = 3 + Math.floor(next() * 12);
			const fields = Array.from({ length: width }, () => pick(IMPORT_FIELDS[kind]).id);
			const cells = Array.from({ length: 12 }, () => Array.from({ length: width }, () => pick(CELLS)));
			const table: ImportTable = {
				encoding: null,
				delimiter: ",",
				headers: fields.map((_, i) => `列${i}`),
				headerRowNo: 1,
				rows: cells.map((row, i) => ({ rowNo: i + 2, cells: row })),
				counts: { total: 13, data: 12, header: 1, before: 0, blank: 0, footer: 0, repeatedHeader: 0 },
				unclosedQuoteRowNos: [],
				brokenChars: 0,
			};
			const map = toColumnMap(
				table,
				kind,
				fields.map((field, index) => ({ index, field })),
			);
			const { counts } = table;
			const summary =
				kind === "guests"
					? planGuestImport({
							counts,
							rows: checkAll(convertGuests(table, map, { today: "2026-12-24" }), checkGuest),
							existing: [],
						}).summary
					: kind === "menus"
						? planMenuImport({ counts, map, rows: checkAll(convertMenus(table, map), checkMenu), existing: [] }).summary
						: kind === "hours"
							? planHoursImport({
									counts,
									rows: checkAll(
										convertHours(table, map, { today: "2026-12-24", stores: [], defaultStoreId: "s1" }),
										checkHours,
									),
								}).summary
							: planReservationImport({
									kind,
									nowMs,
									counts,
									rows: checkAll(
										convertReservations(table, map, { kind, nowMs, timeZone: "Asia/Tokyo", dayEndHour: 29 }),
										checkReservation,
									),
									existing: [],
									guests: [],
								}).summary;
			assert.ok(summary.isBalanced, `種 ${seed} ${kind}: ${JSON.stringify(summary)}`);
		}
	}
});

/** 店が画面で本当に入れそうな、区切り・記号・打ち消しの入った言葉 */
const WORDS = [
	"見本",
	"法人/VIP",
	"ナッツ・種実類",
	"a、b",
	"なし",
	"あり",
	"×",
	"○",
	"「特」",
	"（仮）",
	"(閉じない",
	"=1+1",
	"-",
	"'引用",
	"NULL",
	"#N/A",
	"2名",
	"見本×2",
	"1,000円",
	'"',
	"前 後",
	"えびアレルギー",
	"未定",
	"席のみ",
	"改行\nあり",
];

test("でたらめな顧客・予約・メニューを書き出して読むと、並びの値も文も元のまま戻る", () => {
	const openSheet = ({ headers, rows }: CsvSheet, kind: "guests" | "menus" | "past_reservations") => {
		const result = readTable(toCsv(headers, rows), { kind });
		assert.ok(result.ok);
		return { table: result.table, map: toColumnMap(result.table, kind, guessColumns(result.table, kind)) };
	};
	for (let seed = 1; seed <= 300; seed += 1) {
		const { next, pick } = random(seed);
		const label = `種 ${seed}`;
		const some = () => [...new Set(Array.from({ length: Math.floor(next() * 4) }, () => pick(WORDS)))];
		const oneLine = () => some().map((word) => word.replace(/\n/g, " "));
		const maybe = () => (next() < 0.5 ? null : `見本の文 ${pick(WORDS)}`);

		const guest: GuestExportRow = {
			id: `g${seed}`,
			name: "見本 花子",
			nameKana: null,
			company: null,
			phoneE164: "+819000000001",
			email: null,
			birthday: null,
			allergies: some(),
			preferences: maybe(),
			note: maybe(),
			tags: some(),
			isVip: next() < 0.5,
			isBlocked: next() < 0.5,
			marketingOptIn: false,
			marketingAgreedOn: null,
			visitCount: 0,
			noShowCount: 0,
			cancelCount: 0,
			firstVisitOn: null,
			lastVisitOn: null,
		};
		const guests = openSheet(guestSheet([guest]), "guests");
		const [{ record: guestBack }] = convertGuests(guests.table, guests.map, { today: "2026-12-24" });
		assert.deepEqual(
			[
				guestBack?.allergies,
				guestBack?.tags,
				guestBack?.note,
				guestBack?.preferences,
				guestBack?.isVip,
				guestBack?.isBlocked,
			],
			[guest.allergies, guest.tags, guest.note, guest.preferences, guest.isVip, guest.isBlocked],
			label,
		);

		const names = [...new Set(["見本コース", ...oneLine()])];
		const tables = oneLine();
		const reservation: ReservationExportRow = {
			code: "K7Q2",
			receivedAt: null,
			serviceDate: "2026-11-03",
			startMinute: 1080,
			endMinute: null,
			partySize: 2,
			childCount: 0,
			status: "left",
			sourceLabel: null,
			courses: names.map((name) => ({ name, quantity: 1 + Math.floor(next() * 9) })),
			tableNames: tables,
			billAmount: null,
			staffName: null,
			occasion: null,
			guestName: "見本 花子",
			guestNameKana: null,
			guestPhoneE164: null,
			guestEmail: null,
			guestCompany: null,
			allergies: some(),
			guestRequest: maybe(),
			staffNote: maybe(),
		};
		const past = openSheet(reservationSheet([reservation], { canReadGuest: true }), "past_reservations");
		const [{ record: back }] = convertReservations(past.table, past.map, {
			kind: "past_reservations",
			nowMs: Date.parse("2026-12-24T06:00:00Z"),
			timeZone: "Asia/Tokyo",
			dayEndHour: 29,
			tables: tables.map((name, index) => ({ id: String(index), name })),
		});
		assert.deepEqual(
			[
				back?.courses.map(({ name, quantity }) => ({ name, quantity })),
				back?.tableIds,
				back?.allergies,
				back?.guestRequest,
				back?.staffNote,
			],
			[
				reservation.courses,
				tables.map((_, index) => String(index)),
				reservation.allergies,
				reservation.guestRequest,
				reservation.staffNote,
			],
			label,
		);

		const base = Math.floor(next() * 3000);
		const item: MenuExportRow = {
			id: `m${seed}`,
			sectionName: next() < 0.5 ? null : "ドリンク",
			name: pick(["見本ハイ", "見本の酒", "お茶", "カシスオレンジ"]),
			nameEn: null,
			description: maybe(),
			descriptionEn: null,
			priceAmount: base,
			lunchPriceAmount: next() < 0.5 ? null : base + 20,
			takeoutPriceAmount: next() < 0.5 ? null : base + 10,
			deliveryPriceAmount: null,
			priceIncludesTax: next() < 0.5,
			priceNote: null,
			isAlcohol: next() < 0.5,
			allergenStatus: "unchecked",
			allergens: [],
			mayContain: [],
			labels: some(),
			isSignature: next() < 0.5,
			servingSlots: pick([[], ["lunch"], ["dinner"], ["lunch", "dinner"]]),
			isPublished: next() < 0.5,
			sizes: oneLine().map((name, index) => ({ name, priceDelta: index * 100 })),
		};
		// 直前の料理の見出し・提供の時間帯が引き継がれないことも確かめる
		const before = { ...item, id: "before", servingSlots: ["dinner" as const], sectionName: "前菜", sizes: [] };
		const menu = openSheet(menuSheet([before, item]), "menus");
		const [, { record: itemBack }] = convertMenus(menu.table, menu.map);
		assert.ok(itemBack);
		const { itemId, sortOrder: _order, allergenCandidates: _candidates, ...rest } = itemBack;
		assert.deepEqual({ id: itemId, ...rest }, item, label);
	}
});

test("でたらめな予約の表でも、上げ直しで何も変わらず、どの欄を直しても予約が増えない", () => {
	const HEADERS = ["予約番号", "日付", "時刻", "人数", "名前", "電話", "コース", "店舗メモ"];
	const nowMs = Date.parse("2026-12-24T06:00:00Z");
	const plan = (
		rows: readonly (readonly string[])[],
		more: Partial<Parameters<typeof planReservationImport>[0]> = {},
	) => {
		const result = readTable([HEADERS, ...rows].map((row) => row.join(",")).join("\n"), {
			kind: "future_reservations",
			headerRowNo: 1,
		});
		assert.ok(result.ok);
		const { table } = result;
		const map = toColumnMap(table, "future_reservations", guessColumns(table, "future_reservations"));
		const kind = "future_reservations" as const;
		const converted = convertReservations(table, map, { kind, nowMs, timeZone: "Asia/Tokyo", dayEndHour: 29 });
		return planReservationImport({
			kind,
			nowMs,
			counts: table.counts,
			rows: converted,
			existing: [],
			guests: [],
			...more,
		});
	};
	for (let seed = 1; seed <= 300; seed += 1) {
		const { next, pick } = random(seed);
		const label = `種 ${seed}`;
		const hasNumber = seed % 3 === 0;
		// 客は 1 件ずつ違う人にする（同じ客の別の予約は «直した» と見分けられないので、別の検査で見る）
		const rows = Array.from({ length: 12 }, (_, index) => [
			hasNumber ? `R-${index}` : "",
			pick(["2026/12/30", "2026/12/31", "2027/1/2"]),
			pick(["18:00", "18:30", "19:00"]),
			pick(["2", "4名", "大人2 子供1"]),
			`客${"花太次三四五六七八九十百"[index]} 見本`,
			pick(["", `090-0000-${String(index).padStart(4, "0")}`]),
			pick(["", "見本コース"]),
			"",
		]);
		const first = plan(rows);
		assert.equal(first.summary.create, 12, label);
		const ids = Object.fromEntries(first.actions.map(({ rowNo }) => [rowNo, `r${rowNo}`]));
		const previous = toPreviousRows(first.actions, ids);
		const existing = previous.map(({ targetId, record }) => ({ ...record, id: targetId, source: "import" }));
		const again = plan(rows, { previous, existing });
		assert.deepEqual([again.summary.unchanged, again.missingTargetIds], [12, []], label);
		const lost = plan(rows, { existing });
		assert.deepEqual([lost.summary.create, lost.summary.updated], [0, 0], label);

		const at = Math.floor(next() * 12);
		const [column, value] = pick([
			[1, "2026/12/29"],
			[2, "20:15"],
			[3, "7"],
			[5, "090-0000-9999"],
			[6, "別のコース"],
			[7, "窓ぎわ"],
		] as const);
		const edited = rows.map((row, index) => (index === at ? row.map((cell, i) => (i === column ? value : cell)) : row));
		const fixed = plan(edited, { previous, existing });
		assert.deepEqual(
			[fixed.summary.create, fixed.summary.updated, fixed.summary.unchanged, fixed.missingTargetIds],
			[0, 1, 11, []],
			`${label} ${HEADERS[column]}`,
		);
		const target = fixed.actions.find(({ type }) => type === "update");
		assert.ok(target?.type === "update" && target.targetId === `r${at + 2}`, label);
	}
});
