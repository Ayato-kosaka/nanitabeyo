import assert from "node:assert/strict";
import test from "node:test";
import { guessColumns, toColumnMap } from "../columns";
import { IMPORT_FIELDS, IMPORT_KINDS } from "../fields";
import { convertGuests, type ImportedGuest } from "../guests";
import { convertHours, type ImportedHours } from "../hours";
import type { ExistingGuest } from "../match";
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

		// 控えが消えていても、電話かメールのある人は 2 人にならない
		const lost = planGuestImport({ ...file, existing: after.guests, answerForRest: "separate" });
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
	for (const price of [one.priceAmount, one.takeoutPriceAmount, one.deliveryPriceAmount])
		assert.ok(price === null || price >= 0);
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
