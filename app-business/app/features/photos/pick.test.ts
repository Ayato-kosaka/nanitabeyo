import { expect, it } from "vitest";
import { pickImages } from "./pick";

const file = (name: string, type: string) => new File(["x"], name, { type });

it("写真ではないファイルと上限を超えた写真を、件数で返す", () => {
	const files = [
		file("1.jpg", "image/jpeg"),
		file("menu.pdf", "application/pdf"),
		file("2.png", "image/png"),
		file("3.jpg", "image/jpeg"),
	];
	const picked = pickImages(files, 2);
	expect(picked.images.map(({ name }) => name)).toEqual(["1.jpg", "2.png"]);
	expect(picked.dropped).toBe(2);
	expect(pickImages(files, 0)).toEqual({ images: [], dropped: 4 });
});

it("種類が分からないファイルは受け取り、開けるかどうかを送信で判定する", () => {
	const picked = pickImages([file("IMG_0001.HEIC", "")], 10);
	expect(picked.images).toHaveLength(1);
	expect(picked.dropped).toBe(0);
});
