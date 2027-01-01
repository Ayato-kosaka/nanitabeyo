import type {
	CreateItemsInput,
	DeletedItem,
	DishCategoryChoice,
	ItemPost,
	ItemPostCounts,
	ItemPosts,
	LayoutInput,
	LinkedPost,
	MenuCatalog,
	MenuMediaInput,
	MenuItemChange,
	StockInput,
	UpdateItemsInput,
} from "@shared/contracts/menus";
import type { MenuReading } from "@shared/contracts/menuReading";
import type { MenuVideoUpload, UploadedMenuPhoto } from "@shared/contracts/storeMedia";
import type { AddVideoInput, StoreVideo, VideoPreview } from "@shared/contracts/storeVideos";
import {
	stockColumns,
	stockOf,
	type MenuItem,
	type MenuMedia,
	type ServingSlot,
	type VideoStatus,
} from "@shared/domain/menu";
import type { Page, Route } from "@playwright/test";
import { TODAY } from "./test";

/**
 * #2246 料理の API の代わり。`catalogOf` は表示だけの試験（screens.spec.ts）が、`openDishes` は登録・変更まで行う試験
 * （dishes.spec.ts）が使う。登録した内容を保持し、本物の API と同じ形と同じ誤りを返す。
 */
const NOW_MS = Date.parse(`${TODAY}T19:10:00+09:00`);
const DAY_MS = 86_400_000;
export const LONG_NAME = "北海道厚岸産の牡蠣と季節の根菜の土手鍋、自家製の白味噌と柚子胡椒を添えて（2 名様から）";
export const idOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** 料理の写真は 9:16 で返る */
const portrait = (color: string) =>
	`data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='16'%3E%3Crect width='9' height='16' fill='%23${color}'/%3E%3C/svg%3E`;
const COLORS = ["b98a5a", "8a5a3c", "c9a26b", "6f7d4e", "a8553f"];
export const pictureOf = (n: number): string => portrait(COLORS[n % COLORS.length]!);

const DISHES: readonly [name: string, category: string, price: number | null][] = [
	["刺身の盛り合わせ", "刺身", 1480],
	["牡蠣の土手鍋", "鍋料理", 1980],
	["鶏の唐揚げ", "唐揚げ", 680],
	["だし巻き卵", "卵焼き", 580],
	["本日の焼き魚", "焼き魚", null],
	["焼き鳥の盛り合わせ", "焼き鳥", 1180],
	["つくね", "つくね", 220],
	["鯛の土鍋ご飯", "釜飯", 1680],
	["揚げ出し豆腐", "揚げ出し豆腐", 520],
	["ポテトサラダ", "ポテトサラダ", 460],
];
const CATEGORIES: readonly DishCategoryChoice[] = DISHES.map(([, name], index) => ({ id: `Q${index + 1}`, name }));
export const categoryOf = (name: string): DishCategoryChoice => CATEGORIES.find((one) => one.name === name)!;

export const mediaOf = (n: number, video?: { status: VideoStatus; durationMs: number | null }): MenuMedia => ({
	id: idOf(20_000 + n),
	kind: video ? "video" : "photo",
	thumbnailUrl: pictureOf(n),
	imageUrl: pictureOf(n),
	video: video ?? null,
});
const blankItem = (id: string, name: string): MenuItem => ({
	id,
	sectionId: null,
	name,
	description: null,
	priceAmount: null,
	lunchPriceAmount: null,
	takeoutPriceAmount: null,
	deliveryPriceAmount: null,
	priceCurrency: "JPY",
	priceIncludesTax: true,
	isAlcohol: false,
	priceNote: null,
	media: [],
	allergenStatus: "unchecked",
	allergens: [],
	mayContain: [],
	allergenCheckedMs: null,
	labels: [],
	isSignature: false,
	stock: "available",
	soldOutSlots: [],
	isPublished: false,
	listedFrom: null,
	listedUntil: null,
	servingSlots: [],
	serveFromMinute: null,
	serveUntilMinute: null,
	translations: {},
	dishCategory: null,
	options: [],
	sortOrder: 0,
	lockNo: 0,
});
const SECTIONS = [
	"おすすめ",
	"お造り",
	"焼き物",
	"揚げ物",
	"煮物・鍋",
	"ご飯もの",
	"一品料理",
	"ランチ",
	"コース外の単品",
	"飲み物",
];

