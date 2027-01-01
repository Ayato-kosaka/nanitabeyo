import type { Listing } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import { listingChangeOf, listingNote } from "./listing";

const serviceDate = "2026-12-24";
const shop = { serviceDate, canPublish: true };
const t = ((key: string, vars?: { date?: string }) => (vars?.date ? `${key}:${vars.date}` : key)) as Parameters<
	typeof listingNote
>[2];
/** お客様に表示している料理・非公開の料理・掲載開始日の前の料理・掲載終了日を過ぎた料理 */
const listed: Listing = { isPublished: true, listedFrom: null, listedUntil: null };
const unpublished = { ...listed, isPublished: false };
const upcoming = { ...listed, listedFrom: "2026-12-28" };
const ended = { ...listed, listedUntil: "2026-12-20" };

describe("保存すると変わる、公開の状態", () => {
	it("公開と非公開の切り替えと、掲載する期間の変更により表示されなくなることを区別する", () => {
		expect(listingChangeOf(listed, unpublished, shop)).toBe("unpublish");
		expect(listingChangeOf(unpublished, listed, shop)).toBe("publish");
		expect(listingChangeOf(listed, upcoming, shop)).toBe("hide");
		expect(listingChangeOf(listed, ended, shop)).toBe("hide");
	});
	it("お客様への表示が変わらない変更では示さない", () => {
		expect(listingChangeOf(listed, { ...listed, listedFrom: "2026-12-01" }, shop)).toBeNull();
		expect(listingChangeOf(unpublished, { ...unpublished, listedFrom: "2026-12-28" }, shop)).toBeNull();
		expect(listingChangeOf(listed, upcoming, { ...shop, canPublish: false })).toBeNull();
	});
});

describe("お客様への表示の見本に添える、公開の状態の説明", () => {
	const noteOf = (saved: Listing | null, item: Listing, canPublish = true) =>
		listingNote(item, { saved, serviceDate, canPublish }, t);
	it("保存済みの状態から変わらない場合は、現在の状態を示す。お客様に表示している料理では示さない", () => {
		expect(noteOf(listed, listed)).toBeNull();
		expect(noteOf(unpublished, unpublished)).toBe("previewListing_unpublished");
		expect(noteOf(upcoming, upcoming)).toBe("previewListing_upcoming:12/28（月）");
		expect(noteOf(ended, ended)).toBe("previewListing_ended:12/20（日）");
	});
	it("状態が変わる場合は、保存した後に変わることを示す", () => {
		expect(noteOf(listed, unpublished)).toBe("previewListingTo_unpublished");
		expect(noteOf(unpublished, listed)).toBe("previewListingTo_listed");
		expect(noteOf(listed, upcoming)).toBe("previewListingTo_upcoming:12/28（月）");
		expect(noteOf(listed, ended)).toBe("previewListingTo_ended:12/20（日）");
	});
	it("現在もお客様に表示していない料理では、«表示されなくなる» と示さない", () => {
		expect(noteOf(upcoming, unpublished)).toBe("previewListingStill_unpublished");
		expect(noteOf(unpublished, upcoming)).toBe("previewListingStill_upcoming:12/28（月）");
		expect(noteOf(unpublished, ended)).toBe("previewListing_ended:12/20（日）");
	});
	it("新しい料理では、登録する内容の状態を示す", () => {
		expect(noteOf(null, listed)).toBeNull();
		expect(noteOf(null, unpublished)).toBe("previewListingNew_unpublished");
		expect(noteOf(null, upcoming)).toBe("previewListing_upcoming:12/28（月）");
	});
	it("本人確認が完了していない店舗では、公開するとお客様に表示されると示さない", () => {
		expect(noteOf(unpublished, listed, false)).toBeNull();
		expect(noteOf(listed, unpublished, false)).toBe("previewListingStill_unpublished");
	});
});
