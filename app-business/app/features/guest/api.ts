/**
 * #2194 客の口（shared/contracts/guestBooking.ts）を呼ぶ所。
 *
 * 【設計】会員登録は求めない。予約を開く鍵は URL の中の長い token だけなので、画面の題・ログ・外へのリンクに出さない。
 * コースや質問の文は言語ごとに違うので、鍵（queryKey）に言語を入れる。
 */
import type { ErrorCode, GuestReason } from "@shared/contracts/errors";
import type {
	GuestBookingPage,
	GuestCalendar,
	GuestCancelPreview,
	GuestReservation,
	GuestSlots,
	GuestWait,
} from "@shared/contracts/guestBooking";
import { addDays } from "@shared/domain/serviceDate";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { apiFetch, isApiError, type ApiRequest } from "../../lib/api";
import { useLocale } from "../../lib/i18n";
import type { guestMessages } from "./messages";

export const storePathOf = (key: string, rest = "") => `/v1/restaurants/${encodeURIComponent(key)}/booking${rest}`;
export const tokenPathOf = (token: string, rest = "") => `/v1/booking/${encodeURIComponent(token)}${rest}`;
export const waitPathOf = (token: string, rest = "") => `/v1/booking/waitlist/${encodeURIComponent(token)}${rest}`;
/** キャンセル待ちの鍵は nbw_ で始まる。客には «/m/…» の 1 種類のリンクだけを渡す */
export const isWaitToken = (token: string) => token.startsWith("nbw_");

export function useGuestApi() {
	const locale = useLocale();
	return useCallback(
		<T>(path: string, request: ApiRequest = {}) =>
			apiFetch<T>(path, {
				...request,
				isPublic: true,
				headers: { ...request.headers, "accept-language": locale },
			}),
		[locale],
	);
}

export type PartyChoice = {
	partySize: number;
	childCount: number;
	seatTypeId?: string | null;
	courseId?: string | null;
};
const partyQueryOf = ({ partySize, childCount, seatTypeId, courseId }: PartyChoice) => ({
	partySize,
	childCount: childCount || undefined,
	seatTypeId,
	courseId,
});

export function useBookingPage(key: string) {
	const call = useGuestApi();
	const locale = useLocale();
	return useQuery({
		queryKey: ["guest", "page", key, locale],
		queryFn: ({ signal }) => call<GuestBookingPage>(storePathOf(key, "/page"), { signal }),
		staleTime: 5 * 60_000,
	});
}

/** 1 回に聞けるのは 62 日まで（契約の上限） */
const CALENDAR_SPAN = 61;
export type DayState = GuestCalendar["days"][number]["state"];
/** from から to まで。長いときは分けて聞き、届いた分から出す */
export function useCalendar(key: string, party: PartyChoice, from: string, to: string, isEnabled = true) {
	const call = useGuestApi();
	const spans: { from: string; to: string }[] = [];
	for (let start = from; start <= to; start = addDays(start, CALENDAR_SPAN + 1)) {
		const end = addDays(start, CALENDAR_SPAN);
		spans.push({ from: start, to: end < to ? end : to });
	}
	return useQueries({
		queries: spans.map((span) => ({
			queryKey: ["guest", "calendar", key, partyQueryOf(party), span],
			queryFn: ({ signal }: { signal: AbortSignal }) =>
				call<GuestCalendar>(storePathOf(key, "/calendar"), { query: { ...partyQueryOf(party), ...span }, signal }),
			enabled: isEnabled,
			// 空きは数分で変わる。戻ってきた人に古い «空き» を見せない
			staleTime: 60_000,
		})),
		combine: (results) => ({
			days: new Map<string, DayState>(
				results.flatMap((result) => (result.data?.days ?? []).map((day) => [day.date, day.state] as const)),
			),
			isPending: results.some((result) => result.isPending),
			error: results.find((result) => result.error)?.error ?? null,
			retry: () => {
				for (const result of results) if (result.isError) void result.refetch();
			},
		}),
	});
}

