import type { LedgerState } from "@shared/domain/ledger/types";
import { startTransition, useEffect, useState } from "react";
import { Computer } from "./computer";
import type { TaskArgs, TaskName, TaskResult } from "./tasks";

const open = () => new Worker(new URL("./compute.worker.ts", import.meta.url), { type: "module" });

/**
 * 重い計算の答え。計算している間も画面は止まらず、1 つ前の答えを出し続ける（最初だけ null）。
 * args は useMemo で同じ物を渡すこと。台帳を読み込んでいる間（null）は計算しない。
 */
export function useComputed<N extends TaskName>(
	task: N,
	state: LedgerState | null,
	args: TaskArgs<N>,
): { answer: { state: LedgerState; args: TaskArgs<N>; result: TaskResult<N> } | null; isPending: boolean } {
	const [computer] = useState(() => new Computer(open));
	const [answer, setAnswer] = useState<{ state: LedgerState; args: TaskArgs<N>; result: TaskResult<N> } | null>(null);
	useEffect(() => () => computer.close(), [computer]);
	useEffect(() => {
		if (!state) return;
		let isCurrent = true;
		computer.run(task, state, args, (result) => {
			// 答えが何百行あっても、描いている途中の操作を待たせない
			if (isCurrent) startTransition(() => setAnswer({ state, args, result }));
		});
		return () => {
			isCurrent = false;
		};
	}, [computer, task, state, args]);
	return { answer, isPending: !answer || answer.state !== state || answer.args !== args };
}
