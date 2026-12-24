import type { GuestHold, GuestHoldInput } from "@shared/contracts/guestBooking";
import { useCallback, useEffect, useRef, useState } from "react";
import { isApiError } from "../../lib/api";
import { storePathOf, tokenPathOf, useGuestApi } from "./api";

export type HoldChoice = Pick<
	GuestHoldInput,
	"startMs" | "partySize" | "childCount" | "seatTypeId" | "courses" | "isShortStay"
>;
/** 予約のもとになった投稿・店のリンクなど。URL から 1 度だけ読む */
export type HoldOrigin = Pick<
	GuestHoldInput,
	"sourceDishMediaId" | "entryCode" | "referredFromStoreId" | "isFromStoreSite"
>;
export type HeldSeat = GuestHold & { choice: HoldChoice };

/**
 * 仮押さえ。1 つの画面で 1 組だけ持ち、日時やコースを選び直しても同じ押さえを動かす。
 *
 * 【設計】控えはタブの中（sessionStorage）だけに置く。電話番号の確認や地図でアプリを切り替えると、スマホの
 * ブラウザは戻った時に読み直すことがあり、そのたびに席を取り直すと «自分の仮押さえで満席» になる。
 */
export function useHold(storeKey: string, origin: HoldOrigin) {
	const call = useGuestApi();
	const storageKey = `nb-guest-hold:${storeKey}`;
	const [hold, setHold] = useState<HeldSeat | null>(null);
	const [isRestored, setIsRestored] = useState(false);
	const current = useRef<HeldSeat | null>(null);
	const keep = useCallback(
		(next: HeldSeat | null) => {
			current.current = next;
			setHold(next);
			try {
				if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
				else sessionStorage.removeItem(storageKey);
			} catch {
				// 保存できない端末でも、この画面の間は使える
			}
		},
		[storageKey],
	);

	useEffect(() => {
		try {
			const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as HeldSeat | null;
			if (saved && saved.expiresMs > Date.now()) {
				current.current = saved;
				setHold(saved);
			}
		} catch {
			// 古い形の控え。取り直せばよい
		}
		setIsRestored(true);
	}, [storageKey]);

	const take = useCallback(
		async (choice: HoldChoice): Promise<HeldSeat> => {
			const held = current.current;
			if (held && held.expiresMs > Date.now()) {
				try {
					const moved = await call<GuestHold>(tokenPathOf(held.token, "/hold"), { method: "PATCH", body: choice });
					const next = { ...moved, choice };
					keep(next);
					return next;
				} catch (error) {
					// 押さえが先に外れていたら、新しく取る。埋まっていた（full など）はそのまま伝える
					const isGone = isApiError(error) && (error.kind === "not_found" || error.code === "invalid_transition");
					if (!isGone) throw error;
				}
			}
			const taken = await call<GuestHold>(storePathOf(storeKey, "/holds"), {
				method: "POST",
				body: { id: crypto.randomUUID(), ...choice, ...origin } satisfies GuestHoldInput,
			});
			const next = { ...taken, choice };
			keep(next);
			return next;
		},
		[call, keep, storeKey, origin],
	);
	/** 書いている間の延長。中身は変えない */
	const extend = useCallback(async () => {
		const held = current.current;
		if (!held) return;
		const longer = await call<GuestHold>(tokenPathOf(held.token, "/hold"), { method: "PATCH", body: {} });
		keep({ ...longer, choice: held.choice });
	}, [call, keep]);
	const drop = useCallback(() => keep(null), [keep]);
	return { hold, isRestored, take, extend, drop };
}