/** 表示の種類（動画・売り切れ・非公開・期間・時間帯・未確定・長い名称）が 1 画面目に一通り入る並びにする */
function itemOf(index: number, sectionId: string, isAlone: boolean): MenuItem {
	const [name, category, price] = DISHES[index % DISHES.length]!;
	const round = Math.floor(index / DISHES.length);
	const at = isAlone ? -1 : index;
	return {
		...blankItem(idOf(1000 + index), at === 1 ? LONG_NAME : round === 0 ? name : `${name} ${round + 1}`),
		sectionId,
		description: index % 3 === 0 ? "提供まで 15 分ほどかかります" : null,
		priceAmount: price,
		priceNote: price === null ? "時価" : null,
		media:
			at === 2
				? [mediaOf(2), mediaOf(302, { status: "completed", durationMs: 18_000 }), mediaOf(303)]
				: at === 6
					? [mediaOf(6, { status: "processing", durationMs: 42_000 })]
					: index % 4 === 3
						? []
						: [mediaOf(index)],
		stock: at === 3 ? "today" : "available",
		soldOutSlots: at === 3 ? ["lunch", "dinner"] : [],
		isPublished: at % 10 !== 5 && at % 40 !== 7,
		listedFrom: at === 8 ? "2027-01-05" : null,
		listedUntil: at === 8 ? "2027-02-28" : null,
		servingSlots: at === 0 ? ["dinner"] : at === 2 ? ["lunch", "dinner"] : at % 12 === 9 ? ["lunch"] : [],
		dishCategory: at % 40 === 7 ? null : categoryOf(category),
		sortOrder: index,
	};
}
export function catalogOf(count: number): MenuCatalog {
	const perSection = Math.max(1, Math.ceil(count / SECTIONS.length));
	const sections = SECTIONS.slice(0, count === 1 ? 1 : count === 0 ? 0 : SECTIONS.length).map((name, index) => ({
		id: idOf(100 + index),
		name,
		translations: {},
		sortOrder: index,
	}));
	return {
		sections,
		items: Array.from({ length: count }, (_, index) =>
			itemOf(index, sections[Math.floor(index / perSection)]!.id, count === 1),
		),
		tax: { standard: 1000, food: 800 },
		serviceDate: TODAY,
		pausedSlots: [],
		canPublish: true,
		isLinked: true,
	};
}

const guestPost = (n: number, category = categoryOf("唐揚げ")): ItemPost => ({
	id: idOf(30_000 + n),
	isAddedByStore: false,
	provider: null,
	url: null,
	thumbnailUrl: pictureOf(n + 1),
	dishName: category.name,
	dishCategoryId: category.id,
	playback: "playable",
	addedMs: NOW_MS - n * DAY_MS,
});
/** 店舗が追加し、料理に関連付けた SNS の投稿 */
export const addedPost = (n: number, category?: DishCategoryChoice): LinkedPost => ({
	...guestPost(n, category),
	isAddedByStore: true,
	provider: "instagram",
	url: `https://www.instagram.com/p/added-${n}/`,
	linkedBy: "store",
	linkedMs: NOW_MS - DAY_MS,
});
/** 1 枚のメニュー表から読み取った内容。確認が必要な行を含む */
export const READING: MenuReading = {
	reading: {
		isTaxIncluded: true,
		problem: null,
		items: [
			["焼き物", "ねぎま", 190],
			["焼き物", "つくね", 2200],
			["焼き物", "せせり", 210],
			["焼き物", "砂肝", 190],
			["揚げ物", "鶏の唐揚げ", 680],
			["揚げ物", "揚げ出し豆腐", null],
		].map(([section, name, price]) => ({
			section: section as string,
			name: name as string,
			description: null,
			price: price as number | null,
			priceWithTax: null,
			lunchPrice: null,
			servingSlots: [],
			priceNote: null,
			isAlcohol: false,
			isNameUnsure: name === "せせり",
			isPriceUnsure: false,
		})),
	},
	tax: { standard: 1000, food: 800 },
	warnings: [],
	isSample: false,
};

