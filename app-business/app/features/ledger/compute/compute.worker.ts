import type { LedgerState } from "@shared/domain/ledger/types";
import { runTask, type Request, type Response } from "./tasks";

let state: LedgerState | null = null;

self.addEventListener("message", ({ data }: MessageEvent<Request>) => {
	if (data.state) state = data.state;
	let response: Response;
	try {
		response = { id: data.id, ok: true, result: runTask(data.task, state!, data.args as never) };
	} catch {
		// 理由は送らない。呼んだ側が同じ計算をやり直すので、本当の誤りならそこで例外になる
		response = { id: data.id, ok: false };
	}
	self.postMessage(response);
});
