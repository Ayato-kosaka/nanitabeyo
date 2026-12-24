import type { GuestPayPage, PaySession, TestCard } from "@shared/contracts/payments";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { isApiError } from "../../../lib/api";
import { useLocale } from "../../../lib/i18n";
import { tokenPathOf, useGuestApi } from "../../guest/api";
import type { payMessages } from "./messages";

const payPathOf = (token: string, rest = "") => tokenPathOf("pay") + `/${encodeURIComponent(token)}${rest}`;
/** 返事待ちの間に聞き直す間隔。初めの 30 秒は細かく、そのあとは粗くする */
const POLL_MS = 2000;
const SLOW_POLL_MS = 10_000;
export const SLOW_AFTER_MS = 30_000;
/** 決済会社の画面から戻ったときに URL へ付く値。履歴にも画面の題にも残さない */
const RETURNED = [
	"payment_intent",
	"payment_intent_client_secret",
	"setup_intent",
	"setup_intent_client_secret",
	"redirect_status",
] as const;

export type PayText = keyof typeof payMessages.ja;
/** 客に見せる 1 文にする。店の中の事情や決済会社の内部の理由は出さない */
export function payProblemOf(error: unknown): PayText {
	if (!isApiError(error)) return "problem_try_again";
	if (error.kind === "offline") return "problem_offline";
	// 端末は接続中でも、こちらのサーバーまで届いていない。決済会社の不調と案内しない
	if (error.kind === "timeout" || error.code === "NETWORK") return "problem_try_again";
	if (error.kind === "rate_limited") return "problem_busy";
	if (error.kind === "conflict" || error.kind === "not_found") return "problem_changed";
	return "problem_unavailable";
}

export function usePay(token: string) {
	const call = useGuestApi();
	const locale = useLocale();
	const client = useQueryClient();
	const waitingSince = useRef<number | null>(null);
	const queryKey = ["guest", "pay", token, locale];
	// 決済会社から戻ったときは、控えではなく決済会社に聞き直した結果から見せる
	const [isReturned, setIsReturned] = useState(() => {
		const url = new URL(window.location.href);
		return RETURNED.some((name) => url.searchParams.has(name));
	});
	useEffect(() => {
		if (!isReturned) return;
		const url = new URL(window.location.href);
		for (const name of RETURNED) url.searchParams.delete(name);
		window.history.replaceState(window.history.state, "", url);
	}, [isReturned]);

	const page = useQuery({
		queryKey,
		queryFn: async ({ signal }) => {
			const isWaiting = client.getQueryData<GuestPayPage>(queryKey)?.state === "processing";
			if (!isReturned && !isWaiting) return call<GuestPayPage>(payPathOf(token), { signal });
			const synced = await call<GuestPayPage>(payPathOf(token, "/sync"), { method: "POST", body: {}, signal });
			setIsReturned(false);
			return synced;
		},
		networkMode: "always",
		refetchInterval: ({ state }) => {
			if (state.data?.state !== "processing") {
				waitingSince.current = null;
				return false;
			}
			waitingSince.current ??= Date.now();
			return Date.now() - waitingSince.current < SLOW_AFTER_MS ? POLL_MS : SLOW_POLL_MS;
		},
	});
	const keep = useCallback(
		(next: GuestPayPage) => client.setQueryData(["guest", "pay", token, locale], next),
		[client, token, locale],
	);
	const open = useCallback(
		() => call<PaySession>(payPathOf(token, "/session"), { method: "POST", body: { isAgreed: true, locale } }),
		[call, token, locale],
	);
	const sync = useCallback(async () => {
		const next = await call<GuestPayPage>(payPathOf(token, "/sync"), { method: "POST", body: {} });
		keep(next);
		return next;
	}, [call, keep, token]);
	const enterTestCard = useCallback(
		async (card: TestCard, isAuthenticationRefused: boolean) => {
			const next = await call<GuestPayPage>(payPathOf(token, "/test-card"), {
				method: "POST",
				body: { card, isAuthenticationRefused },
			});
			keep(next);
			return next;
		},
		[call, keep, token],
	);
	return { page, open, sync, enterTestCard };
}
export type Pay = ReturnType<typeof usePay>;
/** カードの入力欄が使う分だけ。会社の «契約と請求» も、同じ入力欄を自分の API で動かす */
export type CardEntry = {
	/** 決済会社の返事のあと、結果をサーバーに聞く */
	sync: () => Promise<Pick<GuestPayPage, "state" | "problem">>;
	enterTestCard: (card: TestCard, isAuthenticationRefused: boolean) => Promise<Pick<GuestPayPage, "state" | "problem">>;
};
export type CardSession = Pick<PaySession, "mode" | "clientSecret" | "publishableKey"> & {
	/** 店の口座の上で払うときの口座。当社への支払いでは null */
	accountId: string | null;
};
