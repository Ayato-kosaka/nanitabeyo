import test from "node:test";
import assert from "node:assert/strict";
import { dueCommands } from "../clock";
import { ON_CONFLICT, type LedgerCommand } from "../commands";
import { decide, type LedgerContext } from "../decide";
import { createDemoLedger } from "../demo";
import { MERGE_CODES, reconcile } from "../merge";
import { applyChange, applyPatch, changeLogOf } from "../patch";
import { proposeSeating } from "../propose";
import { LEDGER_REASON_CODES } from "../reasons";
import { RESERVATION_ACTIONS } from "../../reservationStatus";
import type { LedgerState } from "../types";
import { assertConsistent } from "./fixture";

const MINUTE = 60_000;
const DATE = "2026-12-25";
/** 多く回したいときは FUZZ_SEEDS=300 */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 24);

function randomOf(seed: number) {
	let state = seed;
	const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
	return {
		next,
		int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
		pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
		maybe: <T>(p: number, value: () => T): T | undefined => (next() < p ? value() : undefined),
	};
}
type Random = ReturnType<typeof randomOf>;

/** ありえない組み合わせも混ぜた、でたらめな操作 */
function randomCommand(state: LedgerState, r: Random, n: number, nowMs: number): LedgerCommand {
	const ids = Object.keys(state.reservations);
	const tableIds = Object.keys(state.tables);
	const id = r.pick(ids);
	// 台帳は 1 日ぶん。営業日の終わり（29 時）を越えるものは別の日の台帳の話になる
	const lastMs = Date.parse(`${DATE}T00:00:00+09:00`) + 27 * 60 * MINUTE;
	const startMs = Math.min(nowMs + r.int(-24, 24) * 15 * MINUTE, lastMs);
	const some = () =>
		Array.from({ length: r.int(1, 2) }, () => r.pick(tableIds)).filter((v, i, a) => a.indexOf(v) === i);
	const onConflict = r.maybe(0.6, () => r.pick(ON_CONFLICT));
	const base = r.maybe(0.7, () => ({ lockNo: Math.max(0, state.reservations[id].lockNo - r.int(0, 2)) }));
	const override = r.maybe(0.5, () => "理由");
	const details = { guestName: "客", staffNote: r.maybe(0.5, () => `メモ${n}`) ?? null };
	const courses = r.maybe(0.3, () => [{ courseId: r.pick(Object.keys(state.courses)), quantity: r.int(1, 4) }]);
	const create = {
		id: `new-${n}`,
		code: `N${n}`,
		source: r.pick(["phone", "store_page", "site_controller"] as const),
		startMs,
		partySize: r.int(1, 9),
		details,
		courses,
		tableIds: r.maybe(0.4, some),
		onConflict,
		hold: r.maybe(0.1, () => true),
		isPrivateHire: r.maybe(0.03, () => true),
		override,
	};
	const entry = Object.keys(state.waitlist);
	const choices: (() => LedgerCommand)[] = [
		() => ({ type: "reservation.create", ...create }),
		() => ({
			type: "reservation.update",
			id,
			base,
			override,
			changes: {
				startMs: r.maybe(0.4, () => startMs),
				partySize: r.maybe(0.4, () => r.int(1, 9)),
				staffNote: r.maybe(0.4, () => `変更${n}`),
				allergies: r.maybe(0.2, () => ["えび"]),
				courses,
				durationMinutes: r.maybe(0.2, () => r.int(2, 12) * 15),
			},
		}),
		() => ({
			type: "reservation.action",
			id,
			action: r.pick(RESERVATION_ACTIONS),
			base,
			tableIds: r.maybe(0.2, some),
			onConflict,
			billAmount: r.maybe(0.2, () => r.int(0, 20) * 500),
		}),
		() => ({
			type: "reservation.mark",
			id,
			mark: r.pick(["arrived", "guest_confirmed"] as const),
			isOn: r.next() < 0.5,
			base,
		}),
		() => ({ type: "reservation.extend", id, endMs: startMs, onConflict, base }),
		() => ({
			type: "seating.assign",
			reservationId: id,
			tableIds: some(),
			startMs: r.maybe(0.3, () => startMs),
			onConflict,
			override,
			base,
		}),
		() => ({ type: "seating.swap", reservationIds: [id, r.pick(ids)], onConflict, override }),
		() => ({ type: "seating.unassign", reservationId: id, base }),
		() => ({ type: "seating.lock", reservationId: id, lock: r.pick(["none", "table", "seat_type"] as const), base }),
		() => proposeSeating(state, nowMs).command ?? { type: "seating.apply_plan", moves: [] },
		() => ({
			type: "block.add",
			blocks: [
				{
					id: `block-${n}`,
					tableId: r.maybe(0.95, () => r.pick(tableIds)) ?? null,
					startMs,
					endMs: startMs + 60 * MINUTE,
				},
			],
			onConflict,
		}),
		() => ({ type: "block.remove", ids: [r.pick([...Object.keys(state.blocks), "none"])] }),
		() => ({
			type: "walk_in.seat",
			id: `walk-${n}`,
			code: `W${n}`,
			partySize: r.int(1, 6),
			tableIds: r.maybe(0.5, some),
			onConflict,
			override,
		}),
		() => ({ type: "waitlist.add", entry: { id: `wait-${n}`, kind: "walk_in", partySize: 2, guestName: "待つ人" } }),
		() => ({ type: "waitlist.notify", id: r.pick([...entry, "none"]) }),
		() => ({ type: "waitlist.book", id: r.pick([...entry, "none"]), reservation: create }),
		() => ({ type: "waitlist.close", id: r.pick([...entry, "none"]), status: "left" }),
		() => ({ type: r.pick(["day.freeze", "day.unfreeze", "day.await_confirm", "day.reopen", "day.review"] as const) }),
		() => ({ type: "day.freeze_mode", mode: r.pick(["auto", "manual_confirm"] as const) }),
		() => ({ type: "day.close", leaveSeated: r.next() < 0.3, markNoShow: r.next() < 0.3 }),
		() => ({ type: "reception.pause", untilMs: r.next() < 0.5 ? null : nowMs + 60 * MINUTE }),
		() => ({ type: "inbox.resolve", id: r.pick([...Object.keys(state.inbox), "none"]) }),
	];
	return r.pick(choices)();
}

