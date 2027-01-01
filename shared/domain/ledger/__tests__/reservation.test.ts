import test from "node:test";
import assert from "node:assert/strict";
import type { LedgerCommand } from "../commands";
import { decide } from "../decide";
import { reconcile } from "../merge";
import { courseProblemOf } from "../select";
import type { LedgerCourse } from "../types";
import { addDays, dayOfWeek, toInstant } from "../../serviceDate";
import {
	DATE,
	act,
	guest,
	hm,
	media,
	openInbox,
	phone,
	play,
	refuse,
	run,
	settings,
	staff,
	store,
	table,
	tablesOf,
	web,
} from "./fixture";

const course = (id: string, extra: Partial<LedgerCourse> = {}): LedgerCourse => ({
	id,
	name: `コース ${id}`,
	priceAmount: null,
	priceCurrency: "JPY",
	priceUnit: "person",
	durationMinutes: null,
	minParty: 1,
	maxParty: 20,
	leadMinutes: 0,
	cutoffDays: null,
	cutoffMinute: null,
	dailyLimit: null,
	daysOfWeek: [],
	availableFrom: null,
	availableUntil: null,
	servicePeriodIds: [],
	seatTypeIds: [],
	isWebVisible: true,
	isActive: true,
	sortOrder: 0,
	...extra,
});

test("電話の予約は、人数に合ういちばん小さい卓に入る。履歴と変更の両方が残る", () => {
	const { state, patch, events } = run(store(), phone("a", "19:00", 2));
	assert.deepEqual(tablesOf(state, "a"), ["T1"]);
	assert.deepEqual(
		[state.reservations.a.status, state.reservations.a.endMs, state.reservations.a.servicePeriodId],
		["confirmed", hm("21:00"), "dinner"],
	);
	assert.deepEqual(
		patch.map((op) => `${op.table}:${op.op}`),
		["reservations:insert", "reservation_tables:replace"],
	);
	assert.deepEqual([events.length, events[0].kind, events[0].actor.kind], [1, "created", "staff"]);
	// 履歴の «作った行» に客の名前を残さない
	assert.ok(!JSON.stringify(events[0].changes.row).includes("客"));
});

test("満席に見えても、動かせる予約を動かして入れる。動かした予約は «自動配席» の履歴になる", () => {
	const small = store({ tables: [table("T2", 1, 2), table("T4", 1, 4)] });
	const full = play(small, phone("a", "19:00", 2), [
		{ type: "seating.assign", reservationId: "a", tableIds: ["T4"], lock: false } as const,
		staff(),
	]);
	const { state, events } = run(full, phone("b", "19:00", 4));
	assert.deepEqual([tablesOf(state, "a"), tablesOf(state, "b")], [["T2"], ["T4"]]);
	assert.deepEqual(events.map((e) => [e.entityId, e.kind, e.actor.kind]).sort(), [
		["a", "table_moved", "auto_assign"],
		["b", "created", "staff"],
	]);
	// 店が自動配席を切っていれば、誰も動かさずに断る
	const manual = { ...full, settings: { ...full.settings, autoAssignEnabled: false } };
	refuse(manual, phone("b", "19:00", 4), "full");
	// 来店の 1 時間前を切った予約も動かさない
	refuse(full, phone("b", "19:00", 4), "full", staff({ nowMs: hm("18:05") }));
});

test("卓の決まっていない予約のぶんも、席を取っておく（未配置の数だけ売りすぎない）", () => {
	const one = store({ tables: [table("T1", 1, 2)] });
	const waiting = play(one, phone("a", "19:00"), { type: "seating.unassign", reservationId: "a" });
	assert.equal(waiting.reservations.a.isUnassigned, true);
	refuse(waiting, web("b", "19:00"), "full", guest());
});

test("店の人は規則を超えて受けられる。理由が残り、客は超えられない", () => {
	const night = phone("a", "23:30");
	const reason = refuse(store(), night, "outside_hours");
	assert.equal(reason.canOverride, true);
	const { state, warnings } = run(store(), { ...night, override: "常連の貸切の流れ" } as typeof night);
	assert.equal(state.reservations.a.overrideReason, "常連の貸切の流れ");
	assert.deepEqual(
		warnings.map((w) => w.code),
		["outside_hours"],
	);
	assert.equal(refuse(store(), web("a", "23:30"), "outside_hours", guest()).canOverride, false);
	refuse(store(), web("a", "19:00", 2, { override: "x" }), "invalid_input", guest());
	refuse(store(), web("a", "19:00", 2, { tableIds: ["T1"] }), "invalid_input", guest());
	// 規則どおりに受けられたときは、超えた理由を残さない
	assert.equal(
		run(store(), phone("a", "19:00", 2, { override: "念のため" })).state.reservations.a.overrideReason,
		null,
	);
});

