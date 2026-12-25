import type { MenuDetail } from "@shared/contracts/menus";
import type { UploadedMenuPhoto } from "@shared/contracts/storeMedia";
import { MAX_MENU_PHOTOS, type MenuItem } from "@shared/domain/menu";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { sendImage, UnreadableImageError } from "../photos/upload";
import type { useMenuEditor } from "./api";
import type { DraftPhoto } from "./itemDraft";
import { ItemSheet } from "./ItemSheet";
import { PhotosField } from "./PhotosField";

vi.mock("../../lib/store", () => ({
	useStore: () => ({ store: { id: "store", timeZone: "Asia/Tokyo", dayEndHour: 5 }, can: () => true }),
}));
vi.mock("./CategoryField", () => ({ CategoryField: () => null }));
vi.mock("../photos/upload", async (original) => ({ ...(await original<object>()), sendImage: vi.fn() }));
const send = vi.mocked(sendImage);
beforeEach(() => {
	URL.createObjectURL = () => "blob:photo";
	URL.revokeObjectURL = () => {};
	send.mockReset();
	send.mockImplementation(async (_path, file) => uploaded((file as File).name));
});

const uploaded = (name: string, warnings: UploadedMenuPhoto["warnings"] = []) =>
	({ uploadPath: `${name}.webp`, previewUrl: `https://example.com/${name}`, warnings }) as unknown as UploadedMenuPhoto;
const image = (name: string, type = "image/jpeg") => new File(["x"], name, { type });

function Example({ error = null }: { error?: string | null }) {
	const [photos, setPhotos] = useState<readonly DraftPhoto[]>([]);
	return <PhotosField photos={photos} error={error} onChange={setPhotos} />;
}
const group = () => screen.getByRole("group", { name: "料理の写真" });
// accept に合わないファイルも、ドラッグや端末の選択画面から渡ることがある
const choose = (files: File[]) =>
	userEvent.setup({ applyAccept: false }).upload(screen.getByLabelText("写真を追加する", { selector: "input" }), files);

it("写真ではないファイルと上限を超えた写真は、枚数と理由を表示する", async () => {
	render(<Example />);
	const files = Array.from({ length: MAX_MENU_PHOTOS + 1 }, (_, n) => image(`${n}.jpg`));
	await choose([...files, image("menu.pdf", "application/pdf")]);
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"2 枚を追加できませんでした。JPEG または PNG の写真を、合計 10 枚まで選択してください",
	);
	expect(within(group()).getAllByRole("button", { name: /枚目の写真を外す/ })).toHaveLength(MAX_MENU_PHOTOS);
});

it("種類が分からないファイルも送信し、開けなかった理由をその写真に表示する", async () => {
	send.mockRejectedValue(new UnreadableImageError());
	render(<Example />);
	await choose([image("IMG_0001.HEIC", "")]);
	expect(await screen.findByText(/この写真を読み込めませんでした/)).toBeVisible();
	expect(screen.getByRole("button", { name: "再送信する" })).toBeVisible();
});

it("画質の注意は、何枚目の写真かと合わせて表示する", async () => {
	send.mockImplementation(async (_path, file) => {
		const { name } = file as File;
		return uploaded(name, name === "1.jpg" ? [] : ["blurry"]);
	});
	render(<Example />);
	await choose([image("1.jpg"), image("2.jpg"), image("3.jpg")]);
	expect(await screen.findByText(/^2 枚目の写真: ピントが合っていない/)).toBeVisible();
	expect(screen.getByText(/^3 枚目の写真: ピントが合っていない/)).toBeVisible();
	expect(screen.queryByText(/^1 枚目の写真:/)).toBeNull();
});

const item = { id: "item", name: "唐揚げ", sectionId: null, lockNo: 1, stock: "available", options: [], photos: [] };
const detail = { menu: {}, sections: [], items: [], tax: {} };
it("送信できなかった写真があるまま保存すると、写真の欄へ移動して理由を伝える", async () => {
	send.mockRejectedValue(new UnreadableImageError());
	const saveItems = vi.fn();
	const scrolled = vi.fn();
	Element.prototype.scrollIntoView = function () {
		scrolled(this.textContent);
	};
	render(
		<ItemSheet
			detail={detail as unknown as MenuDetail}
			item={
				{
					...item,
					priceAmount: 800,
					takeoutPriceAmount: null,
					deliveryPriceAmount: null,
					priceIncludesTax: true,
					allergenStatus: "unchecked",
					allergens: [],
					mayContain: [],
					labels: [],
					translations: {},
					allergenCheckedMs: null,
					serveFromMinute: null,
					serveUntilMinute: null,
					dishCategory: { id: "Q1", name: "唐揚げ" },
				} as unknown as MenuItem
			}
			sectionId={null}
			editor={{ isBusy: false, saveItems } as unknown as ReturnType<typeof useMenuEditor>}
			onClose={() => {}}
		/>,
	);
	await choose([image("1.jpg")]);
	await screen.findByText(/この写真を読み込めませんでした/);
	await userEvent.click(screen.getByRole("button", { name: "保存する" }));
	await waitFor(() => expect(group()).toHaveFocus());
	expect(group()).toHaveAccessibleDescription(/送信できなかった写真があります/);
	// 写真が多いと欄が画面より高くなるため、欄の中央ではなく理由の表示へ移動する
	expect(scrolled).toHaveBeenLastCalledWith(expect.stringMatching(/^送信できなかった写真があります/));
	expect(saveItems).not.toHaveBeenCalled();
});
