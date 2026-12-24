const TIMEOUT_MS = 10_000;

/** 台帳の API を呼ぶ。失敗しても例外にせず、番号で返す（0 はつながらない） */
export class LedgerClient {
	constructor(faults) {
		this.faults = faults;
		this.settings = { apiUrl: "", key: "" };
	}
	get isReady() {
		return Boolean(this.settings.apiUrl && this.settings.key);
	}
	/** @returns {Promise<{status: number, body: any, retryAfterMs: number}>} */
	async call(method, path, body, { key = this.settings.key, authorization, origin } = {}) {
		if (this.faults.isCut) return { status: 0, body: null, retryAfterMs: 0 };
		if (this.faults.delayMs) await new Promise((resolve) => setTimeout(resolve, this.faults.delayMs));
		if (this.faults.isFailing)
			return { status: 500, body: { code: "internal", title: "再現した障害" }, retryAfterMs: 0 };
		try {
			const response = await fetch(`${this.settings.apiUrl}${path}`, {
				method,
				signal: AbortSignal.timeout(TIMEOUT_MS + this.faults.delayMs),
				headers: {
					authorization: authorization ?? `Bearer ${key}`,
					...(body === undefined ? {} : { "content-type": "application/json" }),
					...(origin ? { origin } : {}),
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			const text = await response.text();
			let json = null;
			try {
				json = text ? JSON.parse(text) : null;
			} catch {
				// 中継の途中で落ちると、JSON でない本文が返る
			}
			return {
				status: response.status,
				body: json,
				retryAfterMs: Number(response.headers.get("retry-after") ?? 0) * 1000,
			};
		} catch {
			return { status: 0, body: null, retryAfterMs: 0 };
		}
	}
	partner = (method, path, body, options) => this.call(method, `/v1/partner${path}`, body, options);
}
