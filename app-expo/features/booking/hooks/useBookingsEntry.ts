import { useEffect } from "react";
import { useAuth } from "@/contexts/AuthProvider";
import { useBookingApi } from "@/features/booking/hooks/useBookingApi";
import { useBookingsStore } from "@/features/booking/stores/useBookingsStore";
import { isGuestUser } from "@/lib/authGuest";

/** 1 回の起動で 1 人 1 回だけ聞く */
let askedFor: string | null = null;

/**
 * マイページに «予約» の行を出すか。予約が 1 件も無い人（ほとんどの人）には出さない。
 *
 * 【設計】端末の控えで決まる。機種を替えた人のために、ログインしている人だけ 1 回問い合わせる。
 * ログインしていない人の予約は、この端末で取ったものしか無い。
 */
export function useHasBookings(): boolean {
	const { user } = useAuth();
	const api = useBookingApi();
	const userId = user?.id;
	const isGuest = isGuestUser(user);
	const { restore, setItems } = useBookingsStore.getState();
	const count = useBookingsStore(({ userId: owner, items, waits }) =>
		owner === userId ? items.length + waits.length : 0,
	);
	useEffect(() => {
		if (!userId) return;
		void restore(userId).then(async () => {
			if (isGuest || askedFor === userId || useBookingsStore.getState().items.length > 0) return;
			askedFor = userId;
			try {
				const { items } = await api.mine();
				if (items.length > 0 && useBookingsStore.getState().userId === userId) setItems(items);
			} catch {
				// 行が出ないだけ。予約した時の知らせからも開ける
			}
		});
	}, [api, isGuest, restore, setItems, userId]);
	return count > 0;
}
