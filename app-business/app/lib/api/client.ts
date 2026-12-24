import type { BusinessPermission } from "@shared/domain/permissions";
import { env } from "../env";
import { ApiError, isRevokedCode, kindFromStatus } from "./errors";

/**
 * #2197 API を呼ぶ唯一の口。
 *
 * 【設計】
 * - 再試行まで含めて 30 秒で打ち切る（試行ごとに数え直さない）
 * - 401 は鍵を 1 回だけ更新して送り直す。認証の段で断られた応答なので POST も二重にならない
 * - 届いたか分からない失敗を自動で送り直すのは GET だけ。書き込みの送り直しは、冪等キーを持つ
 *   app/offline の列だけが行う
 */
const TIMEOUT_MS = 30_000;
const MAX_RETRY_AFTER_MS = 5_000;
const SECOND_FACTOR_STEPS: Readonly<Record<string, "verify" | "setup">> = {
	SECOND_FACTOR_REQUIRED: "verify",
	SECOND_FACTOR_SETUP_REQUIRED: "setup",
};

/** `authorization` と、共用端末なら操作者の鍵 `x-staff-session` */
export type AuthHeaders = Readonly<Record<string, string>>;
export type AuthHooks = {
	/** 入っていなければ null */
	getHeaders: () => Promise<AuthHeaders | null>;
	/** 新しい鍵に替えたヘッダ。ログインし直しが要るなら null。通信できないだけなら例外を投げる */
	refreshHeaders: () => Promise<AuthHeaders | null>;
	/** 401 で断られた。code は BUSINESS_SESSION_EXPIRED / BUSINESS_SESSION_REVOKED / DEVICE_REVOKED / STAFF_PIN_REQUIRED など */
	onUnauthorized: (code: string | null) => void;
	/** 6 桁を聞く窓を出す。通ったら true */
	onSecondFactor: (step: "verify" | "setup") => Promise<boolean>;
	/** 共用端末で «店長が 1 回だけ» 許す窓を出す。返る鍵は、同じ中身の要求にしか効かない。やめたら null */
	onStepUp: (request: StepUpRequest) => Promise<string | null>;
};
export type StepUpRequest = { permission: BusinessPermission; method: string; path: string; body: unknown };

const noAuth: AuthHooks = {
	getHeaders: async () => null,
	refreshHeaders: async () => null,
	onUnauthorized: () => {},
	onSecondFactor: async () => false,
	onStepUp: async () => null,
};
let auth: AuthHooks = noAuth;
export function connectAuth(hooks: AuthHooks): () => void {
	auth = hooks;
	return () => {
		if (auth === hooks) auth = noAuth;
	};
}

export type ApiRequest = {
	method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
	query?: Record<string, string | number | boolean | null | undefined>;
	body?: unknown;
	headers?: Record<string, string>;
	signal?: AbortSignal;
	timeoutMs?: number;
	/** 客が開くページのように、ログインなしで呼ぶ口 */
	isPublic?: boolean;
	/** 返事の形を確かめる（shared/contracts の zod）。通らなければ code: RESPONSE_SHAPE で落とす */
	parse?: (data: unknown) => unknown;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function withQuery(path: string, query: ApiRequest["query"]): string {
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(query ?? {})) {
		if (value !== null && value !== undefined) params.set(key, String(value));
	}
	return params.size > 0 ? `${path}?${params}` : path;
}

type ErrorBody = { code?: string; errorCode?: string; message?: string; details?: unknown };

async function toApiError(response: Response): Promise<ApiError> {
	let body: ErrorBody = {};
	try {
		body = (await response.json()) as ErrorBody;
	} catch {
		// 中継の途中で落ちると JSON でない本文が返る
	}
	const code = body.errorCode ?? body.code ?? null;
	return new ApiError({
		kind: kindFromStatus(response.status, code),
		status: response.status,
		code,
		message: typeof body.message === "string" ? body.message : undefined,
		details: body.details,
		requestId: response.headers.get("x-request-id"),
	});
}

/** 既存の API は `{ success, data }` で包む。包まれていない返事もそのまま受ける */
function unwrap(json: unknown): unknown {
	if (json !== null && typeof json === "object" && "success" in json && "data" in json) return json.data;
	return json;
}

