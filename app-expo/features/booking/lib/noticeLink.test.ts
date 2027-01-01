import { noticeHref, readCommentPush, readNoticePush, readReply } from "./noticeLink";

const ID = "00000000-0000-4000-8000-000000000001";
const STORE = "00000000-0000-4000-8000-000000000002";
const data = { type: "booking", kind: "reminder", reservationId: ID, restaurantId: STORE };

describe("予約の通知から開く画面", () => {
	it("前日の確認は、押したボタンごとに予約の画面へ渡す", () => {
		const { notice, reply } = readNoticePush(data, "visit")!;
		expect(reply).toBe("visit");
		expect(noticeHref(notice, "ja-JP", reply)).toEqual({
			pathname: "/[locale]/bookings/[bookingId]",
			params: { locale: "ja-JP", bookingId: ID, reply: "visit" },
		});
		// 本文のタップでは、返事をしたことにしない
		const tapped = readNoticePush(data, "expo.modules.notifications.actions.DEFAULT")!;
		expect(noticeHref(tapped.notice, "ja-JP", tapped.reply)).toEqual({
			pathname: "/[locale]/bookings/[bookingId]",
			params: { locale: "ja-JP", bookingId: ID },
		});
	});

	it("空席待ちは一覧、来店後のお願いは投稿の画面を開く", () => {
		expect(noticeHref({ kind: "waitlist_open", reservationId: null, restaurantId: STORE }, "en-US")).toEqual({
			pathname: "/[locale]/bookings",
			params: { locale: "en-US" },
		});
		expect(noticeHref({ kind: "visit_followup", reservationId: ID, restaurantId: STORE }, "en-US")).toEqual({
			pathname: "/[locale]/restaurant/[restaurantId]/review",
			params: { locale: "en-US", restaurantId: STORE },
		});
	});

	it("予約の通知でないもの・形の違うものでは、画面を開かない", () => {
		for (const other of [undefined, null, {}, { type: "like" }, { type: "booking", kind: "unknown" }]) {
			expect(readNoticePush(other, "visit")).toBeNull();
		}
		expect(readNoticePush({ ...data, reservationId: "../settings" }, "visit")!.notice.reservationId).toBeNull();
		expect(readReply("visit")).toBe("visit");
		expect(readReply("other")).toBeNull();
	});
});

describe("readCommentPush（#2403 コメント・返信のプッシュ通知）", () => {
	it("コメントの通知の data から、コメントの ID を読む", () => {
		expect(readCommentPush({ type: "dish_review_comments", commentId: ID })).toBe(ID);
	});

	it("ほかの通知と、形の違う ID では読まない", () => {
		for (const other of [undefined, null, {}, { type: "booking", commentId: ID }])
			expect(readCommentPush(other)).toBeNull();
		expect(readCommentPush({ type: "dish_review_comments", commentId: "../settings" })).toBeNull();
	});
});
