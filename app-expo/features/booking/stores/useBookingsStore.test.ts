import AsyncStorage from "@react-native-async-storage/async-storage";
import {
	BOOKINGS_KEY,
	useBookingsStore,
	type MyBooking,
	type MyWait,
} from "@/features/booking/stores/useBookingsStore";

const booking = (id: string) => ({ id, code: id }) as MyBooking;
const wait = (id: string) => ({ id, token: `key-${id}` }) as MyWait;
const saved = async () => JSON.parse((await AsyncStorage.getItem(BOOKINGS_KEY)) ?? "null");
const store = useBookingsStore.getState;

// ストアは 1 回だけ作られ、読んだ人を覚えている。テストごとに別の人で始める
let people = 0;
let me = "";
beforeEach(async () => {
	await AsyncStorage.clear();
	me = `user-${++people}`;
});

it("控えを読む前に待ちに入っても、前からある控えと一緒に残る", async () => {
	await AsyncStorage.setItem(
		BOOKINGS_KEY,
		JSON.stringify({ userId: me, items: [booking("a")], waits: [wait("before")] }),
	);
	await store().upsertWait(me, wait("new"));
	// 一覧の画面が、あとから控えを読みに来る
	await store().restore(me);
	expect(store().waits.map(({ id }) => id)).toEqual(["new", "before"]);
	expect(store().items.map(({ id }) => id)).toEqual(["a"]);
	expect((await saved()).waits).toHaveLength(2);
});

it("同じ予約は 1 件のまま、新しい中身に替わる", async () => {
	await store().upsert(me, booking("a"));
	await store().upsert(me, { ...booking("a"), partySize: 4 });
	expect(store().items).toEqual([{ ...booking("a"), partySize: 4 }]);
});

it("別の人がログインしたら、前の人の控えは画面にも端末にも残さない", async () => {
	await store().upsertWait(me, wait("mine"));
	const reading = store().restore(`${me}-other`);
	expect(store().waits).toEqual([]);
	await reading;
	expect(store().waits).toEqual([]);
	expect(await saved()).toBeNull();
});
