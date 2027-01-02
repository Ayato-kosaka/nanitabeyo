import { MAX_MENU_MEDIA, MENU_VIDEO } from "@shared/domain/menu";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { chosenVideo } from "./itemDraft";
import { pickMedia } from "./useMediaUpload";
import { problemOfFile, videoTypeOf } from "./video";

const file = (name: string, type: string) => new File(["x"], name, { type });
beforeAll(() => {
	URL.createObjectURL = vi.fn(() => "blob:x");
});

describe("動画の検査", () => {
	it("種類が空の端末では、拡張子で判定する", () => {
		expect(videoTypeOf({ name: "a.MOV", type: "" })).toBe("video/quicktime");
		expect(videoTypeOf({ name: "a.mp4", type: "video/mp4" })).toBe("video/mp4");
		expect(videoTypeOf({ name: "a.webm", type: "video/webm" })).toBeNull();
	});
	it("容量と形式は、送信する前に分かる", () => {
		const mp4 = { name: "a.mp4", type: "video/mp4" };
		expect(problemOfFile({ ...mp4, size: MENU_VIDEO.maxBytes })).toBeNull();
		expect(problemOfFile({ ...mp4, size: MENU_VIDEO.maxBytes + 1 })).toBe("too_large");
		expect(problemOfFile({ name: "a.avi", type: "video/x-msvideo", size: 1 })).toBe("unsupported");
	});
});

describe("写真・動画の選択", () => {
	it("動画は 1 品に 1 本。2 本目は追加せず、理由を返す", () => {
		const first = pickMedia([file("a.mp4", "video/mp4"), file("b.mp4", "video/mp4"), file("c.jpg", "image/jpeg")], []);
		expect(first.media.map(({ video }) => video !== null)).toEqual([true, false]);
		expect(first).toMatchObject({ dropped: 1, reason: "video" });
		const second = pickMedia([file("d.mov", "video/quicktime")], [chosenVideo(file("a.mp4", "video/mp4"))]);
		expect(second).toMatchObject({ media: [], dropped: 1, reason: "video" });
	});
	it("写真と動画を合わせて上限まで受け取り、対応していない形式は除く", () => {
		const photos = Array.from({ length: MAX_MENU_MEDIA + 2 }, (_, index) => file(`${index}.jpg`, "image/jpeg"));
		const picked = pickMedia(photos, []);
		expect(picked.media).toHaveLength(MAX_MENU_MEDIA);
		expect(picked).toMatchObject({ dropped: 2, reason: "room" });
		expect(pickMedia([file("a.pdf", "application/pdf")], [])).toMatchObject({ dropped: 1, reason: "type" });
	});
});
