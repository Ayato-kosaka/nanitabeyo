import type { ImportSheet } from "./tasks";

type Name = "open" | "check";
export type SheetRequest = {
	[N in Name]: { id: number; name: N; args: Parameters<ImportSheet[N]> };
}[Name];
export type SheetAnswer = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

/** 読み取りを画面と別の所で行う。ファイルの中身は、店舗が「確認へ進む」を押すまで端末から出ない */
export class ImportReader {
	private readonly worker = new Worker(new URL("./import.worker.ts", import.meta.url), { type: "module" });
	private readonly waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
	private lastId = 0;

	constructor() {
		this.worker.addEventListener("message", ({ data }: MessageEvent<SheetAnswer>) => {
			const waiter = this.waiting.get(data.id);
			this.waiting.delete(data.id);
			if (data.ok) waiter?.resolve(data.result as never);
			else waiter?.reject(new Error(data.error));
		});
		this.worker.addEventListener("error", () => {
			for (const { reject } of this.waiting.values()) reject(new Error("IMPORT_WORKER_FAILED"));
			this.waiting.clear();
		});
	}

	run<N extends Name>(name: N, ...args: Parameters<ImportSheet[N]>): Promise<ReturnType<ImportSheet[N]>> {
		this.lastId += 1;
		const request = { id: this.lastId, name, args };
		return new Promise((resolve, reject) => {
			this.waiting.set(request.id, { resolve, reject });
			this.worker.postMessage(request);
		});
	}
	close(): void {
		this.worker.terminate();
		this.waiting.clear();
	}
}
