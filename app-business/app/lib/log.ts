import { apiFetch } from "./api";
import { env } from "./env";

/**
 * #2197 画面の記録。
 *
 * 【設計】客の氏名・電話・メール・アレルギー・メモを外へ出さない。«気をつける» では必ず漏れるので、
 * 送ってよい項目を型で決め、値も «決まった形の印» だけに絞る。自由文を送る口は作らない。
 */
export type LogFields = {
	store_id?: string;
	reservation_id?: string;
	/** 英数字の印（"moved" "table_taken" など）。日本語は落ちる */
	kind?: string;
	code?: string | null;
	status?: number;
	count?: number;
	duration_ms?: number;
};
export type LogLevel = "log" | "warn" | "error";

const TOKEN = /^[A-Za-z0-9_.:/-]{1,120}$/;
const LONG_DIGITS = /\d{7,}/;

export function sanitizeFields(fields: LogFields): Record<string, string | number> {
	const safe: Record<string, string | number> = {};
	for (const [key, value] of Object.entries(fields)) {
		if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
		// UUID は通す。電話番号のような長い数字の並びは印として送らせない
		else if (typeof value === "string" && TOKEN.test(value) && (key.endsWith("_id") || !LONG_DIGITS.test(value))) {
			safe[key] = value;
		}
	}
	return safe;
}

/** /app/<店の ID>/guests/<客の ID> のような道は、ID を伏せて画面の種類だけにする */
export const maskPath = (path: string) =>
	path.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "/:id").replace(/\/(m|pay|invite|r)\/[^/]+/g, "/$1/:key");

type Entry = {
	event_name: string;
	path_name: string;
	error_level: LogLevel;
	payload: Record<string, string | number>;
	created_at: string;
	created_app_version: string;
	created_commit_id: string;
};
const queue: Entry[] = [];
const MAX_QUEUE = 100;
let timer: ReturnType<typeof setTimeout> | null = null;

async function flush(): Promise<void> {
	timer = null;
	if (queue.length === 0 || !navigator.onLine) return;
	const logs = queue.splice(0, 50);
	try {
		await apiFetch("/v1/logs/frontend/batch", { method: "POST", body: { logs }, timeoutMs: 10_000 });
	} catch {
		// 記録のために画面を止めない。取りこぼしは諦める
	}
}

export function log(event: string, fields: LogFields = {}, level: LogLevel = "log"): void {
	if (typeof location === "undefined" || location.pathname.startsWith("/app/demo")) return;
	if (queue.length >= MAX_QUEUE) queue.shift();
	queue.push({
		event_name: `business.${event}`,
		path_name: maskPath(location.pathname),
		error_level: level,
		payload: { app: "business", ...sanitizeFields(fields) },
		created_at: new Date().toISOString(),
		created_app_version: env.version,
		created_commit_id: env.commit,
	});
	timer ??= setTimeout(() => void flush(), 5_000);
}

/** 例外は «種類» と «どのファイルの何行目か» だけを送る。message には客の値が混ざることがある */
export function logException(error: unknown, where: string): void {
	const name = error instanceof Error ? error.name : "NonError";
	const frame = error instanceof Error ? /([\w.-]+\.js):(\d+):(\d+)/.exec(error.stack ?? "") : null;
	log("exception", { kind: `${where}:${name}`, code: frame ? `${frame[1]}:${frame[2]}:${frame[3]}` : null }, "error");
}

export function watchExceptions(): () => void {
	const onError = (event: ErrorEvent) => logException(event.error, "window");
	const onRejection = (event: PromiseRejectionEvent) => logException(event.reason, "promise");
	addEventListener("error", onError);
	addEventListener("unhandledrejection", onRejection);
	return () => {
		removeEventListener("error", onError);
		removeEventListener("unhandledrejection", onRejection);
	};
}
