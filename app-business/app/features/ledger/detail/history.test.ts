import { expect, it } from "vitest";
import type { LedgerEvent } from "@shared/domain/ledger/types";
import { hm, phone, play } from "../testing";
import { canUndo, entriesOf, linesOf } from "./history";

const asItems = (events: readonly LedgerEvent[]) =>
	events.map((event, index) => ({ ...event, id: String(index), deviceName: null, recordedMs: event.occurredMs }));

it("別の日へ移した記録には、時刻が同じでも日が出る", () => {
	const { state } = play([phone("a", "19:00")]);
	const from = hm("19:00");
	const [line] = linesOf({ startMs: { from, to: from + 3 * 86_400_000 } }, state);
	expect(line).toEqual({ label: "fieldStart", from: "12/24（木） 19:00", to: "12/27（日） 19:00" });
});

it("1 回の操作は 1 行にまとまり、時刻をずらしただけなら終わりの時刻は言わない", () => {
	const made = play([phone("a", "19:00")]);
	const { state, events } = play(
		[{ type: "reservation.update", id: "a", changes: { startMs: hm("19:30"), partySize: 4, allergies: ["かに"] } }],
		made.state,
	);
	const entries = entriesOf(asItems(events.filter((event) => event.entityId === "a")), state);
	expect(entries).toHaveLength(1);
	const lines = Object.fromEntries(entries[0]!.lines.map((line) => [line.label, [line.from, line.to]]));
	expect(lines.fieldStart).toEqual(["19:00", "19:30"]);
	expect(lines.fieldParty).toEqual(["2", "4"]);
	expect(lines.fieldAllergy).toEqual(["", "かに"]);
	expect(canUndo(entries[0]!)).toBe(true);
	// 入れた操作は «取り消す» で戻す。ここから消すと、履歴ごと無くなったように見える
	const [created] = entriesOf(asItems(made.events.filter((event) => event.entityId === "a")), made.state);
	expect(canUndo(created!)).toBe(false);
});

it("表示する項目の無い自動処理は、変更履歴に出さない", () => {
	const { state, events } = play([phone("a", "19:00")]);
	const [created] = asItems(events.filter((event) => event.entityId === "a"));
	const linked = {
		...created!,
		id: "linked",
		batchId: "linked",
		kind: "changed" as const,
		actor: { kind: "system" as const, id: null, name: "guest_link" },
		changes: { guestId: { from: null, to: "guest" } },
	};
	expect(entriesOf([linked, created!], state).map((entry) => entry.batchId)).toEqual([created!.batchId]);
	const moved = { ...linked, changes: { partySize: { from: 2, to: 3 } } };
	expect(entriesOf([moved, created!], state)).toHaveLength(2);
});