/** 戻したあとに残っている違い（版と更新の時刻は、戻しても進む） */
function leftover(before: LedgerState, after: LedgerState): string[] {
	const rows: [string, Readonly<Record<string, object | undefined>>, Readonly<Record<string, object | undefined>>][] = [
		["reservations", before.reservations, after.reservations],
		["seats", before.seats, after.seats],
		["courseLines", before.courseLines, after.courseLines],
		["blocks", before.blocks, after.blocks],
		["sections", before.sections, after.sections],
		["settings", { row: before.settings }, { row: after.settings }],
	];
	return rows.flatMap(([name, a, b]) =>
		[...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((id) => {
			if (after.reservations[id]?.status === "deleted" && !before.reservations[id]) return [];
			const [x, y] = [{ ...a[id] } as Record<string, unknown>, { ...b[id] } as Record<string, unknown>];
			return [...new Set([...Object.keys(x), ...Object.keys(y)])]
				.filter((key) => key !== "lockNo" && key !== "updatedMs" && JSON.stringify(x[key]) !== JSON.stringify(y[key]))
				.map((key) => `${name}.${id}.${key}: ${JSON.stringify(x[key])} → ${JSON.stringify(y[key])}`);
		}),
	);
}

test("でたらめな操作を続けても、台帳の辻褄が崩れない・変更の一覧だけで同じ姿になる・元に戻せる", () => {
	const seen = { ok: 0, refused: 0, undone: 0 };
	const codes = new Set<string>();
	for (let seed = 1; seed <= SEEDS; seed++) {
		const r = randomOf(seed * 7919);
		let state = createDemoLedger({ serviceDate: DATE, seed });
		// 別の端末: 変更の一覧だけを受け取って、同じ姿を保つ
		let mirror = state;
		let nowMs = Date.parse(`${DATE}T18:00:00+09:00`);
		let counter = 0;
		for (let n = 0; n < 120; n++) {
			nowMs += r.int(0, 6) * MINUTE;
			const command = randomCommand(state, r, n, nowMs);
			const channel = r.pick(["staff", "staff", "staff", "staff", "web", "media"] as const);
			const ctx: LedgerContext = {
				nowMs,
				occurredMs: nowMs - (r.maybe(0.3, () => r.int(1, 90)) ?? 0) * MINUTE,
				actor: { kind: channel === "staff" ? "staff" : channel === "web" ? "guest" : "media", id: null, name: null },
				channel,
				batchId: `batch-${n}`,
				newId: () => `id-${seed}-${++counter}`,
				isReplay: r.next() < 0.3 && channel === "staff",
			};
			const before = state;
			const result = reconcile(state, command, ctx);
			assert.ok(
				result.code in { ...Object.fromEntries([...MERGE_CODES, ...LEDGER_REASON_CODES].map((c) => [c, 1])) },
				result.code,
			);
			codes.add(`${result.outcome}:${result.code}`);
			if (!result.decision.ok) {
				seen.refused++;
				continue;
			}
			seen.ok++;
			const { patch, events } = result.decision;
			state = result.decision.state;
			assertConsistent(state);
			assert.deepEqual(applyPatch(before, patch), state);
			mirror = applyChange(mirror, patch, n + 1);
			assert.deepEqual({ ...mirror, seq: 0 }, { ...state, seq: 0 });
			assert.equal(patch.length === 0, changeLogOf(before, state, patch).length === 0);

			if (command.type !== "reservation.create" && r.next() < 0.4 && events.length > 0) {
				const undo = decide(
					state,
					{ type: "batch.undo", batchId: ctx.batchId },
					{ ...ctx, channel: "staff", isReplay: false, batchId: "undo", batchEvents: events },
				);
				if (undo.ok) {
					assertConsistent(undo.state);
					assert.deepEqual(leftover(before, undo.state), [], JSON.stringify(command));
					seen.undone++;
				}
			}
		}
		for (const { command, dueMs } of dueCommands(state, nowMs)) {
			const result = decide(state, command, {
				nowMs,
				occurredMs: dueMs,
				actor: { kind: "system", id: null, name: null },
				channel: "staff",
				batchId: "clock",
				newId: () => `id-${seed}-${++counter}`,
			});
			if (result.ok) assertConsistent((state = result.state));
		}
	}
	if (process.env.FUZZ_SEEDS) console.log(seen, [...codes].sort().join(" "));
	// 通った・断った・戻せたが、どれも十分に起きている（片方だけになっていたら、この検査は何も見ていない）
	assert.ok(seen.ok > 1200 && seen.refused > 300 && seen.undone > 150, JSON.stringify(seen));
	assert.ok(codes.size > 25, [...codes].join(" "));
});