test("店の人が卓を選ぶと、ぶつかる相手と «動かせば入る案» を返す", () => {
	const busy = play(store(), phone("a", "19:00", 2, { tableIds: ["T3"], lockTable: false }));
	const onT3 = (onConflict?: string) => phone("b", "20:00", 4, { tableIds: ["T3"], onConflict });
	const reason = refuse(busy, onT3(), "table_occupied");
	assert.deepEqual(reason.details, {
		tableIds: ["T3"],
		reservationIds: ["a"],
		suggestion: [{ bookingId: "a", from: ["T3"], to: ["T1"] }],
	});
	const moved = run(busy, onT3("displace")).state;
	assert.deepEqual(
		[tablesOf(moved, "a"), tablesOf(moved, "b"), moved.reservations.b.lockKind],
		[["T1"], ["T3"], "table"],
	);
	const doubled = run(busy, onT3("overlap"));
	assert.equal(doubled.state.seats.b[0].allowOverlap, true);
	assert.equal(doubled.warnings[0].code, "table_occupied");
	// 座っている相手は、頼まれても動かさない
	const seated = play(busy, [act("a", "seat"), staff({ nowMs: hm("19:00") })]);
	assert.equal(refuse(seated, onT3("displace"), "not_movable").canOverride, false);
});

test("卓の人数・つなげ方・使えない卓・席の種類の違いを知らせる", () => {
	const at = (tableIds: string[], partySize: number, extra: object = {}) =>
		phone("a", "19:00", partySize, { tableIds, ...extra });
	assert.equal(refuse(store(), at(["T1"], 3), "over_capacity").canOverride, true);
	assert.equal(run(store(), at(["T1"], 3, { override: "椅子を足す" })).warnings[0].code, "over_capacity");
	assert.equal(refuse(store(), at(["T1", "T2"], 4), "tables_not_joinable").canOverride, true);
	assert.deepEqual(tablesOf(run(store(), at(["T3", "T4"], 7)).state, "a"), ["T3", "T4"]);
	assert.equal(run(store(), at(["R1"], 1)).warnings[0].code, "under_min_party");
	assert.equal(run(store(), at(["R1"], 4, { seatTypeId: "hall" })).warnings[0].code, "seat_type_mismatch");
	refuse(store(), at(["X"], 2), "not_found");
	refuse(
		store({ tables: [table("T1", 1, 2, { isActive: false }), table("T2", 1, 2)] }),
		at(["T1"], 2),
		"table_inactive",
	);
	refuse(store(), at(["T1", "T1"], 2), "invalid_input");
});

test("カウンターは席数で数える。足りる間は何組でも、足りなくなったら断る", () => {
	const bar = store({ tables: [table("C", 1, 6, { isShared: true, seatTypeId: "bar" })] });
	const two = play(bar, phone("a", "19:00", 3), phone("b", "19:30", 2));
	assert.deepEqual([two.seats.a[0].isBlocking, two.seats.b[0].isBlocking], [false, false]);
	refuse(two, phone("c", "20:00", 2), "full");
	run(two, phone("c", "20:00", 1));
	refuse(two, phone("c", "20:00", 2, { tableIds: ["C"] }), "table_occupied");
});

test("片付けの時間が足りない所へは自動では入れず、店の人が選んだときは知らせる", () => {
	const one = store({ tables: [table("T1", 1, 2)], settings: { turnoverMinutes: 15 } });
	const busy = play(one, phone("a", "17:00"));
	refuse(busy, phone("b", "19:00"), "full");
	run(busy, phone("b", "19:15"));
	assert.equal(run(busy, phone("b", "19:00", 2, { tableIds: ["T1"] })).warnings[0].code, "turnover_short");
});

test("営業日の違う台帳では判定しない（深夜 1 時は前日の営業日）", () => {
	const late = store({ state: { periods: [{ ...store().periods[0], lastEntryMinute: 26 * 60, endMinute: 27 * 60 }] } });
	assert.equal(run(late, phone("a", "25:00")).state.reservations.a.serviceDate, DATE);
	const reason = refuse(store(), phone("a", "19:00", 2, { startMs: hm("19:00", "2026-12-26") }), "wrong_service_date");
	assert.deepEqual(reason.details, { expected: "2026-12-26", actual: DATE });
});

test("ネットの予約は、店が決めた受け方（すぐ確定 / 返事してから）と仮押さえで進む", () => {
	const instant = run(store(), web("a", "19:00"), guest()).state;
	assert.deepEqual([instant.reservations.a.status, openInbox(instant)], ["confirmed", ["new:booked"]]);

	const ask = store({ settings: { webConfirmMode: "request" } });
	const requested = run(ask, web("a", "19:00"), guest()).state;
	assert.deepEqual([requested.reservations.a.status, openInbox(requested)], ["requested", ["request:needs_reply"]]);
	// 返事の期限は «24 時間後» と «来店の時刻» の早いほう
	assert.equal(requested.reservations.a.requestExpiresMs, hm("19:00"));
	refuse(requested, act("a", "confirm"), "invalid_transition", guest());
	const confirmed = run(requested, act("a", "confirm")).state;
	assert.deepEqual([confirmed.reservations.a.status, openInbox(confirmed)], ["confirmed", []]);

	const held = run(ask, web("a", "19:00", 2, { hold: true }), guest()).state;
	assert.deepEqual([held.reservations.a.holdExpiresMs, openInbox(held)], [hm("12:10"), []]);
	refuse(held, act("a", "confirm"), "invalid_transition", guest());
	const submitted = run(held, act("a", "submit"), guest()).state;
	assert.deepEqual([submitted.reservations.a.status, openInbox(submitted)], ["requested", ["request:needs_reply"]]);
	assert.equal(
		run(submitted, act("a", "decline", { cancelReason: "満席のため" })).state.reservations.a.status,
		"cancelled",
	);
});

