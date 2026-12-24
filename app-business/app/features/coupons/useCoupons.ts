import type { CouponList, CouponUses, ReservationCoupon } from "@shared/contracts/coupons";
import type { CouponUseState } from "@shared/domain/coupon";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch, isApiError, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { showToast } from "../../ui";
import { couponMessages } from "./messages";

const KEY = "coupons";
// 切れている間は «読み込み中» のまま止めず、すぐ失敗させて «つながっていません» を見せる
const always = { networkMode: "always", refetchOnReconnect: true } as const;

export function useCoupons() {
	const { store } = useStore();
	return useQuery({
		...always,
		queryKey: [KEY, store.id, "list"],
		queryFn: ({ signal }) => apiFetch<CouponList>(storePath(store.id, "/coupons"), { signal }),
	});
}

export function useCouponUses(state: CouponUseState | null) {
	const { store } = useStore();
	return useInfiniteQuery({
		...always,
		queryKey: [KEY, store.id, "uses", state],
		initialPageParam: null as string | null,
		getNextPageParam: (page: CouponUses) => page.nextCursor,
		queryFn: ({ signal, pageParam }) =>
			apiFetch<CouponUses>(storePath(store.id, "/coupon-uses"), { query: { state, cursor: pageParam }, signal }),
	});
}

/** 予約 1 件に付いているクーポン。台帳の予約が変わるたびに読み直す（来店・会計で状態が変わる） */
export function useReservationCoupon(reservationId: string, version: string, isEnabled: boolean) {
	const { store } = useStore();
	return useQuery<ReservationCoupon>({
		...always,
		queryKey: [KEY, store.id, "reservation", reservationId, version],
		enabled: isEnabled,
		// 同じ予約の読み直しの間だけ前の値を残す。別の予約を開いたときに、前の人のクーポンを見せない
		placeholderData: (previous, query) => (query?.queryKey[3] === reservationId ? previous : undefined),
		queryFn: ({ signal }) =>
			apiFetch<ReservationCoupon>(storePath(store.id, `/reservations/${reservationId}/coupon`), { signal }),
	});
}

type FailureKey = "offline" | "server" | "denied" | "edited" | "inUse" | "invalid" | "unknown";
const BY_CODE: Partial<Record<string, FailureKey>> = {
	EDITED_BY_OTHERS: "edited",
	COUPON_IN_USE: "inUse",
	NOT_FOUND: "edited",
};
const BY_KIND: Partial<Record<string, FailureKey>> = {
	offline: "offline",
	timeout: "server",
	server: "server",
	maintenance: "server",
	forbidden: "denied",
	invalid: "invalid",
};

/** 作成・変更・停止・利用の確認。通っても断られても読み直す（古い内容を画面に残さない） */
export function useCouponWrite() {
	const { store, requireOperator } = useStore();
	const client = useQueryClient();
	const t = useT(couponMessages);
	const [isBusy, setIsBusy] = useState(false);
	const send = async (method: "POST" | "PUT", rest: string, body: object): Promise<boolean> => {
		if (!(await requireOperator())) return false;
		setIsBusy(true);
		try {
			await apiFetch(storePath(store.id, rest), { method, body });
			return true;
		} catch (error) {
			const isCancelled =
				isApiError(error) && (error.kind === "aborted" || (error.code ?? "").startsWith("SECOND_FACTOR"));
			if (!isCancelled) {
				const key = isApiError(error) ? (BY_CODE[error.code ?? ""] ?? BY_KIND[error.kind] ?? "unknown") : "unknown";
				showToast({ message: t(key), tone: "failed" });
			}
			return false;
		} finally {
			await client.invalidateQueries({ queryKey: [KEY, store.id] });
			setIsBusy(false);
		}
	};
	return { send, isBusy };
}
