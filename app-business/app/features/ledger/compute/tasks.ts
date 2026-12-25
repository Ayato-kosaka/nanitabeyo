import { planMoveMany } from "@shared/domain/ledger/bulk";
import { slotsOf } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { availabilityGrid } from "../availability/grid";
import { offerOf, offersOf, waitsOf } from "../waitlist/estimate";
import { seatNowPlan } from "../walkin/seatNow";

/** 台帳から計算するだけで、画面にも通信にも触れない処理。別のスレッドでも同じ答えになる */
export const TASKS = {
	availability: availabilityGrid,
	moveMany: planMoveMany,
	slots: slotsOf,
	seatNow: seatNowPlan,
	waits: waitsOf,
	offers: offersOf,
	offer: offerOf,
};
export type TaskName = keyof typeof TASKS;
type Rest<T> = T extends (state: LedgerState, ...rest: infer R) => unknown ? R : never;
export type TaskArgs<N extends TaskName> = Rest<(typeof TASKS)[N]>;
export type TaskResult<N extends TaskName> = ReturnType<(typeof TASKS)[N]>;

export type Request = {
	id: number;
	task: TaskName;
	args: readonly unknown[];
	/** 前回と同じ台帳なら省く。大きい店舗では、渡すこと自体に時間がかかる */
	state?: LedgerState;
};
export type Response = { id: number } & ({ ok: true; result: unknown } | { ok: false });

export function runTask<N extends TaskName>(task: N, state: LedgerState, args: TaskArgs<N>): TaskResult<N> {
	const run = TASKS[task] as unknown as (state: LedgerState, ...args: unknown[]) => TaskResult<N>;
	return run(state, ...args);
}