test("受けた時刻は 1 度だけ入り、取り消しても残る（«お断り» と «確定のあとの取消» を分けられる）", () => {
	const at = (state: ReturnType<typeof store>) => state.reservations.a.confirmedMs;
	const later = staff({ nowMs: hm("12:30") });
	const ask = store({ settings: { webConfirmMode: "request" } });
	const requested = run(ask, web("a", "19:00"), guest()).state;
	assert.equal(at(requested), null);
	const declined = run(requested, act("a", "decline"), later).state;
	assert.deepEqual([declined.reservations.a.status, at(declined)], ["cancelled", null]);
	// 断った予約を戻したら、戻した時刻が «受けた時刻»
	assert.equal(at(run(declined, act("a", "restore"), later).state), hm("12:30"));

	const confirmed = run(requested, act("a", "confirm")).state;
	const first = at(confirmed);
	assert.equal(first, hm("12:00"));
	const cancelled = run(confirmed, act("a", "cancel"), later).state;
	assert.deepEqual([cancelled.reservations.a.status, at(cancelled)], ["cancelled", first]);
	assert.equal(at(run(cancelled, act("a", "restore"), later).state), first);
	assert.equal(at(run(store(), phone("a", "19:00"), later).state), hm("12:30"));
});

test("提携サイトの予約は断らない。入らなければ未配置で残し、受信箱へ", () => {
	const one = store({ tables: [table("T1", 1, 2)], settings: { webEnabled: false } });
	const busy = play(one, phone("a", "19:00", 2, { tableIds: ["T1"] }));
	const site = phone("m", "19:00", 2, { source: "site_controller", externalId: "ext-1" });
	const { state } = run(busy, site, media());
	assert.deepEqual([state.reservations.m.status, state.reservations.m.isUnassigned], ["confirmed", true]);
	assert.deepEqual(openInbox(state).sort(), ["new:booked", "overlap:unassigned"]);
	// 営業時間の外でも受けて、警告だけ残す
	const late = run(one, { ...site, startMs: hm("23:30") } as typeof site, media());
	assert.deepEqual([late.state.reservations.m.isUnassigned, late.warnings[0].code], [false, "outside_hours"]);
});

// #2364 卓が決まった後も «空いている卓が見つかりませんでした» が残ると、店の人は決まっている卓を選び直しに行く
test("卓が無いことの知らせは、どの操作で卓が決まっても閉じる", () => {
	const one = store({ tables: [table("T1", 1, 2)] });
	const site = phone("m", "19:00", 2, { source: "site_controller", externalId: "ext-1" });
	const change = (changes: object) => ({ type: "reservation.update", id: "m", changes }) as LedgerCommand;
	const asked = (state: ReturnType<typeof store>) => openInbox(state).filter((item) => item.startsWith("overlap:"));
	const undo = (state: ReturnType<typeof store>, { events }: ReturnType<typeof run>, partial = false) =>
		run(state, { type: "batch.undo", batchId: events[0].batchId, partial }, staff({ batchEvents: events })).state;

	// サイトが取り消した予約を満席の時刻に戻し、空いている時刻へ動かす
	const full = play(one, [site, media()], [act("m", "cancel"), media()], phone("a", "19:00"), [
		act("m", "restore"),
		media(),
	]);
	assert.deepEqual(asked(full), ["overlap:unassigned"]);
	const moved = run(full, change({ startMs: hm("21:00") }), media());
	assert.deepEqual([tablesOf(moved.state, "m"), asked(moved.state)], [["T1"], []]);
	// 動かした先も満席なら、知らせは残る。前の日時の知らせは閉じ、いまの日時の 1 件だけにする
	const stuck = run(full, change({ startMs: hm("19:30") }), media());
	const open = Object.values(stuck.state.inbox).filter((item) => item.status === "open" && item.kind === "overlap");
	assert.deepEqual(
		open.map((item) => item.payload.startMs),
		[hm("19:30")],
	);
	assert.deepEqual(asked(undo(stuck.state, stuck)), ["overlap:unassigned"]);
	// 動かした操作を元に戻すと卓がまた無くなるので、知らせも戻る
	assert.deepEqual(asked(undo(moved.state, moved)), ["overlap:unassigned"]);

	// 卓を外した操作を、あとから元に戻す
	const off = run(run(one, site, media()).state, { type: "seating.unassign", reservationId: "m" });
	const waiting = play(off.state, phone("a", "19:00", 2, { tableIds: ["T1"] }), [
		change({ startMs: hm("19:00"), partySize: 1 }),
		media(),
	]);
	assert.deepEqual(asked(waiting), ["overlap:unassigned"]);
	const back = undo(play(waiting, act("a", "cancel")), off);
	assert.deepEqual([tablesOf(back, "m"), asked(back)], [["T1"], []]);
	// 元の卓がもう埋まっていて戻せなければ、卓は無いまま。知らせも残る
	const still = undo(waiting, off, true);
	assert.deepEqual([tablesOf(still, "m"), asked(still)], [[], ["overlap:unassigned"]]);
});

