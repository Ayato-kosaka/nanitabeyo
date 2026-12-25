import type { MenuItemChange, MenuPhotoInput } from "@shared/contracts/menus";
import type { ImageWarning } from "@shared/contracts/storeMedia";
import type { MenuItem, MenuOption } from "@shared/domain/menu";
import { CENTER, type Focal } from "@shared/domain/storeImage";

/** この端末で選んだ写真。開いている間は、元の写真から表示範囲を変更できる */
export type PhotoSource = { file: File; url: string; focal: Focal };
/** 品目の写真 1 枚。送信中・送信できなかったものも、選んだ順のまま持つ */
export type DraftPhoto = {
	key: string;
	/** 縦長に切り抜かれた写真。送信が終わるまで null */
	url: string | null;
	/** 保存するときに送る値。送信が終わるまで null */
	input: MenuPhotoInput | null;
	source: PhotoSource | null;
	error: string | null;
	warnings: readonly ImageWarning[];
};
export const chosenPhoto = (file: File): DraftPhoto => ({
	key: crypto.randomUUID(),
	url: null,
	input: null,
	source: { file, url: URL.createObjectURL(file), focal: CENTER },
	error: null,
	warnings: [],
});

/** 品の入力の途中。保存を押すまで、一覧にも客の見え方にも効かない */
export type ItemDraft = Pick<
	MenuItem,
	| "sectionId"
	| "name"
	| "priceAmount"
	| "takeoutPriceAmount"
	| "deliveryPriceAmount"
	| "priceIncludesTax"
	| "isAlcohol"
	| "allergenStatus"
	| "allergens"
	| "mayContain"
	| "labels"
	| "isSignature"
	| "isHidden"
	| "serveFromMinute"
	| "serveUntilMinute"
	| "translations"
	| "dishCategory"
> & {
	description: string;
	priceNote: string;
	photos: readonly DraftPhoto[];
	/** null は «大きさ・追加の行を足したが、差額をまだ打っていない» */
	options: readonly (Omit<MenuOption, "priceDelta"> & { priceDelta: number | null })[];
};

export const emptyDraft = (sectionId: string | null, like?: Pick<ItemDraft, "priceIncludesTax" | "isAlcohol">) =>
	({
		sectionId,
		name: "",
		description: "",
		priceAmount: null,
		takeoutPriceAmount: null,
		deliveryPriceAmount: null,
		// 続けて入れるときは、前の品と同じ税の入れ方で始める
		priceIncludesTax: like?.priceIncludesTax ?? true,
		isAlcohol: like?.isAlcohol ?? false,
		priceNote: "",
		photos: [],
		allergenStatus: "unchecked",
		allergens: [],
		mayContain: [],
		labels: [],
		isSignature: false,
		isHidden: false,
		serveFromMinute: null,
		serveUntilMinute: null,
		translations: {},
		dishCategory: null,
		options: [],
	}) satisfies ItemDraft;

export const draftOf = (item: MenuItem): ItemDraft => ({
	sectionId: item.sectionId,
	name: item.name,
	description: item.description ?? "",
	priceAmount: item.priceAmount,
	takeoutPriceAmount: item.takeoutPriceAmount,
	deliveryPriceAmount: item.deliveryPriceAmount,
	priceIncludesTax: item.priceIncludesTax,
	isAlcohol: item.isAlcohol,
	priceNote: item.priceNote ?? "",
	photos: item.photos.map(({ id, thumbnailUrl }) => ({
		key: id,
		url: thumbnailUrl,
		input: { id },
		source: null,
		error: null,
		warnings: [],
	})),
	allergenStatus: item.allergenStatus,
	allergens: item.allergens,
	mayContain: item.mayContain,
	labels: item.labels,
	isSignature: item.isSignature,
	isHidden: item.isHidden,
	serveFromMinute: item.serveFromMinute,
	serveUntilMinute: item.serveUntilMinute,
	translations: item.translations,
	dishCategory: item.dishCategory,
	options: item.options,
});

/** 送る形。片方だけ送ると意味が決まらない項目（アレルギー・出す時間）は組で持つ */
const toChange = (draft: ItemDraft) => ({
	sectionId: { sectionId: draft.sectionId },
	name: { name: draft.name.trim() },
	description: { description: draft.description.trim() || null },
	price: { priceAmount: draft.priceAmount },
	takeoutPrice: { takeoutPriceAmount: draft.takeoutPriceAmount },
	deliveryPrice: { deliveryPriceAmount: draft.deliveryPriceAmount },
	priceTax: { priceIncludesTax: draft.priceIncludesTax },
	alcohol: { isAlcohol: draft.isAlcohol },
	priceNote: { priceNote: draft.priceNote.trim() || null },
	photo: { photos: draft.photos.flatMap((photo) => photo.input ?? []) },
	allergy: {
		allergenStatus: draft.allergenStatus,
		allergens: draft.allergenStatus === "listed" ? [...draft.allergens].sort() : [],
		mayContain: draft.allergenStatus === "listed" ? [...draft.mayContain].sort() : [],
	},
	labels: { labels: [...draft.labels].sort() },
	signature: { isSignature: draft.isSignature },
	visible: { isHidden: draft.isHidden },
	serveTime: { serveFromMinute: draft.serveFromMinute, serveUntilMinute: draft.serveUntilMinute },
	languages: { translations: draft.translations },
	category: { dishCategoryId: draft.dishCategory?.id ?? null },
	options: {
		options: draft.options
			.filter((option) => option.name.trim() !== "")
			.map((option) => ({ kind: option.kind, name: option.name.trim(), priceDelta: option.priceDelta ?? 0 })),
	},
});
export type DraftField = keyof ReturnType<typeof toChange>;

/** 開いたときから変わった項目 */
export function changedFields(before: ItemDraft, after: ItemDraft): DraftField[] {
	const [was, now] = [toChange(before), toChange(after)];
	return (Object.keys(now) as DraftField[]).filter((key) => JSON.stringify(was[key]) !== JSON.stringify(now[key]));
}
export function changeOf(draft: ItemDraft, fields: readonly DraftField[]): MenuItemChange {
	const all = toChange(draft);
	return Object.assign({}, ...fields.map((field) => all[field])) as MenuItemChange;
}

export type DraftProblem =
	| "needName"
	| "needCategory"
	| "photoFailed"
	| "photoSending"
	| "needAllergens"
	| "serveBoth"
	| "serveOrder";
export function problemsOf(draft: ItemDraft): Partial<Record<DraftField, DraftProblem>> {
	const { serveFromMinute: from, serveUntilMinute: until } = draft;
	return {
		...(draft.name.trim() === "" && { name: "needName" }),
		...(!draft.dishCategory && { category: "needCategory" }),
		...(draft.photos.some((photo) => !photo.input) && {
			photo: draft.photos.some((photo) => photo.error) ? "photoFailed" : "photoSending",
		}),
		...(draft.allergenStatus === "listed" &&
			draft.allergens.length + draft.mayContain.length === 0 && { allergy: "needAllergens" }),
		...((from === null) !== (until === null) && { serveTime: "serveBoth" }),
		...(from !== null && until !== null && from >= until && { serveTime: "serveOrder" }),
	};
}
