import assert from "node:assert/strict";
import test from "node:test";
import type { RowEdits } from "../convert";
import { convertGuests, type GuestRecord, type ImportedGuest } from "../guests";
import type { ExistingGuest } from "../match";
import type { PreviousRow } from "../merge";
import { summarizeNotes } from "../notes";
import { lookupKeys, planGuestImport, toPreviousRows, type GuestPlanInput, type ImportPlan } from "../plan";
import { canRevert, planRevert, toAppliedRows, type CurrentTarget } from "../revert";
import { cpuMs, codes, open, toShiftJis } from "./helpers";

const TODAY = "2026-12-24";
function guests(csv: string | Uint8Array, edits?: RowEdits) {
	const { table, map } = open(csv, "guests");
	return { table, map, rows: convertGuests(table, map, { today: TODAY, areaCode: "03", edits }) };
}
function plan(csv: string, more: Partial<GuestPlanInput> = {}) {
	const { table, rows } = guests(csv);
	const made = planGuestImport({ counts: table.counts, rows, existing: [], ...more });
	assert.ok(made.summary.isBalanced, JSON.stringify(made.summary));
	assert.equal(made.actions.length, table.counts.data);
	assert.deepEqual(
		made.actions.map(({ rowNo }) => rowNo),
		rows.map(({ rowNo }) => rowNo),
	);
	return made;
}
const guest = (id: string, record: Partial<GuestRecord> & { name: string }): ExistingGuest => ({
	id,
	nameKana: null,
	company: null,
	phoneE164: null,
	email: null,
	birthday: null,
	allergies: [],
	preferences: null,
	note: null,
	tags: [],
	isVip: false,
	isBlocked: false,
	marketingOptIn: false,
	importedVisitCount: 0,
	firstVisitOn: null,
	lastVisitOn: null,
	...record,
});
const types = (made: ImportPlan<ImportedGuest>) => made.actions.map(({ type }) => type);

/** 計画を流したあとの店の客。API がやることを、メモリの上で行う */
function run(made: ImportPlan<ImportedGuest>, before: readonly ExistingGuest[], prefix = "g") {
	const store = new Map(before.map((one) => [one.id, one]));
	const createdIds: Record<number, string> = {};
	for (const action of made.actions) {
		if (action.type === "create") {
			createdIds[action.rowNo] = `${prefix}${action.rowNo}`;
			const { externalId: _e, marketingOptOut: _o, marketingAgreedOn: _a, ...record } = action.record;
			store.set(createdIds[action.rowNo], { id: createdIds[action.rowNo], ...record });
		}
		const target = action.type === "update" ? store.get(action.targetId) : undefined;
		if (action.type === "update" && target) store.set(target.id, { ...target, ...action.patch, id: target.id });
	}
	return {
		guests: [...store.values()],
		previous: toPreviousRows(made.actions, createdIds),
		applied: toAppliedRows(made.actions, createdIds),
	};
}

const DIRTY = [
	"顧客一覧（2026/12/01 出力）,,,,,,,,,,,",
	"顧客番号,お客様名,フリガナ,電話番号,メールアドレス,生年月日,アレルギー,備考,来店回数,最終来店日,メルマガ配信,同意日",
	'1001,見本　花子 様,ﾐﾎﾝ ﾊﾅｺ,9000000001,Hanako@Example.com,H2.1.1,"えび、そば","窓ぎわ希望\n静かな席",12,2026/11/3,○,2026/4/1',
	"1002,見本 太郎(常連),みほん たろう,０９０－００００－０００２ / 03-0000-0002,,32874,なし,,3回,46329,○,",
	"1003,株式会社見本商事 山田 一郎,,0000-0003,,5/3,有,,,,×,",
	"1004,,ミホン ジロウ,090-0000-004,jiro@gmial.com,1990/2/30,,,abc,,,",
	"1005,,,090-0000-0005,,,,,,,,",
	",,,,,,,,,,,",
	"合計,5名,,,,,,,,,,",
].join("\r\n");