type Failure = { status: number; code: string; details?: object } | "cut";
export class FakeDishes {
	catalog: MenuCatalog;
	/** 受け取った書き込み。読み取りは含めない */
	readonly received: { method: string; path: string; body: unknown }[] = [];
	/** 次の 1 回の書き込みを失敗させる */
	private failure: { pattern: RegExp; failure: Failure; body: object } | null = null;
	posts: { linked: LinkedPost[]; candidates: ItemPost[] } = {
		linked: [{ ...guestPost(1), linkedBy: "author", linkedMs: NOW_MS - DAY_MS }],
		candidates: [guestPost(2), guestPost(3)],
	};
	/** お客様の投稿に付いているレビュー。投稿と同じく種類に付いているため、料理を別の種類に変更すると数えない */
	reviews = { count: 2, dishCategoryId: categoryOf("唐揚げ").id };
	reading: MenuReading = READING;
	/** n 番目に送信された写真の表示。操作動画では、送信した写真と同じものを返す */
	pictureOf = pictureOf;
	private deleted: MenuItem[] = [];
	private uploads = 0;

	constructor(count: number) {
		this.catalog = catalogOf(count);
	}
	/** body を渡すと、その値を含む書き込みだけを失敗させる */
	failOnce(pattern: RegExp, failure: Failure, { body = {} }: { body?: object } = {}): void {
		this.failure = { pattern, failure, body };
	}
	/** ほかの担当者が料理を変更したことにする */
	editByOthers(id: string, set: Partial<MenuItem>): void {
		this.replace((item) => (item.id === id ? { ...item, ...set, lockNo: item.lockNo + 1 } : item));
	}
	/** ほかの担当者が料理を削除したことにする */
	removeByOthers(id: string): void {
		this.deleted.push(...this.catalog.items.filter((item) => item.id === id));
		this.catalog = { ...this.catalog, items: this.catalog.items.filter((item) => item.id !== id) };
	}
	item = (name: string): MenuItem => this.catalog.items.find((item) => item.name === name)!;
	private categoryIdOf = (itemId: string): string | undefined =>
		this.catalog.items.find(({ id }) => id === itemId)?.dishCategory?.id;
	private replace(change: (item: MenuItem) => MenuItem): void {
		this.catalog = { ...this.catalog, items: this.catalog.items.map(change) };
	}
	private mediaFrom(input: readonly MenuMediaInput[], known: readonly MenuMedia[]): MenuMedia[] {
		return input.map((one, index) => {
			if ("id" in one) return known.find(({ id }) => id === one.id)!;
			const video = "videoPath" in one ? { status: "processing" as const, durationMs: null } : undefined;
			const url = this.pictureOf(Number(one.uploadPath.split("-").at(-1)));
			return { ...mediaOf(500 + this.uploads * 10 + index, video), thumbnailUrl: url, imageUrl: url };
		});
	}
	private apply(item: MenuItem, { isDeleted: _, media, dishCategoryId, ...set }: MenuItemChange): MenuItem {
		return {
			...item,
			...(set as Partial<MenuItem>),
			...(media && { media: this.mediaFrom(media as MenuMediaInput[], item.media) }),
			...(dishCategoryId !== undefined && {
				dishCategory: CATEGORIES.find(({ id }) => id === dishCategoryId) ?? null,
			}),
			lockNo: item.lockNo + 1,
		};
	}