test("提携サイトから来た予約は、ほかを動かして入るならそちらを動かす", () => {
	const three = store({ tables: [table("T2", 1, 2), table("T4a", 1, 4), table("T4b", 1, 4)] });
	const busy = play(
		three,
		[phone("m", "19:00", 2, { source: "site_controller", tableIds: ["T4a"], lockTable: false }), staff()],
		phone("a", "19:00", 2, { tableIds: ["T4b"], lockTable: false }),
	);
	const { state } = run(busy, phone("b", "19:00", 4));
	assert.deepEqual([tablesOf(state, "m"), tablesOf(state, "a"), tablesOf(state, "b")], [["T4a"], ["T2"], ["T4b"]]);
});

test("コース: 滞在の長さ・受けたときの値段・1 日の数・締切", () => {
	const courses = {
		K: course("K", { durationMinutes: 150, priceAmount: 100, dailyLimit: 6 }),
		L: course("L", { durationMinutes: 90, cutoffDays: 1, cutoffMinute: 21 * 60 }),
	};
	const shop = store({ state: { courses } });
	const order = (id: string, partySize: number, list: object[]) => phone(id, "19:00", partySize, { courses: list });
	const { state } = run(shop, order("a", 4, [{ courseId: "K", quantity: 4 }]));
	assert.equal(state.reservations.a.endMs, hm("21:30"));
	assert.deepEqual(state.courseLines.a[0], {
		courseId: "K",
		name: "コース K",
		quantity: 4,
		unitAmount: 100,
		currency: "JPY",
		note: null,
	});
	assert.equal(refuse(state, order("b", 3, [{ courseId: "K", quantity: 3 }]), "course_sold_out").canOverride, true);
	run(state, order("b", 2, [{ courseId: "K", quantity: 2 }]));
	refuse(shop, order("b", 2, [{ courseId: "L", quantity: 2 }]), "course_cutoff");
	// 違うコースが混ざるときは、いちばん長いコースに合わせ、締切は 1 つずつ見る
	const mixed = order("b", 2, [
		{ courseId: "K", quantity: 1 },
		{ courseId: "L", quantity: 1 },
	]);
	refuse(shop, mixed, "course_cutoff");
	assert.equal(run(shop, { ...mixed, override: "仕入れ済み" } as typeof mixed).state.reservations.b.endMs, hm("21:30"));
	// 値段が変わっても、受けたときの値段のまま人数を直せる
	const raised = { ...state, courses: { ...courses, K: { ...courses.K, priceAmount: 999, isActive: false } } };
	const changed = run(raised, {
		type: "reservation.update",
		id: "a",
		changes: { partySize: 5, courses: [{ courseId: "K", quantity: 5 }] },
	}).state;
	assert.deepEqual([changed.courseLines.a[0].quantity, changed.courseLines.a[0].unitAmount], [5, 100]);
});

