import type { MenuCatalog } from "@shared/contracts/menus";
import { describe, expect, it } from "vitest";
import { hiddenReasonOf } from "./status";

type Item = MenuCatalog["items"][number];
const item = (id: string, values: Partial<Item> = {}) =>
	({ id, isPublished: true, listedFrom: null, listedUntil: null, servingSlots: [], ...values }) as Item;
const catalog = (...items: Item[]) => ({ items, serviceDate: "2026-12-24", pausedSlots: [] as const });
const video = { draftReason: null, playback: "playable", menuItemIds: ["a"] } as const;

describe("hiddenReasonOf", () => {
	it("下書きの理由、再生できない投稿の順に示す", () => {
		expect(hiddenReasonOf({ ...video, draftReason: "stopped", playback: "unknown" }, undefined)).toBe("stopped");
		expect(hiddenReasonOf({ ...video, draftReason: "pending", playback: "unknown" }, undefined)).toBe("pending");
		expect(hiddenReasonOf({ ...video, playback: "not_playable" }, undefined)).toBe("not_playable");
	});

	it("関連付けた料理を 1 品でも表示していれば、投稿も表示する", () => {
		const hidden = item("a", { isPublished: false });
		expect(hiddenReasonOf(video, catalog(hidden))).toBe("dish_hidden");
		expect(hiddenReasonOf({ ...video, menuItemIds: ["a", "b"] }, catalog(hidden, item("b")))).toBeNull();
	});

	it("掲載する期間の外と、提供を停止している時間帯だけの料理も、表示していない料理とする", () => {
		expect(hiddenReasonOf(video, catalog(item("a", { listedUntil: "2026-12-23" })))).toBe("dish_hidden");
		const lunch = { ...catalog(item("a", { servingSlots: ["lunch"] })), pausedSlots: ["lunch"] as const };
		expect(hiddenReasonOf(video, lunch)).toBe("dish_hidden");
	});

	it("料理に関連付けていない投稿と、メニューを読み込めていない間は、理由を示さない", () => {
		expect(hiddenReasonOf({ ...video, menuItemIds: [] }, catalog())).toBeNull();
		expect(hiddenReasonOf(video, undefined)).toBeNull();
	});
});
