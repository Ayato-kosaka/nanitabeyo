import type { DishReviewComment } from "@shared/api/v1/res";
import { mergeComments, nameOf, toCommentRows } from "./threads";

const comment = (id: string, replyTo: string | null = null, over: Partial<DishReviewComment> = {}) =>
	({
		id,
		body: id,
		createdAt: `2026-12-01T00:00:0${id.slice(1)}.000Z`,
		author: { id: `user-${id}`, display_name: `名前${id}` },
		store: null,
		isMine: false,
		replyTo: replyTo ? { id: replyTo, isAvailable: true } : null,
		...over,
	}) as unknown as DishReviewComment;

/** 並びを「字下げ + ID（返信先の名前）」で書き出す */
const layout = (comments: DishReviewComment[]) =>
	toCommentRows(comments).map((row) =>
		row.kind === "missing"
			? `missing:${row.id}`
			: `${row.isReply ? ">" : ""}${row.comment.id}${row.replyToName ? `(${row.replyToName})` : ""}`,
	);

it("返信は返信先の下に 1 段だけ字下げし、返信への返信も同じ段に並べる", () => {
	expect(layout([comment("c1"), comment("c2"), comment("c3", "c1"), comment("c4", "c3"), comment("c5", "c2")])).toEqual(
		["c1", ">c3(名前c1)", ">c4(名前c3)", "c2", ">c5(名前c2)"],
	);
});

it("返信先が表示されていない返信は、返信先の位置に 1 行を置き、その下に並べる", () => {
	expect(layout([comment("c2", "c1"), comment("c3", "c1"), comment("c4", "c2")])).toEqual([
		"missing:c1",
		">c2",
		">c3",
		">c4(名前c2)",
	]);
});

it("店舗の返信は店舗の名前とする。名前の無い利用者は null", () => {
	expect(nameOf(comment("c1", null, { author: null, store: { id: "s1", name: "テスト店" } as never }))).toBe(
		"テスト店",
	);
	expect(nameOf(comment("c1", null, { author: { id: "u", display_name: null } as never }))).toBeNull();
});

it("続きと自分の送信分を、古い順に 1 件ずつ加える", () => {
	const merged = mergeComments([comment("c1"), comment("c3")], [comment("c2"), comment("c3")]);
	expect(merged.map(({ id }) => id)).toEqual(["c1", "c2", "c3"]);
});