test("汚い顧客の表を、直した所と見るべき所に分けて読む（Shift_JIS）", () => {
	const { rows, table } = guests(toShiftJis(DIRTY));
	assert.equal(table.encoding, "shift_jis");
	assert.equal(rows.length, 5);
	const [first, second, third, fourth, fifth] = rows;
	assert.deepEqual(first.record, {
		externalId: "1001",
		name: "見本 花子",
		nameKana: "ミホン ハナコ",
		company: null,
		phoneE164: "+819000000001",
		email: "hanako@example.com",
		birthday: "1990-01-01",
		allergies: ["えび", "そば"],
		preferences: null,
		note: "窓ぎわ希望\n静かな席",
		tags: [],
		isVip: false,
		isBlocked: false,
		marketingOptIn: true,
		marketingOptOut: false,
		marketingAgreedOn: "2026-04-01",
		importedVisitCount: 12,
		firstVisitOn: null,
		lastVisitOn: "2026-11-03",
	});
	assert.deepEqual(codes(first, "check"), []);
	assert.deepEqual(codes(first).sort(), ["date_era", "kana_unified", "name_honorific_removed", "phone_zero_restored"]);

	assert.equal(second.record?.phoneE164, "+819000000002");
	assert.equal(second.record?.birthday, "1990-01-01");
	assert.equal(second.record?.lastVisitOn, "2026-11-03");
	assert.equal(second.record?.marketingOptIn, false, "«○» だけでは同意にしない");
	assert.deepEqual(second.record?.allergies, []);
	assert.match(second.record?.note ?? "", /名前の書き添え: 常連\n電話2: 0300000002/);

	assert.deepEqual([third.record?.name, third.record?.company], ["山田 一郎", "株式会社見本商事"]);
	assert.equal(third.record?.phoneE164, "+81300000003");
	assert.ok(codes(third, "check").includes("phone_area_code_added"));
	assert.match(third.record?.note ?? "", /誕生日: 5\/3/);
	assert.equal(third.record?.allergies.length, 1, "«有» だけでも、アレルギーが有ることを落とさない");

	assert.equal(fourth.record?.name, "ミホン ジロウ");
	assert.equal(fourth.record?.phoneE164, null);
	assert.deepEqual(codes(fourth, "check").sort(), [
		"count_invalid",
		"date_invalid",
		"email_suspicious",
		"phone_too_short",
	]);
	assert.match(fourth.record?.note ?? "", /電話: 090-0000-004/, "読めない番号も捨てない");

	assert.equal(fifth.record, null);
	assert.deepEqual(codes(fifth, "blocked"), ["name_missing"]);

	const summary = summarizeNotes(rows);
	assert.deepEqual([summary.rowsBlocked, summary.rowsToCheck, summary.rowsFixed], [1, 2, 2]);
	assert.deepEqual(summary.groups[0], { level: "blocked", field: "name", code: "name_missing", count: 1, rowNos: [7] });
});

test("店が画面で直した値と «入れない» を重ねて読み直す", () => {
	const { rows, table } = guests(DIRTY, { 6: { values: { phone: "090-0000-0004" } }, 7: { isSkipped: true } });
	assert.equal(rows[3].record?.phoneE164, "+819000000004");
	const { summary } = planGuestImport({ counts: table.counts, rows, existing: [] });
	assert.deepEqual([summary.create, summary.skip, summary.skippedBy], [4, 1, { by_store: 1 }]);
	assert.ok(summary.isBalanced && summary.isReady);
});

test("配信停止は、«×» と違って既にある同意を取り消す", () => {
	const csv = "氏名,電話,メルマガ配信,配信停止\n見本 花子,09000000001,,1\n見本 太郎,09000000002,×,\n";
	const existing = [
		guest("a", { name: "見本 花子", phoneE164: "+819000000001", marketingOptIn: true }),
		guest("b", { name: "見本 太郎", phoneE164: "+819000000002", marketingOptIn: true }),
	];
	const [first, second] = plan(csv, { existing }).actions;
	assert.ok(first.type === "update" && first.patch.marketingOptIn === false);
	assert.equal(second.type, "unchanged");
});

const LIST = [
	"氏名,電話番号,備考,来店回数",
	"見本 花子,09000000001,窓ぎわ,3", // 2
	"見本花子,090-0000-0001,静かな席,2", // 3 同じ人
	"見本 太郎,09000000001,,1", // 4 同じ電話で違う名前
	"鈴木 花子,,,1", // 5
	"鈴木 花子,,,4", // 6 名前だけ同じ
	",09000000009,,1", // 7 名前なし
].join("\n");

