import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import type { Page } from "@shared/contracts/common";
import { apiFetch, isApiError, storePath, type ApiRequest } from "../../lib/api";
import { defineMessages, useT, type Translate } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useLedger, useToday } from "../../offline";
import { showToast } from "../../ui";

/** 顧客・受付管理・文面・連携の読み書き。鍵は «店 → 担当の名前 → 道» で、書いたあとは担当の名前でまとめて読み直す */
export type Area = "guests" | "inbox" | "messages" | "channels";

/** お試しの店には API が無い。端末の中の見本が同じ道で答えるので、画面は «お試しか» で分かれない */
function useFetch() {
	const { store, isDemo } = useStore();
	const ledger = useLedger();
	const today = useToday();
	return useCallback(
		async <T>(rest: string, request: ApiRequest): Promise<T> => {
			if (!isDemo) return apiFetch<T>(storePath(store.id, rest), request);
			await ledger.load(today);
			const { answerDemo } = await import("./demo");
			return (await answerDemo({
				rest,
				today,
				nowMs: ledger.nowMs(),
				state: ledger.read(today).state!,
				store: { id: store.id, name: store.name },
				...request,
			})) as T;
		},
		[store.id, store.name, isDemo, ledger, today],
	);
}

const always = {
	// 既定では、切れている間は読みに行かずに «読み込み中» のまま止まる。すぐ失敗させて «つながっていません» を見せる
	networkMode: "always",
	refetchOnReconnect: true,
} as const;

export function useRead<T>(
	area: Area,
	rest: string,
	options: { query?: ApiRequest["query"]; isEnabled?: boolean; refetchMs?: number } = {},
) {
	const { store } = useStore();
	const fetchIt = useFetch();
	return useQuery({
		...always,
		queryKey: [store.id, area, rest, options.query ?? null],
		enabled: options.isEnabled ?? true,
		refetchInterval: options.refetchMs,
		queryFn: ({ signal }) => fetchIt<T>(rest, { query: options.query, signal }),
	});
}

export function useReadPages<T extends Page<unknown>>(
	area: Area,
	rest: string,
	options: { query?: ApiRequest["query"]; isEnabled?: boolean; keepsPrevious?: boolean; refetchMs?: number } = {},
) {
	const { store } = useStore();
	const fetchIt = useFetch();
	return useInfiniteQuery({
		...always,
		queryKey: [store.id, area, rest, "pages", options.query ?? null],
		enabled: options.isEnabled ?? true,
		// 打つたびに一覧が消えると、探している行を目で追えない
		placeholderData: options.keepsPrevious ? keepPreviousData : undefined,
		refetchInterval: options.refetchMs,
		initialPageParam: null as string | null,
		getNextPageParam: (page: T) => page.nextCursor,
		queryFn: ({ signal, pageParam }) =>
			fetchIt<T>(rest, { query: { ...options.query, cursor: pageParam ?? undefined }, signal }),
	});
}

export function useRefresh() {
	const { store } = useStore();
	const client = useQueryClient();
	return useCallback((area: Area) => client.invalidateQueries({ queryKey: [store.id, area] }), [client, store.id]);
}

