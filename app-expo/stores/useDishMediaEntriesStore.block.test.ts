// #2403 利用者のブロックと取り消しで、読み込み済みの投稿・レビューの並びがどう変わるかを固定する。
import {
	selectIsEmptiedByBlock,
	useDishMediaEntriesStore,
	type DishReview,
	type NormalizedDishMediaEntry,
} from "./useDishMediaEntriesStore";

const BLOCKED = "user-blocked";
const OTHER = "user-other";

const post = (id: string, userId: string | null, reviewIds: string[], isStorePhoto = false) =>
	({
		dish_media: { id, user_id: userId, isStorePhoto },
		dishReviewIds: reviewIds,
	}) as unknown as NormalizedDishMediaEntry;
const review = (id: string, userId: string, postId: string) =>
	({ id, user_id: userId, created_dish_media_id: postId }) as unknown as DishReview;

const store = () => useDishMediaEntriesStore.getState();

beforeEach(() => {
	store().clearByKey();
	useDishMediaEntriesStore.setState({
		entriesByMediaId: {
			p1: post("p1", OTHER, ["r1", "r2"]),
			p2: post("p2", BLOCKED, ["r3"]),
			p3: post("p3", BLOCKED, ["r4"], true),
			p4: post("p4", OTHER, []),
		},
		reviewsByReviewId: {
			r1: review("r1", BLOCKED, "p1"),
			r2: review("r2", OTHER, "p1"),
			r3: review("r3", OTHER, "p2"),
			r4: review("r4", OTHER, "p3"),
		},
		mediaIdsByKey: { search: ["p1", "p2", "p3", "p4"], only: ["p2"] },
		reviewIdsByKey: { mine: ["r1", "r2"] },
		deletedIds: {},
	});
});

it("その人の投稿とレビューを、すべての並びから除く", () => {
	store().hideUserContent(BLOCKED);
	expect(store().mediaIdsByKey).toEqual({ search: ["p1", "p3", "p4"], only: [] });
	expect(store().reviewIdsByKey).toEqual({ mine: ["r2"] });
	expect(store().entriesByMediaId.p1.dishReviewIds).toEqual(["r2"]);
	expect(store().entriesByMediaId.p2).toBeUndefined();
	expect(store().deletedIds).toEqual({ p2: "blocked", r1: "blocked" });
});

it("店舗の写真は、登録した人をブロックしても残す", () => {
	store().hideUserContent(BLOCKED);
	expect(store().entriesByMediaId.p3).toBeDefined();
});

it("取り消すと、投稿とレビューが元の位置に戻る", () => {
	const before = store();
	store().hideUserContent(BLOCKED);
	store().showUserContent(BLOCKED);
	expect(store().mediaIdsByKey).toEqual(before.mediaIdsByKey);
	expect(store().reviewIdsByKey).toEqual(before.reviewIdsByKey);
	expect(store().entriesByMediaId).toEqual(before.entriesByMediaId);
	expect(store().reviewsByReviewId).toEqual(before.reviewsByReviewId);
	expect(store().deletedIds).toEqual({});
});

it("取り消すまでに削除された投稿は戻さず、増えた投稿は残す", () => {
	store().hideUserContent(BLOCKED);
	store().removeDishMediaEntry("p1");
	useDishMediaEntriesStore.setState((state) => ({
		entriesByMediaId: { ...state.entriesByMediaId, p5: post("p5", OTHER, []) },
		mediaIdsByKey: { ...state.mediaIdsByKey, search: [...state.mediaIdsByKey.search, "p5"] },
	}));
	store().showUserContent(BLOCKED);
	expect(store().mediaIdsByKey.search).toEqual(["p2", "p3", "p4", "p5"]);
	expect(store().deletedIds.p1).toBe(true);
});

it("ブロックで空になった並びを、取得の結果が 0 件の並びと区別する", () => {
	useDishMediaEntriesStore.setState((state) => ({ mediaIdsByKey: { ...state.mediaIdsByKey, empty: [] } }));
	store().hideUserContent(BLOCKED);
	expect(selectIsEmptiedByBlock("only")(store())).toBe(true);
	expect(selectIsEmptiedByBlock("empty")(store())).toBe(false);
	expect(selectIsEmptiedByBlock("search")(store())).toBe(false);
});

it("すべて破棄すると、ブロックの記録も残らない。自分で削除した記録は残る", () => {
	store().removeDishMediaEntry("p4");
	store().hideUserContent(BLOCKED);
	store().clearByKey();
	expect(store().hiddenByUserId).toEqual({});
	expect(store().deletedIds).toEqual({ p4: true });
});