test("コースを選べない理由。予約を断る条件と同じ判定で、理由ごとに示す (番号 18)", () => {
	const problem = (
		extra: Partial<LedgerCourse>,
		query: Partial<Parameters<typeof courseProblemOf>[2]> = {},
		shop = store({ state: { courses: { K: course("K", extra) } } }),
	) => courseProblemOf(shop, shop.courses.K, { nowMs: hm("12:00"), partySize: 4, ...query });
	assert.equal(problem({}), null);
	assert.deepEqual(problem({ minParty: 6 }), { kind: "min_party", minParty: 6 });
	assert.deepEqual(problem({ maxParty: 3 }), { kind: "max_party", maxParty: 3 });
	const otherDays = [0, 1, 2, 3, 4, 5, 6].filter((day) => day !== dayOfWeek(DATE));
	assert.deepEqual(problem({ daysOfWeek: otherDays }), { kind: "weekday", daysOfWeek: otherDays });
	const [before, after] = [addDays(DATE, -1), addDays(DATE, 1)];
	assert.deepEqual(problem({ availableFrom: after }), { kind: "not_started", from: after });
	assert.deepEqual(problem({ availableUntil: before }), { kind: "ended", until: before });
	assert.equal(problem({ availableFrom: DATE, availableUntil: DATE }), null);
	const cutoff = problem({ cutoffDays: 1, cutoffMinute: 21 * 60 });
	assert.deepEqual(cutoff, { kind: "cutoff", untilMs: toInstant(before, 21 * 60, "Asia/Tokyo").getTime() });
	// 席の種類と時刻は、お客様が選んだ場合だけ判定する
	assert.equal(problem({ seatTypeIds: ["room"] }), null);
	assert.deepEqual(problem({ seatTypeIds: ["room"] }, { seatTypeId: "hall" }), { kind: "seat_type" });
	assert.equal(problem({ servicePeriodIds: ["lunch"] }), null);
	assert.deepEqual(problem({ servicePeriodIds: ["lunch"] }, { minute: 19 * 60 }), { kind: "service_period" });
	assert.equal(problem({ servicePeriodIds: ["dinner"] }, { minute: 19 * 60 }), null);
	// 1 日の上限。自分が押さえている席の分は数えない
	const limited = { courses: { K: course("K", { dailyLimit: 6 }) } };
	const order = phone("a", "19:00", 4, { courses: [{ courseId: "K", quantity: 4 }] });
	const { state } = run(store({ state: limited }), order);
	assert.deepEqual(problem({}, {}, state), { kind: "sold_out" });
	assert.equal(problem({}, { partySize: 2 }, state), null);
	assert.equal(problem({}, { exceptId: "a" }, state), null);
});

test("メモや名前の変更は席に触らない。同じ値を送っても何も変わらない", () => {
	const base = play(store(), phone("a", "19:00"));
	const change = {
		type: "reservation.update",
		id: "a",
		changes: { staffNote: "窓側がお好み", allergies: ["えび"] },
	} as const;
	const { state, patch } = run(base, change);
	assert.deepEqual(
		patch.map((op) => op.table),
		["reservations"],
	);
	assert.equal(state.reservations.a.lockNo, base.reservations.a.lockNo + 1);
	assert.deepEqual(run(state, change).patch, []);
	refuse(base, { type: "reservation.update", id: "a", changes: { lateMinutes: 481 } }, "invalid_input");
});

test("時刻・人数の変更: 足りる間は同じ卓、足りなければ移る。店が長さを変えてあれば長さを残す", () => {
	const base = play(
		store({ durationRules: [{ minParty: 3, maxParty: 9, servicePeriodId: null, durationMinutes: 150 }] }),
		phone("a", "19:00", 2),
	);
	const update = (changes: object, extra: object = {}) =>
		({ type: "reservation.update", id: "a", changes, ...extra }) as Parameters<typeof run>[1];
	const later = run(base, update({ startMs: hm("20:00") })).state;
	assert.deepEqual([tablesOf(later, "a"), later.reservations.a.endMs], [["T1"], hm("22:00")]);
	const four = run(base, update({ partySize: 4 })).state;
	assert.deepEqual([tablesOf(four, "a"), four.reservations.a.endMs], [["T3"], hm("21:30")]);
	const long = run(base, update({ durationMinutes: 180 })).state;
	assert.equal(run(long, update({ partySize: 4 })).state.reservations.a.endMs, hm("22:00"));
	const fewer = run(four, update({ partySize: 3 })).state;
	assert.deepEqual(tablesOf(fewer, "a"), ["T3"]);
	refuse(base, update({ partySize: 2, childCount: 3 }), "invalid_input");
});

test("店の人が固定した卓に入らなくなる変更は、勝手に移さず聞く。客からの変更は移して知らせる", () => {
	const locked = play(
		store(),
		phone("a", "19:00", 2, { tableIds: ["T1"] }),
		phone("b", "21:00", 2, { tableIds: ["T1"] }),
	);
	const later = { type: "reservation.update", id: "a", changes: { startMs: hm("19:30") } } as const;
	assert.deepEqual(refuse(locked, later, "table_occupied").details, {
		tableIds: ["T1"],
		reservationIds: ["b"],
		suggestion: null,
	});
	const { state } = run(locked, later, guest());
	assert.deepEqual([tablesOf(state, "a"), state.reservations.a.lockKind], [["T2"], "none"]);
	assert.deepEqual(openInbox(state), ["changed:changed"]);
});

test("客が変えられるのは、自分の予約の決まった項目だけ。締切のあとは «遅れます» とアレルギーだけ", () => {
	const base = play(store(), [web("a", "19:00"), guest()]);
	const change = (changes: object) => ({ type: "reservation.update", id: "a", changes }) as Parameters<typeof run>[1];
	assert.deepEqual(refuse(base, change({ staffNote: "x" }), "not_editable", guest()).details, {
		status: "confirmed",
		field: "staffNote",
	});
	const late = guest({ nowMs: hm("17:00") });
	refuse(base, change({ partySize: 3 }), "change_deadline_passed", late);
	refuse(base, act("a", "cancel"), "change_deadline_passed", late);
	assert.equal(run(base, change({ lateMinutes: 20 }), late).state.reservations.a.lateMinutes, 20);
	const fields = Object.values(run(base, change({ partySize: 3 }), guest()).state.inbox).find(
		(i) => i.kind === "changed",
	);
	assert.deepEqual(fields?.payload, { code: "changed", fields: ["partySize"] });
	refuse(base, { type: "day.freeze" }, "invalid_input", guest());
});

