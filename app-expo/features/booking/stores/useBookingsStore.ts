import AsyncStorage from "@react-native-async-storage/async-storage";
import type { GuestReservationList, GuestWait } from "@shared/contracts/guestBooking";
import { create } from "zustand";

export type MyBooking = GuestReservationList["items"][number];
/** 待ちの鍵は、この端末にしか無い（API に «自分の待ち» の一覧は無い） */
export type MyWait = Pick<
	GuestWait,
	"token" | "status" | "storeKey" | "storeName" | "timeZone" | "date" | "fromMs" | "toMs" | "partySize"
> & { id: string };

type Saved = { userId: string; items: readonly MyBooking[]; waits: readonly MyWait[] };
type State = Saved & {
	/** 端末の控えを読み終えたか */
	isRestored: boolean;
	restore: (userId: string) => Promise<void>;
	setItems: (items: readonly MyBooking[]) => void;
	upsert: (item: MyBooking) => void;
	upsertWait: (wait: MyWait) => void;
	removeWait: (id: string) => void;
};
export const BOOKINGS_KEY = "my_bookings_v1";

/**
 * 自分の予約の控え。
 *
 * 【設計】店に着いて電波が無いときにも日時と予約番号を出せるように、端末にも残す。正は API の一覧で、
 * つながったら丸ごと置き換える。別の人がログインしたら前の人の分は捨てる。
 */
export const useBookingsStore = create<State>()((set, get) => {
	const save = (patch: Partial<Saved>) => {
		set(patch);
		const { userId, items, waits } = get();
		if (!userId) return;
		void AsyncStorage.setItem(BOOKINGS_KEY, JSON.stringify({ userId, items, waits } satisfies Saved)).catch(() => {
			// 控えが残らないだけ。次に開いたときに API から読む
		});
	};
	return {
		userId: "",
		items: [],
		waits: [],
		isRestored: false,
		restore: async (userId) => {
			if (get().userId === userId && get().isRestored) return;
			let saved: Saved | null = null;
			try {
				saved = JSON.parse((await AsyncStorage.getItem(BOOKINGS_KEY)) ?? "null") as Saved | null;
			} catch {
				// 壊れた控えは捨てる
			}
			const mine = saved?.userId === userId ? saved : null;
			set({ userId, items: mine?.items ?? [], waits: mine?.waits ?? [], isRestored: true });
			if (saved && !mine) await AsyncStorage.removeItem(BOOKINGS_KEY).catch(() => undefined);
		},
		setItems: (items) => save({ items }),
		upsert: (item) => save({ items: [item, ...get().items.filter(({ id }) => id !== item.id)] }),
		upsertWait: (wait) => save({ waits: [wait, ...get().waits.filter(({ id }) => id !== wait.id)] }),
		removeWait: (id) => save({ waits: get().waits.filter((wait) => wait.id !== id) }),
	};
});
