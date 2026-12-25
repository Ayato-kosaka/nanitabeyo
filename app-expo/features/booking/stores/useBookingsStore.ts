import AsyncStorage from "@react-native-async-storage/async-storage";
import type { GuestReservationList, GuestWait } from "@shared/contracts/guestBooking";
import { create } from "zustand";

export type MyBooking = GuestReservationList["items"][number];
/** 待ちの鍵は、この端末にしか無い（API に «自分の待ち» の一覧は無い） */
export type MyWait = Pick<
	GuestWait,
	"token" | "status" | "storeKey" | "storeName" | "timeZone" | "date" | "fromMs" | "toMs" | "partySize"
> & {
	id: string;
	/** 以前の版が端末に残した控えには無い */
	restaurantId?: string | null;
};

type Saved = { userId: string; items: readonly MyBooking[]; waits: readonly MyWait[] };
type State = Saved & {
	/** 端末の控えを読み終えたか */
	isRestored: boolean;
	restore: (userId: string) => Promise<void>;
	setItems: (items: readonly MyBooking[]) => void;
	upsert: (userId: string, item: MyBooking) => Promise<void>;
	upsertWait: (userId: string, wait: MyWait) => Promise<void>;
	removeWait: (id: string) => void;
};
export const BOOKINGS_KEY = "my_bookings_v1";

async function read(): Promise<Saved | null> {
	try {
		return JSON.parse((await AsyncStorage.getItem(BOOKINGS_KEY)) ?? "null") as Saved | null;
	} catch {
		// 壊れた控えは捨てる
		return null;
	}
}

/**
 * 自分の予約の控え。
 *
 * 【設計】店に着いて電波が無いときにも日時と予約番号を出せるように、端末にも残す。正は API の一覧で、
 * つながったら丸ごと置き換える。別の人がログインしたら前の人の分は捨てる。
 *
 * ⚠️ 足すときは、必ず控えを読み終えてから。先に書くと、あとから読んだ古い控えに上書きされて消える
 *    （キャンセル待ちの鍵はここにしか無いので、消えると取り消せなくなる）。
 */
export const useBookingsStore = create<State>()((set, get) => {
	let reading: { userId: string; done: Promise<void> } | null = null;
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
		restore: (userId) => {
			if (reading?.userId === userId) return reading.done;
			set({ userId: "", items: [], waits: [], isRestored: false });
			const done = read().then(async (saved) => {
				// 読んでいる間に別の人に替わっていたら、出さない
				if (reading?.userId !== userId) return;
				const mine = saved?.userId === userId ? saved : null;
				set({ userId, items: mine?.items ?? [], waits: mine?.waits ?? [], isRestored: true });
				if (saved && !mine) await AsyncStorage.removeItem(BOOKINGS_KEY).catch(() => undefined);
			});
			reading = { userId, done };
			return done;
		},
		setItems: (items) => save({ items }),
		upsert: async (userId, item) => {
			await get().restore(userId);
			save({ items: [item, ...get().items.filter(({ id }) => id !== item.id)] });
		},
		upsertWait: async (userId, wait) => {
			await get().restore(userId);
			save({ waits: [wait, ...get().waits.filter(({ id }) => id !== wait.id)] });
		},
		removeWait: (id) => save({ waits: get().waits.filter((wait) => wait.id !== id) }),
	};
});