test("来店 → 会計 → 退店。帰った時刻で卓が空き、予定の終わりは残る", () => {
	const base = play(store(), phone("a", "19:00"));
	const seated = run(base, act("a", "seat"), staff({ nowMs: hm("18:50") })).state;
	assert.deepEqual([seated.seats.a[0].startMs, seated.reservations.a.startMs], [hm("18:50"), hm("19:00")]);
	const paid = run(seated, act("a", "pay", { billAmount: 5000 }), staff({ nowMs: hm("20:10") })).state;
	const left = run(paid, act("a", "leave"), staff({ nowMs: hm("20:20") })).state;
	assert.deepEqual(
		[left.reservations.a.status, left.reservations.a.billAmount, left.reservations.a.endMs, left.seats.a[0].endMs],
		["left", 5000, hm("21:00"), hm("20:20")],
	);
	// 空いた卓にすぐ次の客を通せる
	const next = run(
		left,
		{
			type: "walk_in.seat",
			id: "w",
			code: "W",
			partySize: 2,
			tableIds: ["T1"],
		},
		staff({ nowMs: hm("20:21") }),
	).state;
	assert.equal(next.reservations.w.source, "walk_in");
	// 退店の押し間違いは、もう次の客が居るので元の卓に戻せない
	refuse(next, act("a", "undo_leave"), "table_occupied", staff({ nowMs: hm("20:22") }));
	assert.equal(run(left, act("a", "undo_leave"), staff({ nowMs: hm("20:22") })).state.reservations.a.status, "seated");
});

test("来店: 卓が無い・明日の予約・別の卓・押し間違いの取り消し", () => {
	const base = play(store(), phone("a", "19:00"));
	const now = staff({ nowMs: hm("18:55") });
	const loose = play(base, { type: "seating.unassign", reservationId: "a" });
	refuse(loose, act("a", "seat"), "table_required", now);
	assert.deepEqual(tablesOf(run(loose, act("a", "seat", { tableIds: ["T3"] }), now).state, "a"), ["T3"]);
	refuse(base, act("a", "seat"), "before_start", staff({ nowMs: hm("19:00", "2026-12-24") }));
	const seated = run(base, act("a", "seat"), now).state;
	const undone = run(seated, act("a", "undo_seat"), now).state;
	assert.deepEqual(
		[undone.reservations.a.status, undone.reservations.a.seatedMs, undone.seats.a[0].startMs],
		["confirmed", null, hm("19:00")],
	);
	refuse(seated, act("a", "seat"), "invalid_transition", now);
	// 予定の終わりを過ぎてから来た客には、同じ長さを取り直す
	const veryLate = run(base, act("a", "seat"), staff({ nowMs: hm("21:10") })).state;
	assert.equal(veryLate.reservations.a.endMs, hm("23:10"));
});

test("取消で卓が空き、同じ人数を待っている人がいれば知らせる。戻すときは元の卓、埋まっていれば別の卓", () => {
	const base = play(store(), phone("a", "19:00"), {
		type: "waitlist.add",
		entry: { id: "w1", kind: "cancellation", partySize: 2, guestName: "待つ人" },
	});
	const cancelled = run(base, act("a", "cancel", { cancelReason: "体調不良" }), guest()).state;
	assert.deepEqual([cancelled.reservations.a.cancelledBy, cancelled.seats.a[0].isBlocking], ["guest", false]);
	assert.deepEqual(openInbox(cancelled).sort(), ["cancelled:cancelled", "waitlist:seat_opened"]);
	assert.deepEqual(tablesOf(run(cancelled, act("a", "restore")).state, "a"), ["T1"]);
	const taken = play(cancelled, phone("b", "19:00", 2, { tableIds: ["T1"] }));
	assert.deepEqual(tablesOf(run(taken, act("a", "restore")).state, "a"), ["T2"]);
	// サイトが取り消した予約は、店だけでは戻せない
	const bySite = run(base, act("a", "cancel"), media()).state;
	refuse(bySite, act("a", "restore"), "media_owned");
});