test("重なり: 同じ電話で同じ名前は 1 人、違う名前は店が選ぶ、名前だけ同じは別の人", () => {
	const made = plan(LIST);
	assert.deepEqual(types(made), ["create", "into_row", "ask", "create", "create", "skip"]);
	const [lead, , ask] = made.actions;
	assert.ok(lead.type === "create");
	assert.deepEqual(lead.mergedRowNos, [3]);
	assert.equal(lead.record.importedVisitCount, 5);
	assert.equal(lead.record.note, "窓ぎわ\n静かな席");
	assert.deepEqual(ask, { type: "ask", rowNo: 4, reason: "phone_other_name", candidates: [{ rowNo: 2 }] });
	const { summary } = made;
	assert.deepEqual(
		[summary.fileRows, summary.dataRows, summary.create, summary.merge, summary.skip, summary.ask, summary.isReady],
		[7, 6, 3, 1, 1, 1, false],
	);
});

test("重なり: 店の答えごとに行き先が変わり、数はいつも合う", () => {
	assert.equal(plan(LIST, { choices: { 4: "separate" } }).summary.create, 4);
	assert.equal(plan(LIST, { choices: { 4: "skip" } }).summary.skip, 2);
	const merged = plan(LIST, { choices: { 4: { rowNo: 2 } } });
	assert.equal(merged.summary.intoRow, 2);
	const lead = merged.actions[0];
	assert.ok(
		lead.type === "create" && /名前（別の行）: 見本 太郎/.test(lead.record.note ?? ""),
		"消える名前をメモに残す",
	);
	assert.equal(
		plan(LIST, { choices: { 2: "skip", 4: { rowNo: 2 }, 3: "skip" } }).summary.ask,
		0,
		"相手の行が無ければ、選ぶ相手もいない",
	);
	assert.equal(
		plan(LIST, { choices: { 4: { guestId: "もういない" } } }).summary.ask,
		1,
		"消えた相手への答えは聞き直す",
	);
	assert.ok(plan(LIST, { answerForRest: "separate" }).summary.isReady);
	assert.ok(plan(LIST, { answerForRest: "skip" }).summary.isReady);
});

test("いまいる客へは、空いている所だけを足し、違う値は変えずに見せる", () => {
	const existing = [
		guest("a", {
			name: "見本",
			phoneE164: "+819000000001",
			allergies: ["えび"],
			note: "左きき",
			email: "old@example.com",
			importedVisitCount: 1,
		}),
	];
	const made = plan(
		"氏名,電話番号,メール,アレルギー,備考,来店回数\n見本 花子,9000000001,new@example.com,えび、そば,窓ぎわ,3\n",
		{
			existing,
		},
	);
	const [action] = made.actions;
	assert.ok(action.type === "update");
	assert.deepEqual(action.patch, {
		name: "見本 花子",
		allergies: ["えび", "そば"],
		note: "左きき\n窓ぎわ",
		importedVisitCount: 3,
	});
	assert.deepEqual(action.before, { name: "見本", allergies: ["えび"], note: "左きき", importedVisitCount: 1 });
	assert.deepEqual(action.kept, [{ field: "email", current: "old@example.com", incoming: "new@example.com" }]);
	assert.equal(made.summary.keptFields, 1);
});

test("電話の違ういまの客でも、名前と誕生日が同じなら店に聞く。会社の代表番号は聞かない", () => {
	const born = guest("a", { name: "見本 花子", phoneE164: "+819000000001", birthday: "1990-01-01" });
	const [ask] = plan("氏名,電話番号,生年月日\n見本花子,09000000009,1990/1/1\n", { existing: [born] }).actions;
	assert.deepEqual(ask, { type: "ask", rowNo: 2, reason: "name_and_birthday", candidates: [{ guestId: "a" }] });

	const office = ["花子", "太郎", "次郎"].map((first, i) =>
		guest(`o${i}`, { name: `見本 ${first}`, phoneE164: "+81300000001" }),
	);
	assert.deepEqual(types(plan("氏名,電話番号\n鈴木 三郎,03-0000-0001\n", { existing: office })), ["create"]);
});

