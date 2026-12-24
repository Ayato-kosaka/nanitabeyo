/**
 * #2197 通信の失敗の種類。画面は status ではなく kind で分ける。
 *
 * 【設計】«つながっていない» と «ログインが切れた» を必ず分ける。切断中に鍵の更新が失敗しても
 * ログアウトさせない（営業中に回線が落ちただけで台帳が見えなくなる）。
 */
export type ApiErrorKind =
	/** 店の回線が切れている */
	| "offline"
	/** 返事が時間内に来ない */
	| "timeout"
	/** 回線は生きているのに API に届かない・5xx。店の回線のせいにしない */
	| "server"
	| "maintenance"
	| "upgrade_required"
	| "rate_limited"
	/** ログインし直しが要る。溜めた操作は消さない */
	| "session_expired"
	| "forbidden"
	| "not_found"
	| "conflict"
	| "invalid"
	| "aborted"
	| "unknown";

export class ApiError extends Error {
	readonly kind: ApiErrorKind;
	readonly status: number;
	/** shared/contracts の errors の code。画面は文をこれで選ぶ */
	readonly code: string | null;
	readonly details: unknown;
	readonly requestId: string | null;

	constructor(input: {
		kind: ApiErrorKind;
		status?: number;
		code?: string | null;
		message?: string;
		details?: unknown;
		requestId?: string | null;
	}) {
		super(input.message ?? input.code ?? input.kind);
		this.name = "ApiError";
		this.kind = input.kind;
		this.status = input.status ?? 0;
		this.code = input.code ?? null;
		this.details = input.details;
		this.requestId = input.requestId ?? null;
	}

	/** 同じものをもう一度送れば通るかもしれないか。溜めた操作を «消す / 残す» の判断に使う */
	get isRetryable(): boolean {
		return (
			this.kind === "offline" ||
			this.kind === "timeout" ||
			this.kind === "server" ||
			this.kind === "maintenance" ||
			this.kind === "rate_limited" ||
			this.kind === "session_expired"
		);
	}
}

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError;

export function kindFromStatus(status: number, code: string | null): ApiErrorKind {
	// 503 だけでメンテナンスと名乗らない。過負荷でも同じ番号が返る
	if (status === 503 && code === "SERVICE_MAINTENANCE") return "maintenance";
	if (status === 401) return "session_expired";
	if (status === 403) return "forbidden";
	if (status === 404) return "not_found";
	if (status === 408) return "timeout";
	if (status === 409) return "conflict";
	if (status === 426) return "upgrade_required";
	if (status === 429) return "rate_limited";
	if (status === 400 || status === 422) return "invalid";
	if (status >= 500) return "server";
	return "unknown";
}

/** 管理者か本人が止めた鍵。替えても通らないので、更新を試さずに端末の控えを消す */
export const isRevokedCode = (code: string | null): boolean =>
	code === "BUSINESS_SESSION_REVOKED" || code === "DEVICE_REVOKED";
