import { createDemoLedger, emptyDemoStore } from "@shared/domain/ledger/demo";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { LedgerState } from "@shared/domain/ledger/types";
import { describe, expect, it } from "vitest";
import { DAY, hm, phone, play, tableId } from "../testing";
import { seatNowChoices, seatNowCommand, usualStayMinutes } from "../walkin/seatNow";
import { hasEmailOf } from "./email";
import { estimateWaits, openSlots, queueOf } from "./estimate";

const wait = (id: string, partySize: number, kind: "walk_in" | "cancellation" = "walk_in", extra: object = {}) =>
	({ type: "waitlist.add", entry: { id, kind, partySize, guestName: id, ...extra } }) as LedgerCommand;
/** 残した卓だけの小さい店にする */
function shopOf(names: readonly string[]): LedgerState {
	const state = emptyDemoStore({ serviceDate: DAY });
	return {
		...state,
		groups: [],
		tables: Object.fromEntries(
			Object.values(state.tables).map((table) => [table.id, { ...table, isActive: names.includes(table.name) }]),
		),
	};
}
const namesOf = (state: LedgerState, ids: readonly string[]) => ids.map((id) => state.tables[id]!.name).join("+");
const small = (state: LedgerState) =>
	Object.values(state.tables)
		.filter((table) => !table.isShared && table.maxParty === 2)
		.map((table) => table.name);

describe("今すぐ案内できる卓", () => {
	it("人数に合う小さい卓から並び、次の予約までの時間が分かる", () => {
		const base = emptyDemoStore({ serviceDate: DAY });
		const [first] = small(base);
		const id = tableId(base, first!);
		const { state } = play([{ ...phone("後の予約", "19:00"), tableIds: [id] } as LedgerCommand], base, hm("12:00"));
		const choices = seatNowChoices(state, { partySize: 2, stayMinutes: 120, nowMs: hm("18:00") });
		expect(choices[0]!.kind).toBe("open");
		expect(choices[0]!.maxParty).toBe(2);
		const short = choices.find((choice) => choice.tableIds.includes(id) && choice.tableIds.length === 1)!;
		expect(short).toMatchObject({ kind: "short", nextMs: hm("19:00"), minutes: 60 - state.settings.turnoverMinutes });
		// 短い時間しか使えない卓は、標準の時間まで使える卓より後ろ
		expect(choices.indexOf(short)).toBeGreaterThan(choices.filter((choice) => choice.kind === "open").length - 1);
	});

	it("案内すると、選んだ卓に着席し、短い卓では次の予約に重ならない", () => {
		const base = shopOf([small(emptyDemoStore({ serviceDate: DAY }))[0]!]);
		const { state } = play([phone("後の予約", "19:00")], base, hm("12:00"));
		const [choice] = seatNowChoices(state, { partySize: 2, stayMinutes: 120, nowMs: hm("18:00") });
		expect(choice!.kind).toBe("short");
		const command = seatNowCommand({
			id: "w",
			partySize: 2,
			stayMinutes: null,
			choice: choice!,
			name: "",
			entry: null,
		});
		const after = play([command], state, hm("18:00")).state;
		expect(after.reservations.w).toMatchObject({ status: "seated", source: "walk_in", guestName: null });
		expect(after.reservations.w!.endMs).toBeLessThanOrEqual(hm("19:00"));
	});

	it("使用中の大きい卓は相席として最後に出る", () => {
		const base = emptyDemoStore({ serviceDate: DAY });
		const large = Object.values(base.tables).find((table) => !table.isShared && table.maxParty >= 4)!;
		const shop = shopOf([large.name]);
		const { state } = play(
			[{ type: "walk_in.seat", id: "w1", code: "w1", partySize: 2, tableIds: [large.id] }],
			shop,
			hm("18:00"),
		);
		const choices = seatNowChoices(state, { partySize: 2, stayMinutes: 90, nowMs: hm("18:10") });
		expect(choices.map((choice) => choice.kind)).toEqual(["shared"]);
		const command = seatNowCommand({
			id: "w2",
			partySize: 2,
			stayMinutes: null,
			choice: choices[0]!,
			name: "",
			entry: null,
		});
		const after = play([command], state, hm("18:10")).state;
		expect(
			namesOf(
				after,
				after.seats.w2!.map((seat) => seat.tableId),
			),
		).toBe(large.name);
		expect(seatNowChoices(state, { partySize: large.maxParty, stayMinutes: 90, nowMs: hm("18:10") })).toEqual([]);
	});

	it("標準の利用時間は、店舗の設定から出る", () => {
		expect(usualStayMinutes(emptyDemoStore({ serviceDate: DAY }), 2, hm("18:00"))).toBeGreaterThan(30);
	});
});

describe("案内の見込み", () => {
	it("前の組が使う卓は、後の組に数えない", () => {
		const base = shopOf([small(emptyDemoStore({ serviceDate: DAY }))[0]!]);
		const { state } = play([wait("a", 2), wait("b", 2)], base, hm("18:00"));
		const queue = queueOf(state);
		expect(queue.map((entry) => entry.ticketNo)).toEqual([1, 2]);
		const waits = estimateWaits(state, queue, hm("18:00"));
		expect(waits.get("a")).toEqual({ kind: "now" });
		const second = waits.get("b")!;
		expect(second.kind).toBe("at");
		expect(second.kind === "at" && second.ms).toBeGreaterThanOrEqual(
			hm("18:00") + usualStayMinutes(base, 2, hm("18:00")) * 60_000,
		);
		// 調べただけで、台帳は変わらない
		expect(Object.keys(state.reservations)).toEqual([]);
	});

	it("入れる卓が無い人数は、見込みなしになる", () => {
		const base = shopOf([small(emptyDemoStore({ serviceDate: DAY }))[0]!]);
		const { state } = play([wait("a", 9)], base, hm("18:00"));
		expect(estimateWaits(state, queueOf(state), hm("18:00")).get("a")).toEqual({ kind: "none" });
	});

	it("キャンセル待ちは、希望の時間帯の中だけを見る", () => {
		const base = emptyDemoStore({ serviceDate: DAY });
		const { state } = play(
			[wait("c", 2, "cancellation", { desiredFromMs: hm("19:00"), desiredToMs: hm("19:30") })],
			base,
			hm("12:00"),
		);
		const slots = openSlots(state, state.waitlist.c!, hm("12:00"));
		expect(slots.length).toBeGreaterThan(0);
		expect(slots.every((slot) => slot.startMs >= hm("19:00") && slot.startMs <= hm("19:30"))).toBe(true);
	});

	it("混んでいる日でも、1 回の計算が 1 秒を超えない", () => {
		const state = createDemoLedger({ serviceDate: DAY, nowMs: hm("19:10") });
		const started = performance.now();
		estimateWaits(state, queueOf(state), hm("19:10"));
		expect(performance.now() - started).toBeLessThan(1_000);
	});
});

describe("#2267 呼び出したお客様への連絡の方法", () => {
	it("連絡先を閲覧する権限が無くても、メールアドレスの登録の有無が分かる", () => {
		const email = "hanako@example.com";
		expect(hasEmailOf({ guestEmail: email }, true)).toBe(true);
		expect(hasEmailOf({ guestEmail: null }, true)).toBe(false);
		expect(hasEmailOf({ guestEmail: null, hasEmail: true }, false)).toBe(true);
		expect(hasEmailOf({ guestEmail: null, hasEmail: false }, false)).toBe(false);
		// 登録の有無を返さない API から届いた場合は、断定しない
		expect(hasEmailOf({ guestEmail: null }, false)).toBeNull();
	});
});