const messages = defineMessages(
	{
		denied: "この操作を行う権限がありません。店長またはオーナーに依頼してください",
		editedByOthers: "ほかの担当者が先に変更しました。最新の内容を表示しています",
		gone: "見つかりませんでした。削除または統合された可能性があります",
		blockedByUpcoming: "来店前の予約があるため削除できません。先に予約をキャンセルしてください",
		nameMismatch: "名前が一致しません。画面に表示されているとおりに入力してください",
		notSendable: "現在の予約のステータスでは送信できません",
		noContact: "メールアドレスが登録されていないため、送信できません",
		messageRefused: "送信できませんでした。宛先を確認してください",
		testLimit: "テスト送信の1日の上限に達しました。明日以降に、再度お試しください",
		notMergeable: "着席中・会計済み・退店済みの予約は統合できません。予約を開き、不要な予約をキャンセルしてください",
		alreadyConnected: "すでに連携しています",
		notConnected: "連携が解除されています。画面を再読み込みしてください",
		channelDown: "グルメサイトと通信できないため、照合できませんでした。しばらくしてから、再度お試しください",
		tooManyDrafts: "下書きは50件まで保存できます。不要な下書きを削除してください",
		notConfigured: "送信の準備ができていません。サポートにお問い合わせください",
		invalid: "入力内容を確認してください",
		offline: "オフラインのため操作できません。接続を確認して、再度お試しください",
		server: "システムの問題で処理できませんでした。しばらくしてから、再度お試しください",
		rateLimited: "操作が続いたため、一時的に制限しています。1分ほどしてから、再度お試しください",
		expired: "ログインの有効期限が切れました。再度ログインしてください",
		unknown: "処理できませんでした。再度お試しください",
	},
	{
		denied: "Your role can't do this. Ask a manager or the owner",
		editedByOthers: "Someone else changed this first. The latest version is loaded",
		gone: "This no longer exists",
		notSendable: "This can't be sent for the booking's current status",
		noContact: "No email or phone on file",
		offline: "You're offline. Try again once you're connected",
		server: "Our system had a problem. Wait a moment and try again",
		unknown: "Couldn't save. Try again",
	},
);
type Key = keyof (typeof messages)["ja"];
const BY_CODE: Partial<Record<string, Key>> = {
	PERMISSION_DENIED: "denied",
	EDITED_BY_OTHERS: "editedByOthers",
	GUEST_NOT_FOUND: "gone",
	RESERVATION_NOT_FOUND: "gone",
	GUEST_HAS_UPCOMING: "blockedByUpcoming",
	GUEST_NAME_MISMATCH: "nameMismatch",
	MESSAGE_NOT_SENDABLE: "notSendable",
	MESSAGE_NO_CONTACT: "noContact",
	MESSAGE_REFUSED: "messageRefused",
	MESSAGE_TEST_LIMIT_REACHED: "testLimit",
	RESERVATION_NOT_MERGEABLE: "notMergeable",
	CHANNEL_ALREADY_CONNECTED: "alreadyConnected",
	CHANNEL_NOT_CONNECTED: "notConnected",
	CHANNEL_UNREACHABLE: "channelDown",
	BROADCAST_LIMIT_REACHED: "tooManyDrafts",
	NOT_CONFIGURED: "notConfigured",
	VALIDATION_ERROR: "invalid",
};
const BY_KIND: Partial<Record<string, Key>> = {
	offline: "offline",
	timeout: "server",
	server: "server",
	maintenance: "server",
	rate_limited: "rateLimited",
	session_expired: "expired",
	forbidden: "denied",
	not_found: "gone",
};
function textOf(error: unknown, t: Translate<Key>): string {
	if (!isApiError(error)) return t("unknown");
	return t(BY_CODE[error.code ?? ""] ?? BY_KIND[error.kind] ?? "unknown");
}
/** 店長の番号や 6 桁の窓を本人が閉じただけ。失敗として見せない */
const isCancelled = (error: unknown) =>
	isApiError(error) && (error.kind === "aborted" || (error.code ?? "").startsWith("SECOND_FACTOR"));

export type Sent<T> = { ok: true; data: T } | { ok: false; code: string | null; details: unknown };
type SendOptions = {
	/** 画面の中で理由を見せる code。知らせを出さない */
	quietCodes?: readonly string[];
	/** 見るだけの問い合わせ。書いたあとの読み直しをしない */
	isReadOnly?: boolean;
};

/** 書き込み。断られたら理由を知らせに出し、通っても断られても読み直す（古い内容を残さない） */
export function useSend(area: Area) {
	const { requireOperator } = useStore();
	const fetchIt = useFetch();
	const t = useT(messages);
	const refresh = useRefresh();
	const [isBusy, setIsBusy] = useState(false);
	const send = useCallback(
		async <T = void>(
			method: NonNullable<ApiRequest["method"]>,
			rest: string,
			body?: object,
			options: SendOptions = {},
		): Promise<Sent<T>> => {
			if (!(await requireOperator())) return { ok: false, code: null, details: null };
			setIsBusy(true);
			try {
				return { ok: true, data: await fetchIt<T>(rest, { method, body }) };
			} catch (error) {
				const code = isApiError(error) ? error.code : null;
				if (!isCancelled(error) && !options.quietCodes?.includes(code ?? "")) {
					showToast({ message: textOf(error, t), tone: "failed" });
				}
				return { ok: false, code, details: isApiError(error) ? error.details : null };
			} finally {
				if (!options.isReadOnly) void refresh(area);
				setIsBusy(false);
			}
		},
		[area, fetchIt, refresh, requireOperator, t],
	);
	return { send, isBusy };
}
