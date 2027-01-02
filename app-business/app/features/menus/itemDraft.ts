/** #2246 料理の登録・編集の入力途中の値。保存するまで、一覧にもお客様への表示にも反映しない */
import type { MenuItemChange, MenuMediaInput } from "@shared/contracts/menus";
import type { ImageWarning, MenuVideoProblem } from "@shared/contracts/storeMedia";
import { MAX_MENU_VIDEOS, type MenuItem, type MenuMedia, type MenuOption, type VideoStatus } from "@shared/domain/menu";
import { CENTER, type Focal } from "@shared/domain/storeImage";
import { lacksDinnerPrice, savedPrices, shownPriceKeys, type StorePriceKey } from "./serving";

/** この端末で選択した写真。画面を開いている間は、元の写真から表示範囲を変更できる */
export type PhotoSource = { file: File; url: string; focal: Focal };
export type DraftVideo = {
	/** この端末で選択した動画。登録済みの動画は null */
	source: { file: File; url: string } | null;
	/** 送信が終わるまで null */
	videoPath: string | null;
	/** 送信した割合（0〜100） */
	progress: number;
	/** 登録済みの動画の変換の状態 */
	status: VideoStatus | null;
	durationMs: number | null;
	/** 登録できない理由。再送信しても結果が変わらないもの */
	problem: MenuVideoProblem | "unreadable" | null;
};
/** 写真・動画 1 点。送信中・送信できなかったものも、選択した順のまま持つ */
export type DraftMedia = {
	key: string;
	/** 縦長（9:16）の画像。動画は表紙の画像。送信が終わるまで null */
	url: string | null;
	/** 保存するときに送る値。送信が終わるまで null */
	input: MenuMediaInput | null;
	source: PhotoSource | null;
	video: DraftVideo | null;
	error: string | null;
	warnings: readonly ImageWarning[];
};
const chosen = (part: Pick<DraftMedia, "source" | "video">): DraftMedia => ({
	key: crypto.randomUUID(),
	url: null,
	input: null,
	error: null,
	warnings: [],
	...part,
});
export const chosenPhoto = (file: File): DraftMedia =>
	chosen({ source: { file, url: URL.createObjectURL(file), focal: CENTER }, video: null });
export const chosenVideo = (file: File): DraftMedia =>
	chosen({
		source: null,
		video: {
			source: { file, url: URL.createObjectURL(file) },
			videoPath: null,
			progress: 0,
			status: null,
			durationMs: null,
			problem: null,
		},
	});
const savedMedia = ({ id, thumbnailUrl, video }: MenuMedia): DraftMedia => ({
	key: id,
	url: thumbnailUrl,
	input: { id },
	source: null,
	video: video && {
		source: null,
		videoPath: null,
		progress: 100,
		status: video.status,
		durationMs: video.durationMs,
		problem: null,
	},
	error: null,
	warnings: [],
});
export const isSending = (media: DraftMedia) => !media.input && !media.error;
/** 動画のファイルをあと何本登録できるか */
export const videoRoom = (media: readonly DraftMedia[]) =>
	Math.max(0, MAX_MENU_VIDEOS - media.filter(({ video }) => video !== null).length);

export type ItemDraft = Pick<
	MenuItem,
	| "sectionId"
	| "name"
	| "priceAmount"
	| "lunchPriceAmount"
	| "takeoutPriceAmount"
	| "deliveryPriceAmount"
	| "priceIncludesTax"
	| "isAlcohol"
	| "allergenStatus"
	| "allergens"
	| "mayContain"
	| "labels"
	| "isSignature"
	| "isPublished"
	| "listedFrom"
	| "listedUntil"
	| "servingSlots"
	| "serveFromMinute"
	| "serveUntilMinute"
	| "translations"
	| "dishCategory"
> & {
	description: string;
	priceNote: string;
	/** ランチの価格の欄を表示しているか。金額を入力する前と、ランチもディナーと同じ価格の料理を区別する */
	hasLunchPrice: boolean;
	media: readonly DraftMedia[];
	options: readonly DraftOption[];
	/** 登録できない金額を入力したままの価格の欄（AmountInput）と、入力した文字。修正するまで、値は入力を始める前のままとする */
	invalidAmounts: Readonly<Partial<Record<AmountKey, string>>>;
};
export type AmountKey = StorePriceKey | "takeoutPriceAmount" | "deliveryPriceAmount";
export type DraftOption = Omit<MenuOption, "priceDelta"> & {
	/** 行を削除しても、ほかの行の入力途中の文字が移らないようにするための名前。送信しない */
	key: string;
	/** 差額の大きさ。null は «サイズ・追加の行を追加したが、差額が未入力» */
	amount: number | null;
	/** 減算か。金額の符号から求めると、金額が空欄・0 円の間に選択が失われ、値引きが加算として登録される */
	isReduction: boolean;
	/** 差額に、登録できない金額を入力したままの文字 */
	invalidAmount: string | null;
};
/** 料理の価格との差。減算は負の値 */
export const priceDeltaOf = ({ amount, isReduction }: Pick<DraftOption, "amount" | "isReduction">): number =>
	amount ? (isReduction ? -amount : amount) : 0;
