import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { decide } from "@shared/domain/ledger/decide";
import { emptyDemoStore } from "@shared/domain/ledger/demo";
import type { LedgerEvent, LedgerState } from "@shared/domain/ledger/types";
import { toInstant } from "@shared/domain/serviceDate";

/** 試験だけで使う。予約の無い練習用の店に、店の人の操作を順に当てる */
export const DAY = "2026-12-24";
export const hm = (text: string): number => {
	const [hour, minute] = text.split(":").map(Number);
	return toInstant(DAY, hour! * 60 + minute!, "Asia/Tokyo").getTime();
};
export const tableId = (state: LedgerState, name: string) =>
	Object.values(state.tables).find((table) => table.name === name)!.id;

export function play(
	commands: readonly LedgerCommand[],
	from: LedgerState = emptyDemoStore({ serviceDate: DAY }),
	nowMs = hm("12:00"),
): { state: LedgerState; events: LedgerEvent[] } {
	let state = from;
	const events: LedgerEvent[] = [];
	for (const [index, command] of commands.entries()) {
		const result = decide(state, command, {
			nowMs,
			actor: { kind: "staff", id: null, name: "田中" },
			channel: "staff",
			batchId: `batch-${events.length}-${index}`,
			newId: () => crypto.randomUUID(),
		});
		if (!result.ok) throw new Error(`${command.type}: ${result.reason.code}`);
		state = result.state;
		events.push(...result.events);
	}
	return { state, events };
}

export const phone = (id: string, time: string, partySize = 2, details: object = {}): LedgerCommand => ({
	type: "reservation.create",
	id,
	code: id,
	source: "phone",
	startMs: hm(time),
	partySize,
	details: { guestName: id, ...details },
});