test("来なかった・消す: 時刻の前は押せず、お金が動いた予約は消せない・戻せない", () => {
	const base = play(store(), phone("a", "19:00"));
	refuse(base, act("a", "no_show"), "before_start");
	const late = staff({ nowMs: hm("19:30") });
	const missed = run(base, act("a", "no_show"), late).state;
	assert.equal(run(missed, act("a", "undo_no_show"), late).state.reservations.a.status, "confirmed");
	const withPayment = (state: typeof missed, paymentStatus: "fee_paid" | "captured" | "refunded") => ({
		...state,
		reservations: { a: { ...state.reservations.a, paymentStatus } },
	});
	refuse(withPayment(missed, "fee_paid"), act("a", "undo_no_show"), "payment_settled", late);
	refuse(withPayment(base, "captured"), act("a", "delete"), "payment_open");
	assert.equal(
		run(withPayment(missed, "refunded"), act("a", "undo_no_show"), late).warnings[0].code,
		"payment_released",
	);
	assert.equal(run(base, act("a", "delete")).state.reservations.a.status, "deleted");
});

test("延長: 後ろの予約とぶつかれば聞く・動かす・重ねる", () => {
	const base = play(
		store({ tables: [table("T1", 1, 2), table("T2", 1, 2)] }),
		phone("a", "17:00", 2, { tableIds: ["T1"] }),
		phone("b", "19:00", 2, { tableIds: ["T1"], lockTable: false }),
		[act("a", "seat"), staff({ nowMs: hm("17:00") })],
	);
	const now = staff({ nowMs: hm("17:30") });
	const extend = (onConflict?: "displace" | "overlap") =>
		({ type: "reservation.extend", id: "a", endMs: hm("19:30"), onConflict }) as const;
	assert.equal(refuse(base, extend(), "table_occupied", now).code, "table_occupied");
	const moved = run(base, extend("displace"), now).state;
	assert.deepEqual([tablesOf(moved, "b"), moved.reservations.a.endMs], [["T2"], hm("19:30")]);
	const doubled = run(base, extend("overlap"), now).state;
	assert.deepEqual([doubled.seats.a[0].allowOverlap, tablesOf(doubled, "b")], [true, ["T1"]]);
	refuse(base, { type: "reservation.extend", id: "a", endMs: hm("16:00") }, "invalid_input", now);
});

test("飛び込み: 営業時間や上限では断らない。入らないときは «◯分までなら» を返す", () => {
	const rules = [{ minParty: 1, maxParty: 4, servicePeriodId: null, durationMinutes: 120, shortMinutes: 60 }];
	const one = store({ tables: [table("T1", 1, 2)], durationRules: rules });
	const walkIn = (extra: object = {}) =>
		({ type: "walk_in.seat", id: "w", code: "W", partySize: 2, ...extra }) as Parameters<typeof run>[1];
	const early = run(one, walkIn(), staff({ nowMs: hm("16:30") }));
	assert.deepEqual([early.state.reservations.w.status, early.warnings[0].code], ["seated", "outside_hours"]);
	const busy = play(one, phone("a", "19:00"));
	const reason = refuse(busy, walkIn(), "full", staff({ nowMs: hm("17:30") }));
	assert.deepEqual(reason.details, {
		partySize: 2,
		startMs: hm("17:30"),
		endMs: hm("19:30"),
		shortStay: { durationMinutes: 60, endMs: hm("18:30") },
	});
	run(busy, walkIn({ durationMinutes: 60 }), staff({ nowMs: hm("17:30") }));
});

test("貸切は店じゅうの卓を使い、その時間はほかを受けない", () => {
	const hire = phone("h", "18:00", 20, { isPrivateHire: true, durationMinutes: 180 });
	const { state } = run(store(), hire);
	assert.equal(tablesOf(state, "h").length, 6);
	assert.equal(refuse(state, phone("a", "19:00"), "private_hire").canOverride, false);
	run(state, phone("a", "21:00"));
	const busy = play(store(), phone("a", "19:00"));
	assert.equal(refuse(busy, hire, "private_hire_conflict").canOverride, true);
});

test("同じ電話番号の予約が同じ日にもうあれば知らせる（消しはしない）", () => {
	const details = { guestName: "客", guestPhoneE164: "+819000000000" };
	const base = play(store(), phone("a", "19:00", 2, { details }));
	const again = run(base, phone("b", "20:00", 2, { details }));
	assert.deepEqual(again.warnings, [{ code: "duplicate_guest", details: { reservationIds: ["a"] } }]);
	assert.ok(openInbox(run(base, web("b", "20:00", 2, { details }), guest()).state).includes("duplicate:same_phone"));
});

test("店の端末が全部切れている間、ネットには最後の 1 卓を売らない", () => {
	const two = store({ tables: [table("T1", 1, 2), table("T2", 1, 2)] });
	const offline = guest({ isStoreOffline: true });
	const first = run(two, web("a", "19:00"), offline).state;
	refuse(first, web("b", "19:00"), "kept_for_store", offline);
	run(first, web("b", "19:00"), guest());
	const pause = store({ settings: { offlineWebGuard: "pause_same_day" } });
	refuse(pause, web("a", "19:00"), "web_closed", offline);
	run(pause, web("a", "19:00"), guest({ isStoreOffline: true, nowMs: hm("12:00", "2026-12-24") }));
});