const optionDraftOf = ({ priceDelta, ...option }: MenuOption): DraftOption => ({
	...blankOption(),
	...option,
	amount: Math.abs(priceDelta),
	isReduction: priceDelta < 0,
});
export const blankOption = (): DraftOption => ({
	key: crypto.randomUUID(),
	kind: "size",
	name: "",
	amount: null,
	isReduction: false,
	servingSlot: null,
	invalidAmount: null,
});

/** 何も入力していない行。保存の対象から除く */
const isBlankOption = ({ name, amount }: DraftOption) => name.trim() === "" && amount === null;
/** 金額だけを入力した行。通知なしに除かず、名前を入力するまで保存しない */
export const lacksOptionName = (option: DraftOption): boolean => option.name.trim() === "" && option.amount !== null;

/** 続けて登録する場合に、直前の料理から引き継ぐ項目 */
type Carried = Pick<ItemDraft, "priceIncludesTax" | "isAlcohol" | "servingSlots" | "isPublished">;
export const emptyDraft = (sectionId: string | null, like?: Carried): ItemDraft => ({
	sectionId,
	name: "",
	description: "",
	priceAmount: null,
	lunchPriceAmount: null,
	hasLunchPrice: false,
	takeoutPriceAmount: null,
	deliveryPriceAmount: null,
	priceIncludesTax: like?.priceIncludesTax ?? true,
	isAlcohol: like?.isAlcohol ?? false,
	priceNote: "",
	media: [],
	allergenStatus: "unchecked",
	allergens: [],
	mayContain: [],
	labels: [],
	isSignature: false,
	isPublished: like?.isPublished ?? true,
	listedFrom: null,
	listedUntil: null,
	servingSlots: like?.servingSlots ?? [],
	serveFromMinute: null,
	serveUntilMinute: null,
	translations: {},
	dishCategory: null,
	options: [],
	invalidAmounts: {},
});

export const draftOf = (item: MenuItem): ItemDraft => ({
	sectionId: item.sectionId,
	name: item.name,
	description: item.description ?? "",
	priceAmount: item.priceAmount,
	lunchPriceAmount: item.lunchPriceAmount,
	hasLunchPrice: item.lunchPriceAmount !== null,
	takeoutPriceAmount: item.takeoutPriceAmount,
	deliveryPriceAmount: item.deliveryPriceAmount,
	priceIncludesTax: item.priceIncludesTax,
	isAlcohol: item.isAlcohol,
	priceNote: item.priceNote ?? "",
	media: item.media.map(savedMedia),
	allergenStatus: item.allergenStatus,
	allergens: item.allergens,
	mayContain: item.mayContain,
	labels: item.labels,
	isSignature: item.isSignature,
	isPublished: item.isPublished,
	listedFrom: item.listedFrom,
	listedUntil: item.listedUntil,
	servingSlots: item.servingSlots,
	serveFromMinute: item.serveFromMinute,
	serveUntilMinute: item.serveUntilMinute,
	translations: item.translations,
	dishCategory: item.dishCategory,
	options: item.options.map(optionDraftOf),
	invalidAmounts: {},
});

/** 送信する形。片方だけでは意味が決まらない項目（アレルギー・提供の時刻・掲載期間）は組で持つ */
const toChange = (draft: ItemDraft) => ({
	media: { media: draft.media.flatMap((media) => media.input ?? []) },
	name: { name: draft.name.trim() },
	category: { dishCategoryId: draft.dishCategory?.id ?? null },
	price: savedPrices(draft),
	priceTax: { priceIncludesTax: draft.priceIncludesTax },
	priceNote: { priceNote: draft.priceNote.trim() || null },
	published: { isPublished: draft.isPublished },
	sectionId: { sectionId: draft.sectionId },
	slots: { servingSlots: [...draft.servingSlots].sort() },
	serveTime: { serveFromMinute: draft.serveFromMinute, serveUntilMinute: draft.serveUntilMinute },
	description: { description: draft.description.trim() || null },
	allergy: {
		allergenStatus: draft.allergenStatus,
		allergens: draft.allergenStatus === "listed" ? [...draft.allergens].sort() : [],
		mayContain: draft.allergenStatus === "listed" ? [...draft.mayContain].sort() : [],
	},
	options: {
		options: draft.options
			.filter((option) => !isBlankOption(option))
			.map((option) => ({
				kind: option.kind,
				name: option.name.trim(),
				priceDelta: priceDeltaOf(option),
				servingSlot: option.servingSlot,
			})),
	},
	takeoutPrice: { takeoutPriceAmount: draft.takeoutPriceAmount },
	deliveryPrice: { deliveryPriceAmount: draft.deliveryPriceAmount },
	alcohol: { isAlcohol: draft.isAlcohol },
	period: { listedFrom: draft.listedFrom, listedUntil: draft.listedUntil },
	labels: { labels: [...draft.labels].sort() },
	signature: { isSignature: draft.isSignature },
	languages: { translations: draft.translations },
});
export type DraftField = keyof ReturnType<typeof toChange>;