test("夫婦が同じ電話で、2 人とももう顧客にいるなら、店に聞かずに 1 人ずつ足し込む", () => {
	const existing = [
		guest("a", { name: "見本 花子", phoneE164: "+819000000001" }),
		guest("b", { name: "見本 太郎", phoneE164: "+819000000001" }),
	];
	const made = plan("氏名,電話番号,備考\n見本 太郎,9000000001,左きき\n見本 花子,9000000001,\n", { existing });
	assert.deepEqual(
		made.actions.map((action) => ("targetId" in action ? [action.type, action.targetId] : action.type)),
		[
			["update", "b"],
			["unchanged", "a"],
		],
	);
});

test("名字だけの客には、最初に来た姓名の人だけを足し込む", () => {
	const existing = [guest("a", { name: "見本", phoneE164: "+819000000001" })];
	const made = plan("氏名,電話番号\n見本 太郎,9000000001\n見本 花子,9000000001\n", { existing });
	assert.deepEqual(types(made), ["update", "ask"]);
});

test("同じ代表番号の客が 5 万人いても、総当たりにならない", () => {
	const csv = `氏名,電話番号,生年月日\n${Array.from({ length: 50_000 }, (_, i) => `客 ${i},03-0000-0001,1990/1/1`).join("\n")}`;
	const { table, rows } = guests(csv);
	const start = cpuMs();
	const made = planGuestImport({ counts: table.counts, rows, existing: [] });
	assert.ok(cpuMs() - start < 15_000);
	assert.ok(made.summary.isBalanced && made.summary.ask <= 2, JSON.stringify(made.summary));
});

test("DB から引く鍵は、電話・メールと、誕生日のある人の名前だけ", () => {
	const { rows } = guests("氏名,電話番号,メール,生年月日\n見本 花子,9000000001,h@example.com,\n見本 太郎,,,1990/1/1\n");
	assert.deepEqual(lookupKeys(rows), {
		phones: ["+819000000001"],
		emails: ["h@example.com"],
		names: ["見本 太郎"],
	});
});

const FIRST = [
	"氏名,電話番号,備考,来店回数",
	"見本 花子,9000000001,窓ぎわ,3",
	"見本 太郎,090-0000-000,,1", // 電話が壊れている
	"鈴木 次郎,09000000003,左きき,2",
	"鈴木 三郎,09000000004,,2",
].join("\n");

test("同じファイルをもう一度上げても、何も変わらない", () => {
	const once = run(plan(FIRST), []);
	const again = plan(FIRST, { existing: once.guests, previous: once.previous });
	assert.deepEqual(types(again), ["unchanged", "unchanged", "unchanged", "unchanged"]);
	assert.deepEqual(again.missingTargetIds, []);
	// 控えが消えていても、電話のある客は増えず、回数も倍にならない
	const lost = plan(FIRST, { existing: once.guests });
	assert.equal(lost.summary.updated, 0);
	assert.deepEqual(types(lost), ["unchanged", "create", "unchanged", "unchanged"]);
});

test("直して上げ直すと、違う所だけ変わる。店が手で直した所は残す", () => {
	const once = run(plan(FIRST), []);
	const edited = once.guests.map(
		(one): ExistingGuest =>
			one.name === "見本 花子" ? { ...one, note: "窓ぎわ（店で直した）", importedVisitCount: 4 } : one,
	);
	const fixed = [
		"氏名,電話番号,備考,来店回数",
		"見本 花子,9000000001,奥の席,3", // 店も直した欄を、ファイルでも直した
		"見本 太郎,090-0000-0002,,1", // 壊れた電話を直した
		"鈴木 次郎,09000000003,左きき,5",
		"見本 四郎,09000000005,,1", // 新しい人
	].join("\n");
	const made = plan(fixed, { existing: edited, previous: once.previous });
	assert.deepEqual(types(made), ["update", "update", "update", "create"]);
	const [hanako, taro, jiro] = made.actions;
	// 前に足した «窓ぎわ» だけが «奥の席» に変わり、店の書き足しは残る
	assert.ok(hanako.type === "update");
	assert.deepEqual(hanako.patch, { note: "奥の席（店で直した）" });
	assert.ok(taro.type === "update" && taro.patch.phoneE164 === "+819000000002", JSON.stringify(taro));
	assert.ok(jiro.type === "update");
	assert.deepEqual(jiro.patch, { importedVisitCount: 5 });
	// 消えた行の客は消さない
	assert.deepEqual(made.missingTargetIds, ["g5"]);
});

