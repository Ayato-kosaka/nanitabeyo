import type { LedgerState } from "@shared/domain/ledger/types";
import { runTask, type Request, type Response, type TaskArgs, type TaskName, type TaskResult } from "./tasks";

type Job = { task: TaskName; state: LedgerState; args: readonly unknown[]; done: (result: unknown) => void };
export type Port = Pick<Worker, "postMessage" | "terminate" | "onmessage" | "onerror">;

/**
 * 計算を 1 つずつ別のスレッドに渡す。計算中に条件が変わったら、待っている分は最後の 1 つだけを残す
 * （人数を続けて増やしたとき、途中の人数の答えは誰も見ない）。
 */
export class Computer {
	private port: Port | null = null;
	private isBroken = false;
	private sent: LedgerState | null = null;
	private running: (Job & { id: number }) | null = null;
	private waiting: Job | null = null;
	private lastId = 0;

	constructor(private readonly open: () => Port) {}

	run<N extends TaskName>(task: N, state: LedgerState, args: TaskArgs<N>, done: (result: TaskResult<N>) => void): void {
		this.waiting = { task, state, args, done: done as Job["done"] };
		this.next();
	}

	close(): void {
		this.port?.terminate();
		this.port = this.running = this.waiting = this.sent = null;
	}

	private next(): void {
		if (this.running || !this.waiting) return;
		const job = this.waiting;
		this.waiting = null;
		const port = this.connect();
		if (!port) return runHere(job);
		this.running = { ...job, id: ++this.lastId };
		const request: Request = { id: this.running.id, task: job.task, args: job.args };
		if (job.state !== this.sent) request.state = job.state;
		this.sent = job.state;
		port.postMessage(request);
	}

	private connect(): Port | null {
		if (this.port || this.isBroken) return this.port;
		try {
			const port = this.open();
			port.onmessage = ({ data }: MessageEvent<Response>) => {
				const job = this.running;
				if (job?.id !== data.id) return;
				this.running = null;
				if (data.ok) job.done(data.result);
				else runHere(job);
				this.next();
			};
			// 切断中で読み込めない・古い端末で使えないときは、画面側で計算する
			port.onerror = () => {
				const job = this.waiting ?? this.running;
				this.isBroken = true;
				this.close();
				if (job) runHere(job);
			};
			this.port = port;
		} catch {
			this.isBroken = true;
		}
		return this.port;
	}
}

/** 呼び出しの途中で答えを返さない。押した直後の描画を先に済ませる */
const runHere = (job: Job) => {
	setTimeout(() => job.done(runTask(job.task, job.state, job.args as never)), 0);
};