/** minute を付けると、その時刻に入れないときの案も返る */
export function useSlots(key: string, party: PartyChoice, date: string | null, minute: number | null) {
	const call = useGuestApi();
	return useQuery({
		queryKey: ["guest", "slots", key, partyQueryOf(party), date, minute],
		queryFn: ({ signal }) =>
			call<GuestSlots>(storePathOf(key, "/slots"), { query: { ...partyQueryOf(party), date, minute }, signal }),
		enabled: date !== null,
		staleTime: 20_000,
	});
}

export function useReservation(token: string) {
	const call = useGuestApi();
	const locale = useLocale();
	return useQuery({
		queryKey: ["guest", "reservation", token, locale],
		queryFn: ({ signal }) => call<GuestReservation>(tokenPathOf(token), { signal }),
		// 店の返事や支払いの結果を、開いたまま待つ人がいる
		refetchInterval: ({ state }) =>
			state.data?.status === "requested" || state.data?.status === "hold" ? 15_000 : false,
	});
}
export function useChangeSlots(token: string, partySize: number, date: string | null, minute: number | null) {
	const call = useGuestApi();
	return useQuery({
		queryKey: ["guest", "change-slots", token, partySize, date, minute],
		queryFn: ({ signal }) =>
			call<GuestSlots>(tokenPathOf(token, "/slots"), { query: { partySize, date, minute }, signal }),
		enabled: date !== null,
		staleTime: 20_000,
	});
}
export function useCancelPreview(token: string, isEnabled: boolean) {
	const call = useGuestApi();
	return useQuery({
		queryKey: ["guest", "cancel-preview", token],
		queryFn: ({ signal }) => call<GuestCancelPreview>(tokenPathOf(token, "/cancel-preview"), { signal }),
		enabled: isEnabled,
		// 額は時刻で変わる。押す直前の値でないと «見せた額» にならない
		staleTime: 0,
		gcTime: 0,
	});
}
export function useWait(token: string) {
	const call = useGuestApi();
	const locale = useLocale();
	return useQuery({
		queryKey: ["guest", "wait", token, locale],
		queryFn: ({ signal }) => call<GuestWait>(waitPathOf(token), { signal }),
		refetchInterval: ({ state }) => (state.data?.status === "waiting" ? 30_000 : 15_000),
	});
}

type MessageKey = keyof typeof guestMessages.ja;
const REASON_TEXT: Record<GuestReason, MessageKey> = {
	full: "reasonFull",
	web_closed: "reasonLate",
	party_out_of_range: "reasonParty",
	too_far: "reasonFar",
	too_late: "reasonLate",
	closed_day: "reasonClosed",
	outside_hours: "reasonClosed",
	course_unavailable: "reasonCourse",
	course_cutoff: "reasonCourse",
	course_sold_out: "reasonCourse",
	no_table_for_party: "reasonParty",
	change_deadline_passed: "reasonDeadline",
	invalid_transition: "reasonGone",
	unavailable: "reasonOther",
};
const CODE_TEXT: Partial<Record<ErrorCode, MessageKey>> = {
	NEW_CONSENT_REQUIRED: "reasonConsent",
	TOO_MANY_REQUESTS: "errorBusy",
	TOO_MANY_ATTEMPTS: "errorBusy",
};
/** 失敗を客に見せる 1 文にする。店の中の事情（どの卓が、どの予約が）は API が返さない */
export function guestProblem(error: unknown): MessageKey {
	if (!isApiError(error)) return "reasonOther";
	const { code, kind } = error;
	const known = REASON_TEXT[code as GuestReason] ?? CODE_TEXT[code as ErrorCode];
	if (known) return known;
	if (kind === "offline") return "errorOffline";
	if (kind === "rate_limited") return "errorBusy";
	return kind === "server" || kind === "timeout" || kind === "maintenance" ? "errorServer" : "reasonOther";
}
export const isReason = (error: unknown, ...reasons: readonly GuestReason[]): boolean =>
	isApiError(error) && reasons.some((reason) => reason === error.code);