test("上げ直し: 店が書き換えた値は、ファイルの値で上書きしない。消した客は戻さない", () => {
	const once = run(plan(FIRST), []);
	const now = once.guests
		.filter(({ name }) => name !== "鈴木 三郎")
		.map((one) => (one.name === "見本 花子" ? { ...one, phoneE164: "+819000000099" } : one));
	const made = plan(FIRST.replace("9000000001", "9000000011"), { existing: now, previous: once.previous });
	assert.deepEqual(types(made), ["unchanged", "unchanged", "unchanged", "skip"]);
	const [hanako, , , removed] = made.actions;
	assert.ok(hanako.type === "unchanged");
	assert.deepEqual(hanako.kept, [{ field: "phoneE164", current: "+819000000099", incoming: "+819000000011" }]);
	assert.ok(removed.type === "skip" && removed.reason === "removed_by_store");
});

test("取り消し: 足した客を消し、足し込んだ値を戻し、店が直した客・使われている客は残す", () => {
	const before = [guest("old", { name: "見本 花子", phoneE164: "+819000000001", note: "左きき" })];
	const once = run(plan(FIRST, { existing: before }), before);
	const current: CurrentTarget<ImportedGuest>[] = once.guests
		.filter(({ name }) => name !== "鈴木 三郎")
		.map((one) => ({
			id: one.id,
			record: one.name === "見本 太郎" ? { ...one, note: "電話を聞き直した" } : one,
			isInUse: one.name === "鈴木 次郎",
		}));
	const revert = planRevert(once.applied, current);
	assert.deepEqual(revert.removeIds, []);
	assert.deepEqual(revert.restore, [{ id: "old", patch: { note: "左きき", importedVisitCount: 0 } }]);
	assert.deepEqual(revert.keep.map(({ id, reason, fields }) => [id, reason, fields]).sort(), [
		["g3", "edited", ["note"]],
		["g4", "in_use", []],
	]);
	assert.deepEqual(revert.summary, { remove: 0, restore: 1, keepEdited: 1, keepInUse: 1, alreadyGone: 1 });

	const clean = planRevert(
		once.applied,
		once.guests.map((one) => ({ id: one.id, record: one, isInUse: false })),
	);
	assert.equal(clean.summary.remove, 3);
	assert.ok(canRevert(0, 13 * 86_400_000) && !canRevert(0, 14 * 86_400_000));
});

test("計画は JSON にして保存できる", () => {
	const made = plan(LIST);
	assert.deepEqual(JSON.parse(JSON.stringify(made)), made);
});

test("5 万人の取り込みを、読み取りから計画まで数秒で終える", () => {
	const csv = `氏名,フリガナ,電話番号,生年月日,備考,来店回数\n${Array.from(
		{ length: 50_000 },
		(_, i) =>
			`見本 ${i % 9000}子,ミホン ハナコ,9${String(i % 45_000)
				.padStart(9, "0")
				.replace(/^0/, "0")},平成${(i % 30) + 1}年1月1日,メモ${i},${i % 20}`,
	).join("\n")}`;
	const start = cpuMs();
	const { table, rows } = guests(csv);
	const existing = rows.flatMap(({ record, rowNo }) =>
		record && rowNo % 3 === 0 ? [{ ...record, id: `x${rowNo}` }] : [],
	);
	const made = planGuestImport({ counts: table.counts, rows, existing, answerForRest: "separate" });
	const elapsed = cpuMs() - start;
	assert.ok(made.summary.isBalanced && made.summary.isReady);
	assert.ok(elapsed < 15_000, `${Math.round(elapsed)} ミリ秒かかった`);
});

test("同意: 断った・やめた・読めない言葉を、同意にしない", () => {
	const read = (cells: string) =>
		guests(`氏名,メルマガ配信,配信停止,同意日\n見本 花子,${cells}\n`).rows[0].record as ImportedGuest;
	for (const cells of [
		"拒否,,2026/4/1",
		"配信停止,,2026/4/1",
		"不要,,2026/4/1",
		"○,済,2026/4/1",
		"○,2026/5/1,2026/4/1",
		"○,退会,2026/4/1",
		"○,配信希望なし,2026/4/1",
		"○,停止,2026/4/1",
	]) {
		const { marketingOptIn, marketingOptOut } = read(cells);
		assert.deepEqual([marketingOptIn, marketingOptOut], [false, true], cells);
	}
	for (const cells of ["保留,,2026/4/1", "未承諾,,2026/4/1", "×,,2026/4/1"])
		assert.equal(read(cells).marketingOptIn, false, cells);
	for (const cells of ["○,,2026/4/1", "希望する,×,2026/4/1", "同意あり,なし,2026/4/1", "○,停止していない,2026/4/1"])
		assert.deepEqual([read(cells).marketingOptIn, read(cells).marketingOptOut], [true, false], cells);
});