test("ネットに出さない卓は、客の予約には使わない", () => {
	const hidden = store({ tables: [table("T1", 1, 2, { isWebSellable: false })] });
	refuse(hidden, web("a", "19:00"), "no_table_for_party", guest());
	run(hidden, phone("a", "19:00"));
});

test("知らない操作・無い予約は、台帳に触らず断る", () => {
	refuse(store(), act("none", "seat"), "not_found");
	refuse(store(), { type: "reservation.fly" } as never, "invalid_input");
	refuse(play(store(), phone("a", "19:00")), phone("a", "20:00"), "already_exists");
	assert.equal(settings.slotMinutes, 15);
	assert.equal(decide(store(), phone("a", "19:00", 0), staff()).ok, false);
});

test("客の仮押さえは 10 分。選び直すたびに延び、作ってから 30 分で止まる。店が作ったものは店の設定のまま", () => {
	const renew = (id: string, changes = {}): LedgerCommand => ({ type: "reservation.update", id, changes });
	const held = run(store(), web("a", "19:00", 2, { hold: true }), guest()).state;
	assert.equal(held.reservations.a.holdExpiresMs, hm("12:10"));
	const later = play(held, [renew("a"), guest({ nowMs: hm("12:08") })]);
	assert.equal(later.reservations.a.holdExpiresMs, hm("12:18"));
	const moved = play(later, [renew("a", { startMs: hm("20:00") }), guest({ nowMs: hm("12:17") })]);
	assert.deepEqual([moved.reservations.a.startMs, moved.reservations.a.holdExpiresMs], [hm("20:00"), hm("12:27")]);
	const capped = play(moved, [renew("a"), guest({ nowMs: hm("12:26") })]);
	assert.equal(capped.reservations.a.holdExpiresMs, hm("12:30"));
	// 合わせてから当てる道（店の外からの変更）でも、中身の無い延長が効く
	const merged = reconcile(held, renew("a"), guest({ nowMs: hm("12:05") }));
	assert.ok(merged.decision.ok);
	assert.equal(merged.decision.state.reservations.a.holdExpiresMs, hm("12:15"));
	const byStaff = run(store(), phone("b", "19:00", 2, { hold: true })).state;
	assert.equal(byStaff.reservations.b.holdExpiresMs, hm("12:05"));
});

test("短い滞在でよいと言った客は、いつもの長さで入らないときだけ短くなる", () => {
	const rules = [{ minParty: 1, maxParty: 4, servicePeriodId: null, durationMinutes: 120, shortMinutes: 60 }];
	const one = store({ tables: [table("T1", 1, 2)], durationRules: rules });
	const wish = web("b", "19:00", 2, { acceptsShortStay: true });
	assert.equal(run(one, wish, guest()).state.reservations.b.endMs, hm("21:00"));
	const busy = play(one, phone("a", "20:00", 2));
	refuse(busy, web("b", "19:00"), "full", guest());
	assert.equal(run(busy, wish, guest()).state.reservations.b.endMs, hm("20:00"));

	// 選び直した先でも同じ。空いている時刻へ移せば、いつもの長さに戻る
	const held = play(busy, [web("b", "19:00", 2, { acceptsShortStay: true, hold: true }), guest()]);
	const move = (time: string, acceptsShortStay?: boolean): LedgerCommand => ({
		type: "reservation.update",
		id: "b",
		changes: { startMs: hm(time) },
		acceptsShortStay,
	});
	assert.equal(run(held, move("17:00"), guest()).state.reservations.b.endMs, hm("19:00"));
	refuse(held, move("18:45"), "full", guest());
	assert.equal(run(held, move("18:45", true), guest()).state.reservations.b.endMs, hm("19:45"));
});

test("席の種類を限ったコースの予約は、ほかの組を入れるために別の種類の席へ動かさない", () => {
	const shop = store({
		state: {
			tables: { R1: table("R1", 1, 4, { seatTypeId: "room" }), T1: table("T1", 1, 4), T2: table("T2", 1, 4) },
			courses: { K: course("K", { seatTypeIds: ["room"] }), F: course("F") },
		},
	});
	const order = (id: string, courseId: string, partySize = 2) =>
		phone(id, "19:00", partySize, { courses: [{ courseId, quantity: partySize }] });
	const { state } = run(shop, order("a", "K"));
	assert.deepEqual(tablesOf(state, "a"), ["R1"]);
	refuse(state, order("b", "K"), "full");
	// 席を選ばない組は、残りの席に入る
	const { state: both } = run(state, order("c", "F"));
	assert.deepEqual([tablesOf(both, "a"), tablesOf(both, "c")], [["R1"], ["T1"]]);

	// 途中で個室のコースに変えたら、個室へ移る。空いていなければ断る
	const change = {
		type: "reservation.update" as const,
		id: "c",
		changes: { courses: [{ courseId: "K", quantity: 2 }] },
	};
	refuse(both, change, "full");
	const { state: free } = run(shop, order("c", "F"));
	assert.deepEqual(tablesOf(run(free, change).state, "c"), ["R1"]);
});
