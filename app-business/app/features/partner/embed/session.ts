import type { EmbedExchangeInput, EmbedRenewed, EmbedSession } from "@shared/contracts/posConnection";
import { apiFetch, connectAuth, isApiError, setStoreApiBase } from "../../../lib/api";
import { env } from "../../../lib/env";
import { createExternalStore, useExternalStore } from "../../../lib/externalStore";
import { findParentOrigin, postToHost } from "./host";

/**
 * #2194 POS の画面の中で開いた台帳の接続。
 *
 * 【設計】接続の値はこのファイルの変数にだけ置く（Cookie・localStorage に入れない）。読み込み直すと
 * 無くなるので、POS に開き直してもらう。15 分で切れ、画面が見えている間だけ延ばす。
 */
export type EmbedState =
	| { status: "none" }
	| { status: "open"; session: EmbedSession }
	| { status: "ended"; session: EmbedSession };
export type OpenFailure = "expired" | "site" | "offline" | "server";

const store = createExternalStore<EmbedState>({ status: "none" });
export const useEmbedState = () => useExternalStore(store);

const RENEW_WHEN_LEFT_MS = 10 * 60_000;
const CHECK_MS = 60_000;

export async function openEmbed(connectionId: string, launch: string): Promise<EmbedSession | OpenFailure> {
	const body: EmbedExchangeInput = { launch, parentOrigin: await findParentOrigin() };
	try {
		const session = await apiFetch<EmbedSession>(
			`/v1/partner/embed/connections/${encodeURIComponent(connectionId)}/exchange`,
			{ method: "POST", isPublic: true, body },
		);
		start(session);
		return session;
	} catch (error) {
		if (!isApiError(error)) return "server";
		if (error.code === "EMBED_SITE_NOT_ALLOWED") return "site";
		if (error.kind === "offline" || error.kind === "timeout") return "offline";
		return error.kind === "server" || error.kind === "rate_limited" ? "server" : "expired";
	}
}

function start(session: EmbedSession): void {
	const headers = { authorization: `Embed ${session.token}` };
	let { expiresMs } = session;
	setStoreApiBase("/v1/partner/embed/stores");
	const end = () => {
		if (store.get().status !== "open") return;
		clearInterval(timer);
		store.set({ status: "ended", session });
		postToHost({ type: "auth.required" }, session.parentOrigin);
	};
	connectAuth({
		getHeaders: async () => headers,
		refreshHeaders: async () => null,
		onUnauthorized: end,
		onSecondFactor: async () => false,
		onStepUp: async () => null,
	});
	const timer = setInterval(() => {
		const leftMs = expiresMs - Date.now();
		if (leftMs <= 0) return end();
		if (leftMs > RENEW_WHEN_LEFT_MS || document.visibilityState !== "visible") return;
		void apiFetch<EmbedRenewed>("/v1/partner/embed/session/renew", { method: "POST" })
			.then((renewed) => (expiresMs = renewed.expiresMs))
			// つながらないだけなら、次の確認でもう一度試す
			.catch(() => {});
	}, CHECK_MS);
	addEventListener("pagehide", () => {
		void fetch(`${env.apiBaseUrl}/v1/partner/embed/session`, { method: "DELETE", keepalive: true, headers }).catch(
			() => {},
		);
	});
	store.set({ status: "open", session });
}