	async handle(route: Route, path: string): Promise<void> {
		const request = route.request();
		const method = request.method();
		const query = new URL(request.url()).searchParams;
		const isJson = (request.headers()["content-type"] ?? "").includes("json");
		const body: unknown = isJson ? request.postDataJSON() : null;
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		const fail = (status: number, code: string, details: object = {}) =>
			route.fulfill({ status, json: { success: false, data: null, code, errorCode: code, details } });
		if (method !== "GET") {
			const isIncluded = (part: object) =>
				Object.entries(part).every(([key, value]) => (body as Record<string, unknown> | null)?.[key] === value);
			if (this.failure?.pattern.test(`${method} ${path}`) && isIncluded(this.failure.body)) {
				const { failure } = this.failure;
				this.failure = null;
				if (failure === "cut") return route.abort("internetdisconnected");
				return fail(failure.status, failure.code, failure.details);
			}
			this.received.push({ method, path, body });
		}
		const [, itemId, , postId] = path.match(/^\/menu-items\/([^/]+)\/posts(\/([^/]+))?$/) ?? [];
		if (itemId && method === "GET") return ok(postId === "counts" ? this.countsOf(itemId) : this.postsOf(itemId));
		if (itemId && postId) {
			const isChanged = method === "PUT" ? this.linkPost(postId) : this.unlinkPost(postId);
			return isChanged ? route.fulfill({ status: 204 }) : fail(404, "NOT_FOUND");
		}
		const [, sectionId] = path.match(/^\/menu-sections\/([^/]+)$/) ?? [];
		if (sectionId) {
			const isRemoving = method === "DELETE";
			const sections = this.catalog.sections
				.filter(({ id }) => !isRemoving || id !== sectionId)
				.map((section) => (section.id === sectionId ? { ...section, ...(body as object) } : section));
			this.catalog = { ...this.catalog, sections };
			// 見出しを削除しても、料理は見出しの無い料理として残る
			if (isRemoving) this.replace((item) => (item.sectionId === sectionId ? { ...item, sectionId: null } : item));
			return ok(isRemoving ? null : sections.find(({ id }) => id === sectionId));
		}
		switch (`${method} ${path}`) {
			case "GET /menu-items":
				return ok(this.catalog);
			case "POST /menu-items": {
				const items = (body as CreateItemsInput).items.map(({ id, name, ...set }, index) => ({
					...this.apply({ ...blankItem(id, name), sortOrder: this.catalog.items.length + index }, set),
					lockNo: 0,
				}));
				this.catalog = { ...this.catalog, items: [...this.catalog.items, ...items] };
				return ok({ items });
			}
			case "PATCH /menu-items": {
				const edits = (body as UpdateItemsInput).items;
				const known = [...this.catalog.items, ...this.deleted];
				// 削除した料理の変更は、版の確認より先に 404 とする（api の menu-items.service.ts の assertUnchanged と同じ）
				const isGone = edits.some(
					({ id, set }) =>
						!this.catalog.items.some((item) => item.id === id) &&
						set.isDeleted !== false &&
						!(set.isDeleted && Object.keys(set).length === 1),
				);
				if (isGone) return fail(404, "NOT_FOUND");
				const isStale = edits.some(
					({ id, lockNo }) => lockNo !== undefined && known.find((item) => item.id === id)?.lockNo !== lockNo,
				);
				if (isStale) return fail(409, "EDITED_BY_OTHERS");
				const items = edits.map(({ id, set }) => this.apply(known.find((item) => item.id === id)!, set));
				for (const { id, set } of edits) if (set.dishCategoryId) this.moveAddedPosts(id, set.dishCategoryId);
				const gone = new Set(edits.filter(({ set }) => set.isDeleted).map(({ id }) => id));
				const fresh = new Map(items.map((item) => [item.id, item]));
				this.deleted = [
					...this.deleted.filter(({ id }) => !fresh.has(id)),
					...items.filter(({ id }) => gone.has(id)).map((item) => ({ ...item, isPublished: false })),
				];
				const kept = this.catalog.items.map((item) => fresh.get(item.id) ?? item).filter(({ id }) => !gone.has(id));
				const restored = items.filter(({ id }) => !gone.has(id) && !kept.some((item) => item.id === id));
				this.catalog = { ...this.catalog, items: [...kept, ...restored] };
				return ok({ items: items.filter(({ id }) => !gone.has(id)) });
			}
			case "POST /menu-items/stock": {
				const { itemIds, state, slot = null } = body as StockInput;
				this.replace((item) => {
					if (!itemIds.includes(item.id)) return item;
					const dateOf = (one: ServingSlot) => (item.soldOutSlots.includes(one) ? TODAY : null);
					const {
						isAvailable,
						lunchSoldOutOn = dateOf("lunch"),
						dinnerSoldOutOn = dateOf("dinner"),
					} = stockColumns(state, TODAY, slot);
					const { servingSlots } = item;
					return { ...item, ...stockOf({ isAvailable, lunchSoldOutOn, dinnerSoldOutOn, servingSlots }, TODAY) };
				});
				return ok({ items: this.catalog.items.filter(({ id }) => itemIds.includes(id)) });
			}
			case "POST /menu-items/copy": {
				const [{ sourceId, id }] = (body as { items: [{ sourceId: string; id: string }] }).items;
				const source = this.catalog.items.find((item) => item.id === sourceId)!;
				const copy = { ...source, id, isPublished: false, lockNo: 0 };
				this.catalog = { ...this.catalog, items: [...this.catalog.items, copy] };
				return ok({ items: [copy] });
			}
			case "PUT /menu-items/layout": {
				const { groups, sectionIds } = body as LayoutInput;
				for (const { sectionId: to, itemIds } of groups ?? []) {
					this.replace((item) =>
						itemIds.includes(item.id) ? { ...item, sectionId: to, sortOrder: itemIds.indexOf(item.id) } : item,
					);
				}
				if (sectionIds) {
					const sections = this.catalog.sections.map((one) => ({ ...one, sortOrder: sectionIds.indexOf(one.id) }));
					this.catalog = { ...this.catalog, sections };
				}
				return ok(null);
			}
			case "GET /menu-items/deleted":
				return ok(this.deleted.map(({ id, name }) => ({ id, name, deletedMs: NOW_MS })) satisfies DeletedItem[]);
			case "POST /menu-sections": {
				const { id, name } = body as { id: string; name: string };
				if (this.catalog.sections.some((section) => section.name === name)) return fail(409, "SECTION_NAME_TAKEN");
				const section = { id, name, translations: {}, sortOrder: this.catalog.sections.length };
				this.catalog = { ...this.catalog, sections: [...this.catalog.sections, section] };
				return ok(section);
			}
			case "GET /dish-categories":
				return ok(CATEGORIES.filter(({ name }) => name.includes(query.get("q") ?? "")));
			case "POST /dish-categories/suggestions": {
				const { names } = body as { names: string[] };
				return ok(
					names.flatMap((name) => {
						const category = CATEGORIES.find((one) => name.includes(one.name));
						return category ? [{ name, category }] : [];
					}),
				);
			}
			case "POST /media/menu-photos":
				this.uploads += 1;
				return ok({
					uploadPath: `photo-${this.uploads}`,
					previewUrl: this.pictureOf(this.uploads),
					width: 1080,
					height: 1920,
					warnings: [],
				} satisfies UploadedMenuPhoto);
			case "POST /media/menu-videos":
				this.uploads += 1;
				return ok({
					videoPath: `video-${this.uploads}`,
					uploadUrl: `/fake-upload/video-${this.uploads}`,
					expiresMs: NOW_MS + DAY_MS,
				} satisfies MenuVideoUpload);
			case "POST /menu-readings":
				return ok(this.reading);
			case "POST /videos/preview":
				return ok({
					provider: "instagram",
					url: (body as { url: string }).url,
					title: "看板の唐揚げ",
					authorName: "灯り商店",
					thumbnailUrl: pictureOf(3),
					playback: "playable",
					isConfirmed: true,
					dishCategory: categoryOf("唐揚げ"),
					suggestedItemIds: [],
					isAdded: false,
				} satisfies VideoPreview);
			case "POST /videos": {
				const { url, menuItemIds = [], dishCategoryId = null } = body as AddVideoInput;
				return ok({
					id: idOf(40_000),
					provider: "instagram",
					url,
					thumbnailUrl: pictureOf(3),
					dishName: null,
					dishCategoryId,
					playback: "playable",
					menuItemIds,
					// 本人確認が完了していない店舗では、下書きに保存する
					draftReason: this.catalog.canPublish ? null : "pending",
					isGuestPost: false,
				} satisfies StoreVideo);
			}
		}
		return fail(404, "NOT_FAKED");
	}
	/** 投稿は料理の種類に付いているため、料理の種類を変更すると、お客様の投稿は変更前の種類に残る */
	private postsOf(itemId: string): ItemPosts {
		const categoryId = this.categoryIdOf(itemId);
		const ofSameKind = <T extends ItemPost>(all: T[]) => all.filter((one) => one.dishCategoryId === categoryId);
		return {
			linked: ofSameKind(this.posts.linked),
			candidates: { items: ofSameKind(this.posts.candidates), nextCursor: null },
		};
	}
	private countsOf(itemId: string): ItemPostCounts {
		const categoryId = this.categoryIdOf(itemId);
		if (!categoryId) return { guestPosts: 0, reviews: 0, addedPosts: 0 };
		const { linked } = this.postsOf(itemId);
		const addedPosts = linked.filter((post) => post.isAddedByStore).length;
		const reviews = this.reviews.dishCategoryId === categoryId ? this.reviews.count : 0;
		return { guestPosts: linked.length - addedPosts, addedPosts, reviews };
	}
	/** 店舗が追加した投稿は、新しい種類へ移る */
	private moveAddedPosts(itemId: string, dishCategoryId: string): void {
		const moved = new Set(this.postsOf(itemId).linked.filter((post) => post.isAddedByStore));
		const linked = this.posts.linked.map((post) => (moved.has(post) ? { ...post, dishCategoryId } : post));
		this.posts = { ...this.posts, linked };
	}
	private linkPost(postId: string): boolean {
		const { linked, candidates } = this.posts;
		const post = candidates.find(({ id }) => id === postId);
		if (!post) return linked.some(({ id }) => id === postId);
		this.posts = {
			linked: [...linked, { ...post, linkedBy: "store", linkedMs: NOW_MS }],
			candidates: candidates.filter((one) => one !== post),
		};
		return true;
	}
	/** 店舗が追加した投稿は、どの料理からも外すと非表示になり、候補にも戻らない */
	private unlinkPost(postId: string): boolean {
		const { linked, candidates } = this.posts;
		const post = linked.find(({ id }) => id === postId);
		if (!post) return false;
		this.posts = {
			linked: linked.filter((one) => one !== post),
			candidates: post.isAddedByStore ? candidates : [post, ...candidates],
		};
		return true;
	}
}

/** `openStore` の後に呼ぶ（後から登録した route が優先される） */
export async function openDishes(page: Page, count: number): Promise<FakeDishes> {
	const dishes = new FakeDishes(count);
	const paths =
		/\/v1\/business\/stores\/[^/]+(\/(?:menu-(?:items|sections|readings)|dish-categories|media\/menu-(?:photos|videos)|videos)(?:\/.*)?)$/;
	await page.route(
		(url) => paths.test(url.pathname),
		(route) => dishes.handle(route, paths.exec(new URL(route.request().url()).pathname)![1]!),
	);
	await page.route("**/fake-upload/**", (route) => route.fulfill({ status: 200, body: "" }));
	return dishes;
}