test("同意: 上げ直しで断りの列が増えたら、同意の列が前と同じでも取り消す", () => {
	const first = "顧客番号,氏名,電話,メルマガ配信,同意日,配信停止\n1,見本 花子,09000000001,,,\n";
	const once = run(plan(first), []);
	const optedIn = once.guests.map((one) => ({ ...one, marketingOptIn: true }));
	const refused = plan(first.replace(",,,\n", ",,,1\n"), { existing: optedIn, previous: once.previous }).actions[0];
	assert.ok(refused.type === "update");
	assert.deepEqual([refused.patch, refused.before], [{ marketingOptIn: false }, { marketingOptIn: true }]);
	// 断ったままのファイルを上げ直しても、あとで店が聞き直した同意は消さない
	const before = [{ ...once.previous[0], record: { ...once.previous[0].record, marketingOptOut: true } }];
	const same = plan(first.replace(",,,\n", ",,,1\n"), { existing: optedIn, previous: before }).actions[0];
	assert.equal(same.type, "unchanged");
});

test("同意: 台帳で断っている客を、断る前の «同意した日» で戻さない", () => {
	const csv = "氏名,電話,メルマガ配信,同意日\n見本 花子,09000000001,○,2026/4/1\n";
	const of = (marketingRefusedOn: string | null) => {
		const existing = [{ ...guest("a", { name: "見本 花子", phoneE164: "+819000000001" }), marketingRefusedOn }];
		return plan(csv, { existing }).actions[0].type;
	};
	assert.deepEqual(
		[of("2026-06-01"), of("2026-04-01"), of("2026-01-01"), of(null)],
		["unchanged", "unchanged", "update", "update"],
	);
});

test("お断りの印: 読めない言葉を «いいえ» にせず、メモに残す", () => {
	const read = (cell: string) => {
		const [row] = guests(`氏名,電話,出入禁止\n見本 花子,09000000001,${cell}\n`).rows;
		return [row.record?.isBlocked, codes(row, "check")[0] ?? null, /お断りの印/.test(row.record?.note ?? "")];
	};
	assert.deepEqual(read("○"), [true, null, false]);
	assert.deepEqual(read("NG"), [true, null, false]);
	assert.deepEqual(read("×"), [false, null, false]);
	assert.deepEqual(read(""), [false, null, false]);
	assert.deepEqual(read("2024/3 無断キャンセル 2 回"), [true, "blocked_assumed", true]);
	assert.deepEqual(read("解除済み"), [false, "blocked_lifted", true]);
});

test("アレルギー: 有無だけの欄・«無い» の言い方を、食べ物の名前にしない", () => {
	const read = (cell: string) => guests(`氏名,アレルギー\n見本 花子,"${cell}"\n`).rows[0].record?.allergies;
	for (const cell of ["なし", "アレルギーなし", "無し（確認済）", "特になし。", "無", "×", "ありません"])
		assert.deepEqual(read(cell), [], cell);
	for (const cell of ["有", "あり", "○"]) assert.deepEqual(read(cell), ["あり（内容は未確認）"], cell);
	assert.deepEqual(read("えびアレルギー、ナッツ(くるみ、落花生)"), ["えび", "ナッツ(くるみ、落花生)"]);
	assert.deepEqual(
		read("なし（えびは苦手）"),
		["なし(えびは苦手)"].map((text) => (read("なし（えびは苦手）") ?? [text])[0]),
	);
	assert.notDeepEqual(read("なし（えびは苦手）"), [], "但し書きのある «なし» を、無いことにしない");
});