/** 画面を開いた時点から変わった項目 */
export function changedFields(before: ItemDraft, after: ItemDraft): DraftField[] {
	const [was, now] = [toChange(before), toChange(after)];
	return (Object.keys(now) as DraftField[]).filter((key) => JSON.stringify(was[key]) !== JSON.stringify(now[key]));
}
export function changeOf(draft: ItemDraft, fields: readonly DraftField[]): MenuItemChange {
	const all = toChange(draft);
	return Object.assign({}, ...fields.map((field) => all[field])) as MenuItemChange;
}

// ---- 登録できない金額を入力したままの価格 ----

const keysOf = (invalidAmounts: ItemDraft["invalidAmounts"]) => Object.keys(invalidAmounts) as AmountKey[];
/** 価格の入力。isInvalid は、登録できない金額を入力したままの状態。text は入力した文字（AmountInput の onChange） */
export const enterAmount = (
	{ invalidAmounts }: Pick<ItemDraft, "invalidAmounts">,
	key: AmountKey,
	value: number | null,
	isInvalid: boolean,
	text: string,
): Partial<ItemDraft> => {
	const { [key]: _old, ...rest } = invalidAmounts;
	return { [key]: value, invalidAmounts: isInvalid ? { ...rest, [key]: text } : rest };
};
/** 提供する時間帯の変更などで欄が無くなると、入力途中の文字も消える。その欄を、登録できない金額を入力したままとして扱わない */
export function withoutHiddenInvalidAmounts(draft: ItemDraft): ItemDraft {
	const shown: readonly AmountKey[] = [...shownPriceKeys(draft), "takeoutPriceAmount", "deliveryPriceAmount"];
	const invalidAmounts = Object.fromEntries(
		Object.entries(draft.invalidAmounts).filter(([key]) => shown.includes(key as AmountKey)),
	);
	const isSame = keysOf(invalidAmounts).length === keysOf(draft.invalidAmounts).length;
	return isSame ? draft : { ...draft, invalidAmounts };
}
/** 登録できない金額を入力したままの欄を、保存済みの価格に置き換えた内容。保存の前の説明と、誤りの判定に使う */
export const readableOf = (draft: ItemDraft, saved: ItemDraft): ItemDraft => ({
	...draft,
	...Object.fromEntries(keysOf(draft.invalidAmounts).map((key) => [key, saved[key]])),
});
const FIELD_OF = {
	priceAmount: "price",
	lunchPriceAmount: "price",
	takeoutPriceAmount: "takeoutPrice",
	deliveryPriceAmount: "deliveryPrice",
} as const satisfies Record<AmountKey, DraftField>;
/** 登録できない金額を入力したままの項目。1 つでもある間は保存しない */
export const invalidAmountFieldsOf = ({
	invalidAmounts,
	options,
}: Pick<ItemDraft, "invalidAmounts" | "options">): DraftField[] => [
	...new Set([
		...keysOf(invalidAmounts).map((key) => FIELD_OF[key]),
		...(options.some(({ invalidAmount }) => invalidAmount !== null) ? (["options"] as const) : []),
	]),
];

