import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch, connectAuth, isApiError, type AuthHooks } from ".";

const reply = (status: number, body: unknown = { success: true, data: { ok: 1 } }, headers: HeadersInit = {}) =>
	new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
const refused = (status: number, code: string, details?: unknown) =>
	reply(status, { success: false, data: null, code, details });

const fetchMock = vi.fn<typeof fetch>();
let isOnline = true;
let disconnect = () => {};
const hooks = {
	getHeaders: vi.fn<AuthHooks["getHeaders"]>(),
	refreshHeaders: vi.fn<AuthHooks["refreshHeaders"]>(),
	onUnauthorized: vi.fn<AuthHooks["onUnauthorized"]>(),
	onSecondFactor: vi.fn<AuthHooks["onSecondFactor"]>(),
	onStepUp: vi.fn<AuthHooks["onStepUp"]>(),
};
const sentHeaders = (call: number) => fetchMock.mock.calls[call]![1]!.headers as Record<string, string>;
const failure = async (work: Promise<unknown>) => {
	const error = await work.then(
		() => null,
		(thrown: unknown) => thrown,
	);
	if (!isApiError(error)) throw new Error("ApiError で断られるはず");
	return error;
};

beforeEach(() => {
	isOnline = true;
	vi.spyOn(navigator, "onLine", "get").mockImplementation(() => isOnline);
	vi.stubGlobal("fetch", fetchMock);
	fetchMock.mockReset();
	for (const hook of Object.values(hooks)) hook.mockReset();
	hooks.getHeaders.mockResolvedValue({ authorization: "Bearer one" });
	hooks.refreshHeaders.mockResolvedValue(null);
	hooks.onSecondFactor.mockResolvedValue(false);
	hooks.onStepUp.mockResolvedValue(null);
	disconnect = connectAuth(hooks);
});
afterEach(() => {
	disconnect();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("つながっていない と ログインが切れた を取り違えない", () => {
	it("回線が切れていれば offline。ログアウト扱いにしない", async () => {
		isOnline = false;
		fetchMock.mockRejectedValue(new TypeError("failed"));
		expect((await failure(apiFetch("/v1/business/me"))).kind).toBe("offline");
		expect(hooks.onUnauthorized).not.toHaveBeenCalled();
	});
	it("回線は生きているのに届かなければ server。店の回線のせいにしない", async () => {
		fetchMock.mockRejectedValue(new TypeError("failed"));
		expect((await failure(apiFetch("/v1/x", { method: "POST" }))).kind).toBe("server");
	});
	it("鍵の更新が通信の失敗で終わったら、ログイン切れにしない", async () => {
		fetchMock.mockResolvedValue(refused(401, "UNAUTHENTICATED"));
		const { ApiError } = await import("./errors");
		hooks.refreshHeaders.mockRejectedValue(new ApiError({ kind: "offline", code: "AUTH_NETWORK" }));
		expect((await failure(apiFetch("/v1/x"))).kind).toBe("offline");
		expect(hooks.onUnauthorized).not.toHaveBeenCalled();
	});
	it("止められた鍵は、認証の相手に届かなくても、更新を試さずにすぐ知らせる", async () => {
		const { ApiError } = await import("./errors");
		hooks.refreshHeaders.mockRejectedValue(new ApiError({ kind: "offline", code: "AUTH_NETWORK" }));
		for (const code of ["BUSINESS_SESSION_REVOKED", "DEVICE_REVOKED"]) {
			fetchMock.mockResolvedValue(refused(401, code));
			expect((await failure(apiFetch("/v1/x"))).code).toBe(code);
			expect(hooks.onUnauthorized).toHaveBeenLastCalledWith(code);
		}
		expect(hooks.refreshHeaders).not.toHaveBeenCalled();
	});
	it("更新できない 401 だけがログイン切れになり、code を渡す", async () => {
		fetchMock.mockResolvedValue(refused(401, "STAFF_PIN_REQUIRED"));
		expect((await failure(apiFetch("/v1/x"))).kind).toBe("session_expired");
		expect(hooks.onUnauthorized).toHaveBeenCalledWith("STAFF_PIN_REQUIRED");
	});
	it("期限切れの鍵は 1 回だけ替えて送り直す", async () => {
		hooks.refreshHeaders.mockResolvedValue({ authorization: "Bearer two" });
		fetchMock.mockResolvedValueOnce(refused(401, "UNAUTHENTICATED")).mockResolvedValueOnce(reply(200));
		await expect(apiFetch("/v1/x", { method: "POST", body: {} })).resolves.toEqual({ ok: 1 });
		expect(sentHeaders(1).authorization).toBe("Bearer two");
	});
});

describe("送り直し", () => {
	it("届いたか分からない書き込みは、勝手に送り直さない", async () => {
		fetchMock.mockRejectedValue(new TypeError("failed"));
		await failure(apiFetch("/v1/x", { method: "POST", body: {} }));
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
	it("読むだけなら 1 回だけ送り直す", async () => {
		fetchMock.mockRejectedValueOnce(new TypeError("failed")).mockResolvedValueOnce(reply(200));
		await expect(apiFetch("/v1/x")).resolves.toEqual({ ok: 1 });
	});
	it("503 だけではメンテナンスと名乗らない", async () => {
		fetchMock.mockImplementation(async () => refused(503, "SERVICE_UNAVAILABLE"));
		expect((await failure(apiFetch("/v1/x", { method: "POST" }))).kind).toBe("server");
		fetchMock.mockImplementation(async () => refused(503, "SERVICE_MAINTENANCE"));
		expect((await failure(apiFetch("/v1/x", { method: "POST" }))).kind).toBe("maintenance");
	});
	it("返事が来なければ、時間で打ち切る", async () => {
		vi.useFakeTimers();
		fetchMock.mockImplementation(
			(_url, init) =>
				new Promise((_resolve, reject) => {
					init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
				}),
		);
		const work = failure(apiFetch("/v1/x", { timeoutMs: 1_000 }));
		await vi.advanceTimersByTimeAsync(1_100);
		expect((await work).kind).toBe("timeout");
	});
});

describe("二段階の確認", () => {
	it("断られたら 6 桁を聞き、通ったら同じ操作を送り直す", async () => {
		hooks.onSecondFactor.mockResolvedValue(true);
		fetchMock.mockResolvedValueOnce(refused(403, "SECOND_FACTOR_REQUIRED")).mockResolvedValueOnce(reply(200));
		await expect(apiFetch("/v1/x", { method: "POST", body: { a: 1 } })).resolves.toEqual({ ok: 1 });
		expect(hooks.onSecondFactor).toHaveBeenCalledWith("verify");
		expect(fetchMock.mock.calls[1]![1]!.body).toBe(JSON.stringify({ a: 1 }));
	});
	it("やめたら断られたまま返し、続けて聞かない", async () => {
		fetchMock.mockImplementation(async () => refused(403, "SECOND_FACTOR_SETUP_REQUIRED"));
		const error = await failure(apiFetch("/v1/x", { method: "POST" }));
		expect(error).toMatchObject({ kind: "forbidden", code: "SECOND_FACTOR_SETUP_REQUIRED" });
		expect(hooks.onSecondFactor).toHaveBeenCalledTimes(1);
	});
	it("打っている間は、時間切れにしない", async () => {
		vi.useFakeTimers();
		hooks.onSecondFactor.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(true), 60_000)));
		fetchMock.mockResolvedValueOnce(refused(403, "SECOND_FACTOR_REQUIRED")).mockResolvedValueOnce(reply(200));
		const work = apiFetch("/v1/x", { method: "POST", timeoutMs: 1_000 });
		await vi.advanceTimersByTimeAsync(60_100);
		await expect(work).resolves.toEqual({ ok: 1 });
	});
});

describe("店長の «この 1 回だけ»", () => {
	const needsManager = () => refused(403, "STEP_UP_REQUIRED", { permission: "guest:block" });
	it("許しを取り、同じ中身に鍵を付けて送り直す", async () => {
		hooks.onStepUp.mockResolvedValue("key-1");
		fetchMock.mockResolvedValueOnce(needsManager()).mockResolvedValueOnce(reply(200));
		await expect(apiFetch("/v1/x", { method: "POST", query: { a: "店" }, body: { b: 1 } })).resolves.toEqual({ ok: 1 });
		// サーバーは送られてきた綴りのまま比べる
		const path = `/v1/x?a=${encodeURIComponent("店")}`;
		expect(hooks.onStepUp).toHaveBeenCalledWith({ permission: "guest:block", method: "POST", path, body: { b: 1 } });
		expect(new Headers(fetchMock.mock.calls[1]![1]!.headers).get("x-step-up")).toBe("key-1");
	});
	it("やめたら送り直さない。1 つの要求で二度は聞かない", async () => {
		fetchMock.mockImplementation(async () => needsManager());
		expect((await failure(apiFetch("/v1/x", { method: "POST" }))).code).toBe("STEP_UP_REQUIRED");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		hooks.onStepUp.mockClear().mockResolvedValue("key-1");
		await failure(apiFetch("/v1/x", { method: "POST" }));
		expect(hooks.onStepUp).toHaveBeenCalledTimes(1);
	});
});

describe("返事と記録", () => {
	it("断られた理由の中身（残りの回数など）を画面へ渡す", async () => {
		fetchMock.mockResolvedValue(refused(422, "STAFF_PIN_WRONG", { remaining: 2 }));
		expect(await failure(apiFetch("/v1/x", { method: "POST" }))).toMatchObject({
			code: "STAFF_PIN_WRONG",
			details: { remaining: 2 },
		});
	});
	it("形の合わない返事は、中身を例外に載せずに落とす", async () => {
		fetchMock.mockResolvedValue(reply(200, { success: true, data: { guestName: "弓削 沙織" } }));
		const error = await failure(
			apiFetch("/v1/x", {
				parse: () => {
					throw new Error("弓削 沙織");
				},
			}),
		);
		expect(error.code).toBe("RESPONSE_SHAPE");
		expect(JSON.stringify({ ...error, message: error.message })).not.toContain("弓削");
	});
	it("客が開くページの口には、店の人の鍵を付けない", async () => {
		fetchMock.mockResolvedValue(reply(200));
		await apiFetch("/v1/guest/x", { isPublic: true });
		expect(hooks.getHeaders).not.toHaveBeenCalled();
		expect(sentHeaders(0).authorization).toBeUndefined();
	});
});