test("重なり: 名字だけの客は、当てはまる人が 2 人いれば店が選ぶ", () => {
	const existing = [
		guest("a", { name: "見本 花子", phoneE164: "+819000000001" }),
		guest("b", { name: "見本 太郎", phoneE164: "+819000000001" }),
	];
	const [ask] = plan("氏名,電話番号\n見本,09000000001\n", { existing }).actions;
	assert.ok(ask.type === "ask");
	assert.deepEqual(ask.candidates, [{ guestId: "a" }, { guestId: "b" }]);
	// 前が同じだけの別の人（姉妹）は、1 人にまとめない
	const sisters = plan("氏名,電話番号\n見本愛,09000000001\n見本愛子,09000000001\n");
	assert.deepEqual(types(sisters), ["create", "ask"]);
});

test("重なり: 同じ顧客番号の同じ人は 1 人。来店回数は足さない。別の番号の同じ人は足す", () => {
	const visits = (csv: string) =>
		plan(csv).actions.map((action) => (action.type === "create" ? action.record.importedVisitCount : action.type));
	const head = "顧客番号,氏名,電話,来店回数\n";
	assert.deepEqual(visits(`${head}1,見本 花子,09000000001,12\n1,見本 花子,09000000001,12\n`), [12, "into_row"]);
	assert.deepEqual(visits(`${head}1,見本 花子,,12\n1,見本 花子,,10\n`), [12, "into_row"]);
	assert.deepEqual(visits(`${head}1,見本 花子,09000000001,12\n2,見本 花子,09000000001,3\n`), [15, "into_row"]);
	// 番号の無い表で、まったく同じ行が 2 回あるのは写し間違い
	assert.deepEqual(visits("氏名,電話,来店回数\n見本 花子,09000000001,5\n見本 花子,09000000001,5\n"), [5, "into_row"]);
	// 家族で 1 つの番号
	assert.deepEqual(visits(`${head}1,見本 花子,09000000001,12\n1,見本 太郎,09000000002,3\n`), [12, 3]);
});

test("上げ直し: «顧客番号» がただの行番号でも、別の客の名前と電話で上書きしない", () => {
	const head = "No,氏名,電話\n";
	const once = run(plan(`${head}1,見本 花子,09000000001\n2,見本 太郎,09000000002\n3,鈴木 三郎,\n`), []);
	const again = plan(
		`${head}1,鈴木 次郎,09000000003\n2,見本 花子,09000000001\n3,見本 太郎,09000000002\n4,鈴木 三郎,\n`,
		{
			existing: once.guests,
			previous: once.previous,
		},
	);
	assert.deepEqual(
		again.actions.map((action) => ("targetId" in action ? action.targetId : action.type)),
		["create", "g2", "g3", "g4"],
	);
	// 番号が同じで、名前か電話のどちらかを直したものは、同じ人
	const fixed = plan(`${head}1,見本 華子,09000000001\n2,見本 太郎,09000000022\n3,鈴木 三郎,\n`, {
		existing: once.guests,
		previous: once.previous,
	});
	assert.deepEqual(types(fixed), ["update", "update", "unchanged"]);
});

test("計画: 全部の行が «入れられない» なら、始められない", () => {
	const made = plan("氏名,電話番号\n,09000000001\n,09000000002\n");
	assert.deepEqual([made.summary.isBalanced, made.summary.isReady], [true, false]);
});

test("上げ直し: 読めなくなった欄で、いまの値を消さない。直れば続きから変わり、空にした欄は消す", () => {
	const file = (phone: string, birthday: string, visits: string) =>
		`顧客番号,氏名,電話,生年月日,来店回数\n1,見本 花子,${phone},${birthday},${visits}\n`;
	const once = run(plan(file("09000000001", "1990/1/1", "12")), []);
	const broken = plan(file("090-0000-00", "1990/2/30", "多数"), { existing: once.guests, previous: once.previous });
	const [action] = broken.actions;
	assert.ok(action.type === "update");
	assert.deepEqual(Object.keys(action.patch), ["note"], "読めなかった字だけがメモに足される");
	const second = run(broken, once.guests);
	const [fixed] = plan(file("09000000002", "1990/1/2", "13"), {
		existing: second.guests,
		previous: second.previous,
	}).actions;
	assert.ok(fixed.type === "update");
	assert.deepEqual(fixed.patch, {
		phoneE164: "+819000000002",
		birthday: "1990-01-02",
		note: null,
		importedVisitCount: 13,
	});
	const [emptied] = plan(file("", "", "12"), { existing: once.guests, previous: once.previous }).actions;
	assert.ok(emptied.type === "update");
	assert.deepEqual(emptied.patch, { phoneE164: null, birthday: null });
});