export async function apiFetch<T>(path: string, request: ApiRequest = {}): Promise<T> {
	const method = request.method ?? "GET";
	const controller = new AbortController();
	let endedBy: "timeout" | "caller" | null = null;
	const startTimer = () =>
		setTimeout(() => {
			endedBy = "timeout";
			controller.abort();
		}, request.timeoutMs ?? TIMEOUT_MS);
	let timer = startTimer();
	const onCallerAbort = () => {
		endedBy = "caller";
		controller.abort();
	};
	if (request.signal?.aborted) onCallerAbort();
	else request.signal?.addEventListener("abort", onCallerAbort, { once: true });

	const fullPath = withQuery(path, request.query);
	// 写真はそのまま送る（content-type は Blob が持っている）
	const isForm = request.body instanceof FormData || request.body instanceof Blob;
	const send = async (authHeaders: AuthHeaders | null) =>
		fetch(`${env.apiBaseUrl}${fullPath}`, {
			method,
			signal: controller.signal,
			credentials: "omit",
			headers: {
				accept: "application/json",
				...(request.body !== undefined && !isForm ? { "content-type": "application/json" } : {}),
				// 一般向けの最低版の判定に使われる x-app-version は送らない（版の系列が違い、426 で止まる）
				"x-business-app-version": env.version,
				...authHeaders,
				...request.headers,
			},
			body:
				request.body === undefined
					? undefined
					: isForm
						? (request.body as FormData | Blob)
						: JSON.stringify(request.body),
		});

	try {
		let headers = request.isPublic ? null : await auth.getHeaders();
		if (!request.isPublic && headers === null) {
			throw new ApiError({ kind: "session_expired", code: "UNAUTHENTICATED" });
		}
		let hasAskedSecondFactor = false;
		let hasAskedManager = false;
		for (let attempt = 0; ; attempt++) {
			let response: Response;
			try {
				response = await send(headers);
			} catch (error) {
				if (endedBy === "caller") throw new ApiError({ kind: "aborted" });
				if (endedBy === "timeout") throw new ApiError({ kind: "timeout" });
				if (method === "GET" && attempt === 0 && navigator.onLine) {
					await wait(500);
					continue;
				}
				throw new ApiError({
					kind: navigator.onLine ? "server" : "offline",
					code: "NETWORK",
					message: error instanceof Error ? error.name : undefined,
				});
			}
			const isRevoked = response.status === 401 && isRevokedCode((await toApiError(response.clone())).code);
			if (response.status === 401 && attempt === 0 && !request.isPublic && !isRevoked) {
				// 通信できずに更新が失敗したときは «ログイン切れ» ではない。例外のまま上へ渡す
				const refreshed = await auth.refreshHeaders();
				if (refreshed) {
					headers = refreshed;
					continue;
				}
			}
			if (response.status === 503 && method === "GET" && attempt === 0) {
				const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
				await wait(Number.isFinite(seconds) ? Math.min(Math.max(seconds * 1000, 0), MAX_RETRY_AFTER_MS) : 500);
				continue;
			}
			if (!response.ok) {
				const error = await toApiError(response);
				if (error.kind === "session_expired" && !request.isPublic) auth.onUnauthorized(error.code);
				const step = SECOND_FACTOR_STEPS[error.code ?? ""];
				if (step && !request.isPublic && !hasAskedSecondFactor) {
					// 断られただけで何も書かれていないので、通ったら POST も送り直してよい。打っている間は時間を数えない
					hasAskedSecondFactor = true;
					clearTimeout(timer);
					const isPassed = await auth.onSecondFactor(step);
					timer = startTimer();
					if (isPassed) {
						headers = await auth.getHeaders();
						continue;
					}
				}
				const permission = (error.details as { permission?: BusinessPermission } | null)?.permission;
				if (error.code === "STEP_UP_REQUIRED" && permission && !isForm && !hasAskedManager) {
					hasAskedManager = true;
					clearTimeout(timer);
					const token = await auth.onStepUp({ permission, method, path: fullPath, body: request.body });
					timer = startTimer();
					if (token) {
						headers = { ...headers, "x-step-up": token };
						continue;
					}
				}
				throw error;
			}
			if (response.status === 204) return undefined as T;
			const data = unwrap(await response.json());
			if (!request.parse) return data as T;
			try {
				return request.parse(data) as T;
			} catch {
				// 中身は例外に載せない（客の氏名が記録に残る）
				throw new ApiError({ kind: "server", status: response.status, code: "RESPONSE_SHAPE" });
			}
		}
	} finally {
		clearTimeout(timer);
		request.signal?.removeEventListener("abort", onCallerAbort);
	}
}

/** 店向けの口。`/v1/business/stores/:storeId` までを補う */
export const storePath = (storeId: string, rest = "") => `${storeApiBase}/${encodeURIComponent(storeId)}${rest}`;
let storeApiBase = "/v1/business/stores";
/** POS の画面の中（/embed）では、同じ部品が POS 連携用の API を呼ぶ */
export const setStoreApiBase = (base: string): void => void (storeApiBase = base);
