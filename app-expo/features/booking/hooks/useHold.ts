import type { GuestHold, GuestHoldInput } from "@shared/contracts/guestBooking";
import * as Crypto from "expo-crypto";
import { useCallback, useState } from "react";
import { errorCodeOf, isNotFound } from "@/features/booking/lib/problem";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";

/**
 * 仮押さえの分数。画面の説明に書く。
 * 正本は台帳の `GUEST_HOLD_MINUTES`。取り込むと台帳の計算一式まで配布物に入るため、ここに置いてテストで一致を確かめる
 */
export const HOLD_MINUTES = 10;

export type HoldChoice = Pick<
	GuestHoldInput,
	"startMs" | "partySize" | "childCount" | "seatTypeId" | "courses" | "isShortStay"
>;
/** 予約のもとになった投稿など */
export type HoldOrigin = Pick<GuestHoldInput, "sourceDishMediaId" | "referredFromStoreId">;
export type HeldSeat = GuestHold & { choice: HoldChoice };

/**
 * 仮押さえ。1 つの店で 1 組だけ持ち、日時やコースを選び直しても同じ押さえを動かす。
 *
 * 【設計】控えは画面の外に置く。戻って開き直しただけで席を取り直すと、«自分の仮押さえで満席» になる。
 */
const held = new Map<string, HeldSeat>();
const alive = (storeKey: string): HeldSeat | null => {
	const seat = held.get(storeKey);
	return seat && seat.expiresMs > Date.now() ? seat : null;
};

export function useHold(api: BookingApi, storeKey: string, origin: HoldOrigin) {
	const [hold, setHold] = useState<HeldSeat | null>(() => alive(storeKey));
	const keep = useCallback(
		(next: HeldSeat | null) => {
			if (next) held.set(storeKey, next);
			else held.delete(storeKey);
			setHold(next);
		},
		[storeKey],
	);
	const { sourceDishMediaId, referredFromStoreId } = origin;
	/** @param isFresh いまの押さえが外れたと分かっているとき。動かそうとせず、新しく取る */
	const take = useCallback(
		async (choice: HoldChoice, { isFresh = false } = {}): Promise<HeldSeat> => {
			const current = isFresh ? null : alive(storeKey);
			if (current) {
				try {
					const next = { ...(await api.changeHold(current.token, choice)), choice };
					keep(next);
					return next;
				} catch (error) {
					// 押さえが先に外れていたら、新しく取る。埋まっていた（full など）はそのまま伝える
					if (!isNotFound(error) && errorCodeOf(error) !== "invalid_transition") throw error;
				}
			}
			const taken = await api.hold(storeKey, {
				id: Crypto.randomUUID(),
				...choice,
				sourceDishMediaId,
				referredFromStoreId,
			});
			const next = { ...taken, choice };
			keep(next);
			return next;
		},
		[api, keep, storeKey, sourceDishMediaId, referredFromStoreId],
	);
	/** 書いている間の延長。中身は変えない */
	const extend = useCallback(async () => {
		const current = alive(storeKey);
		if (current) keep({ ...(await api.changeHold(current.token, {})), choice: current.choice });
	}, [api, keep, storeKey]);
	const drop = useCallback(() => keep(null), [keep]);
	return { hold, take, extend, drop };
}