/** 項目が、入力途中の値のどの欄に当たるか */
const FIELD_KEYS: Readonly<Record<DraftField, readonly (keyof ItemDraft)[]>> = {
	media: ["media"],
	name: ["name"],
	category: ["dishCategory"],
	price: ["priceAmount", "lunchPriceAmount", "hasLunchPrice"],
	priceTax: ["priceIncludesTax"],
	priceNote: ["priceNote"],
	published: ["isPublished"],
	sectionId: ["sectionId"],
	slots: ["servingSlots"],
	serveTime: ["serveFromMinute", "serveUntilMinute"],
	description: ["description"],
	allergy: ["allergenStatus", "allergens", "mayContain"],
	options: ["options"],
	takeoutPrice: ["takeoutPriceAmount"],
	deliveryPrice: ["deliveryPriceAmount"],
	alcohol: ["isAlcohol"],
	period: ["listedFrom", "listedUntil"],
	labels: ["labels"],
	signature: ["isSignature"],
	languages: ["translations"],
};
/** base に、draft の指定した項目だけを重ねる */
export const withFields = (base: ItemDraft, draft: ItemDraft, fields: readonly DraftField[]): ItemDraft => ({
	...base,
	...Object.fromEntries(fields.flatMap((field) => FIELD_KEYS[field].map((key) => [key, draft[key]]))),
});

/** 見本に価格として表示する項目。税の区分と補足によって、同じ金額でも表示が変わる */
const SHOWN_PRICES: readonly DraftField[] = ["price", "priceTax", "priceNote", "takeoutPrice", "deliveryPrice"];
/**
 * お客様への表示の見本の内容。金額の欄のどれかに誤り・未入力・未選択がある間は、価格の全体を保存済みの内容にする
 * （一方の時間帯だけを置き換えると、どこにも登録されない組み合わせになる）。価格と 1 組の時間帯も同じとする。
 * サイズ・追加の金額に誤りがある間は、サイズ・追加を保存済みの内容にする。
 * 登録前（isNew）は保存済みの内容が無いため、価格を表示せず、時間帯は入力した内容のままとする
 */
export function previewOf(
	readable: ItemDraft,
	saved: ItemDraft,
	{ hasPriceProblem, isNew }: { hasPriceProblem: boolean; isNew: boolean },
): ItemDraft {
	const hasOptionProblem = invalidAmountFieldsOf(readable).includes("options");
	return withFields(readable, saved, [
		...(hasPriceProblem ? [...SHOWN_PRICES, ...(isNew ? [] : (["slots"] as const))] : []),
		...(hasOptionProblem ? (["options"] as const) : []),
	]);
}

/**
 * 1 組で意味が決まる項目。時間帯を変えると、どの時間帯の価格かが変わるため、片方ずつ別の担当者の値にしない。
 */
const JOINED: readonly (readonly DraftField[])[] = [["slots", "price"]];
/** 自分の変更と、ほかの担当者の変更が重なった項目。1 組の項目は、片方ずつの変更でも組の全体を重複とする */
export function clashingFields(mine: readonly DraftField[], theirs: readonly DraftField[]): DraftField[] {
	const clashing = new Set(theirs.filter((field) => mine.includes(field)));
	for (const joined of JOINED)
		if (joined.some((field) => mine.includes(field)) && joined.some((field) => theirs.includes(field)))
			joined.filter((field) => mine.includes(field) || theirs.includes(field)).forEach((field) => clashing.add(field));
	return [...clashing];
}

export type DraftProblem =
	| "needName"
	| "needCategory"
	| "needMediaCategory"
	| "needPrice"
	| "mediaFailed"
	| "mediaSending"
	| "needAllergens"
	| "needOptionName"
	| "serveBoth"
	| "serveOrder"
	| "periodOrder";
export const needsCategory = ({ isPublished, media }: Pick<ItemDraft, "isPublished" | "media">): boolean =>
	isPublished || media.length > 0;
export function problemsOf(draft: ItemDraft): Partial<Record<DraftField, DraftProblem>> {
	const { serveFromMinute: from, serveUntilMinute: until, listedFrom, listedUntil } = draft;
	const isUnsent = draft.media.some((media) => !media.input);
	return {
		...(isUnsent && { media: draft.media.some((media) => media.error) ? "mediaFailed" : "mediaSending" }),
		...(draft.name.trim() === "" && { name: "needName" }),
		// 種類は、公開する料理と、写真・動画を登録する料理に必要（API の検査と同じ。写真・動画は料理の種類ごとに保存する）
		...(!draft.dishCategory &&
			needsCategory(draft) && { category: draft.isPublished ? "needCategory" : "needMediaCategory" }),
		...(lacksDinnerPrice(draft) && { price: "needPrice" }),
		...(draft.allergenStatus === "listed" &&
			draft.allergens.length + draft.mayContain.length === 0 && { allergy: "needAllergens" }),
		...(draft.options.some(lacksOptionName) && { options: "needOptionName" }),
		...((from === null) !== (until === null) && { serveTime: "serveBoth" }),
		...(from !== null && until !== null && from >= until && { serveTime: "serveOrder" }),
		...(listedFrom !== null && listedUntil !== null && listedFrom > listedUntil && { period: "periodOrder" }),
	};
}
