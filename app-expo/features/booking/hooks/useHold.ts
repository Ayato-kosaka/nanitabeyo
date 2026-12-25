import type { GuestHold, GuestHoldInput } from "@shared/contracts/guestBooking";
import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useRef, useState } from "react";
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
 * 手放している途中の通信。同じ店舗をすぐに開き直した場合に、自分が確保していた席で満席と判定されないよう、
 * 次に席を確保する前に待つ。失敗しても、確保の時間が過ぎれば空席に戻る
 */
let releasing: Promise<unknown> = Promise.resolve();

/**
 * 仮押さえ。予約の画面 1 つにつき 1 組だけ持ち、日時やコースを選び直しても同じ押さえを動かす。
 *
 * #2236 【設計】予約の画面を離れるときに、確保した席を手放す。持ち続けると、予約をやめた席が 10 分間満席に見える。
 */
export function useHold(api: BookingApi, storeKey: string, origin: HoldOrigin) {
	const [hold, setHold] = useState<HeldSeat | null>(null);
	const held = useRef<HeldSeat | null>(null);
	const isLeft = useRef(false);
	const latestApi = useRef(api);
	latestApi.current = api;

	const keep = useCallback((next: HeldSeat | null) => {
		held.current = next;
		setHold(next);
	}, []);
	/** 確保した席を手放す。確定した席には使わない（drop を使う） */
	const release = useCallback(() => {
		const seat = held.current;
		keep(null);
		if (seat && seat.expiresMs > Date.now())
			releasing = latestApi.current.releaseHold(seat.token).catch(() => undefined);
	}, [keep]);
	useEffect(() => {
		isLeft.current = false;
		return () => {
			isLeft.current = true;
			release();
		};
	}, [release]);

	const { sourceDishMediaId, referredFromStoreId } = origin;
	/** @param isFresh いまの押さえが外れたと分かっているとき。動かそうとせず、新しく取る */
	const take = useCallback(
		async (choice: HoldChoice, { isFresh = false } = {}): Promise<HeldSeat> => {
			const accept = (taken: GuestHold): HeldSeat => {
				const next = { ...taken, choice };
				keep(next);
				// 返事を待つ間に、利用者がこの画面を離れていた
				if (isLeft.current) release();
				return next;
			};
			const current = held.current;
			if (!isFresh && current && current.expiresMs > Date.now()) {
				try {
					return accept(await api.changeHold(current.token, choice));
				} catch (error) {
					// 押さえが先に外れていたら、新しく取る。埋まっていた（full など）はそのまま伝える
					if (!isNotFound(error) && errorCodeOf(error) !== "invalid_transition") throw error;
				}
			}
			await releasing;
			return accept(
				await api.hold(storeKey, { id: Crypto.randomUUID(), ...choice, sourceDishMediaId, referredFromStoreId }),
			);
		},
		[api, keep, release, storeKey, sourceDishMediaId, referredFromStoreId],
	);
	/** 書いている間の延長。中身は変えない */
	const extend = useCallback(async () => {
		const current = held.current;
		if (current) keep({ ...(await api.changeHold(current.token, {})), choice: current.choice });
	}, [api, keep]);
	const drop = useCallback(() => keep(null), [keep]);
	return { hold, take, extend, drop, release };
}
