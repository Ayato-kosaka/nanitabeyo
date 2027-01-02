/**
 * #2197 決済の API（shared/contracts/payments.ts）の呼び出し。店と会社の両方の画面が使う。
 */
import type { ApiErrorCode } from "@shared/contracts/errors";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { apiFetch, isApiError, type ApiRequest } from "../../lib/api";
import { defineMessages, useT } from "../../lib/i18n";

export const KEY = "payments";

export function usePaymentsQuery<T>(
	path: string,
	options: {
		query?: ApiRequest["query"];
		isEnabled?: boolean;
		/** 押さなくても変わる間だけ、聞き直す間隔を返す */
		refetchMs?: (data: T | undefined) => number | false;
	} = {},
) {
	return useQuery<T>({
		queryKey: [KEY, path, options.query ?? null],
		enabled: options.isEnabled ?? true,
		refetchInterval: options.refetchMs && ((query) => options.refetchMs!(query.state.data)),
		// 切れている間は «読み込み中» のまま止めず、すぐ失敗させて «つながっていません» を見せる
		networkMode: "always",
		refetchOnReconnect: true,
		queryFn: ({ signal }) => apiFetch<T>(path, { query: options.query, signal }),
	});
}

export const failureMessages = defineMessages(
	{
		offline: "インターネットに接続されていません。接続を確認して、再度お試しください。",
		server: "システムの問題で処理できませんでした。再度お試しください。",
		rateLimited: "操作が続いたため、一時的に停止しています。1分ほど経過してからお試しください。",
		expired: "ログインの有効期限が切れました。再度ログインしてください。",
		unknown: "処理できませんでした。再度お試しください。",
		PERMISSION_DENIED: "この操作の権限がありません。店長またはオーナーに依頼してください。",
		NOT_FOUND: "すでに削除されています。最新の内容を表示しました。",
		EDITED_BY_OTHERS: "ほかの方が先に変更していました。",
		PAYMENT_POLICY_INVALID: "この内容では公開できません。赤字の項目を修正してください。",
		PAYMENT_STATE_CHANGED: "決済の状態が変わっていたため、最新の内容を表示しました。再度確認してください。",
		PAYMENT_IN_PROGRESS: "ほかの方が先に操作したか、決済会社に確認中です。最新の内容を表示しました。",
		PAYMENT_ACCOUNT_NOT_READY:
			"受取口座を利用できないため、処理できません。会社の「受取口座と入金」で、不足している項目を入力してください。",
		PAYMENT_ACCOUNT_DISCONNECTED:
			"決済会社との接続が解除されているため、処理できません。会社の「受取口座と入金」で、接続の状態を確認してください。",
		AMOUNT_OUT_OF_RANGE: "金額が範囲を超えています。金額を修正してください。",
		FEE_CLAIM_EXPIRED: "来店予定日から 30日を過ぎたため、請求できません。お客様が同意した期限です。",
		SERVICE_UNAVAILABLE: "決済会社に接続できません。しばらくしてから、再度お試しください。",
		NOT_CONFIGURED: "決済の準備が完了していません。運営にお問い合わせください。",
	},
	{
		offline: "You're offline. Reconnect and try again.",
		server: "Something went wrong on our side. Please try again.",
		rateLimited: "Too many tries. Wait a minute and try again.",
		expired: "You've been signed out. Please sign in again.",
		unknown: "That didn't go through. Please try again.",
		PERMISSION_DENIED: "Your role can't do this. Ask a manager or the owner.",
		NOT_FOUND: "It no longer exists. The latest is shown.",
		EDITED_BY_OTHERS: "Someone else saved this first.",
		PAYMENT_POLICY_INVALID: "This can't be published yet. Fix the fields in red.",
		PAYMENT_STATE_CHANGED: "The payment changed. The latest is shown, so please check again.",
		PAYMENT_IN_PROGRESS: "Someone else pressed first, or we're still checking with the payment company.",
		PAYMENT_ACCOUNT_NOT_READY: "The payout account can't be used. Open “Payouts” and add what's missing.",
		PAYMENT_ACCOUNT_DISCONNECTED:
			"The payout account is disconnected from the payment company. Open “Payouts” and check the connection.",
		AMOUNT_OUT_OF_RANGE: "The amount is out of range.",
		FEE_CLAIM_EXPIRED: "More than 30 days have passed since the reservation date, so it can't be charged.",
		SERVICE_UNAVAILABLE: "We can't reach the payment company. Wait a moment and try again.",
		NOT_CONFIGURED: "Payments aren't set up yet. Please contact support.",
	},
);
type FailureKey = keyof (typeof failureMessages)["ja"];

/** 断られた理由の文。本人が確かめの窓を閉じただけなら null（失敗として見せない） */
export function failureKeyOf(error: unknown): FailureKey | null {
	if (!isApiError(error)) return "unknown";
	const code = error.code as ApiErrorCode;
	if (error.kind === "aborted" || code === "SECOND_FACTOR_REQUIRED" || code === "SECOND_FACTOR_SETUP_REQUIRED") {
		return null;
	}
	if (code in failureMessages.ja) return code as FailureKey;
	if (error.kind === "offline") return "offline";
	if (error.kind === "session_expired") return "expired";
	if (error.kind === "rate_limited") return "rateLimited";
	return ["server", "timeout", "maintenance"].includes(error.kind) ? "server" : "unknown";
}

export type Sent<T> =
	| { ok: true; data: T }
	| { ok: false; error: string | null; code: string | null; details: Readonly<Record<string, unknown>> };

/** 書き込み。通っても断られても読み直す（お金の状態は、ほかの人と決済会社の両方から変わる） */
export function usePaymentsSend() {
	const t = useT(failureMessages);
	const client = useQueryClient();
	const [isBusy, setIsBusy] = useState(false);
	const send = useCallback(
		async <T = void>(method: NonNullable<ApiRequest["method"]>, path: string, body?: unknown): Promise<Sent<T>> => {
			setIsBusy(true);
			try {
				const data = await apiFetch<T>(path, { method, body });
				void client.invalidateQueries({ queryKey: [KEY] });
				return { ok: true, data };
			} catch (error) {
				if (isApiError(error) && ["not_found", "conflict"].includes(error.kind)) {
					void client.invalidateQueries({ queryKey: [KEY] });
				}
				const key = failureKeyOf(error);
				const details = isApiError(error) && error.details && typeof error.details === "object" ? error.details : {};
				return {
					ok: false,
					error: key && t(key),
					code: isApiError(error) ? error.code : null,
					details: details as Record<string, unknown>,
				};
			} finally {
				setIsBusy(false);
			}
		},
		[client, t],
	);
	return { send, isBusy };
}
