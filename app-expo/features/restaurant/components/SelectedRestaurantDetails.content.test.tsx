/*
#2404 店舗詳細に «何を・どの条件で» 出すかを固定する。

守るもの
- 下の主な操作は 1 つ。予約を受ける店では «予約する»、ほかは «Google マップで開く»。決まるまでは出さない
- 情報を持たない店で、見出しだけ・空の枠だけを残さない
- 料理の並び順・表紙は API の値のまま。0 件と、読み込めなかったことを区別する
*/
import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import type { GetRestaurantProfileResponse } from "@shared/api/v1/res";
import type { PublicCoupon } from "@shared/contracts/coupons";
import type { DishCardSummary, RestaurantDishes } from "@shared/contracts/dishes";
import type { GuestDish } from "@shared/domain/dishCards";
import type { RestaurantEntry } from "@/stores/useRestaurantStore";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
let mockLocale = "ja-JP";
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: mockLocale }) }));
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ lightImpact: jest.fn(), selectionChanged: jest.fn() }),
}));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
const mockShowSnackbar = jest.fn();
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: mockShowSnackbar }) }));
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("expo-image", () => ({ Image: "Image" }));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("expo-linear-gradient", () => ({
	LinearGradient: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: () => null }));
jest.mock("@/components/SkeletonShimmer", () => ({ SkeletonShimmer: () => null }));
const mockShowMap = jest.fn();
jest.mock("@/features/maps/hooks/useMapsEmbedModal", () => ({
	useMapsEmbedModal: () => ({ showMapsEmbedModal: mockShowMap }),
}));
jest.mock("@/lib/googlePlaces", () => ({
	...jest.requireActual("@/lib/googlePlaces"),
	getGoogleMapsLink: jest.fn(async () => ({ mapUrl: "https://maps.google.com/?q=test", canOpen: true })),
}));
jest.mock("@/features/restaurant/components/ReportRestaurantSheet", () => ({ ReportRestaurantSheet: () => null }));
const mockSetString = jest.fn(async (_text: string) => {});
jest.mock("expo-clipboard", () => ({ setStringAsync: (text: string) => mockSetString(text) }));
const mockOpenUrl = jest.fn(async (_url: string) => {});
jest.mock("expo-linking", () => ({ openURL: (url: string) => mockOpenUrl(url) }));
const mockOpenExternalUrl = jest.fn(async (_url: string) => {});
jest.mock("@/lib/openExternalUrl", () => ({ openExternalUrl: (url: string) => mockOpenExternalUrl(url) }));

import { EMPTY_STORE_PAGE, type StorePage } from "@/features/restaurant/storePage";
import i18n from "@/lib/i18n";
import { SelectedRestaurantDetails } from "./SelectedRestaurantDetails";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "restaurant-42";
const ADDRESS = "東京都渋谷区道玄坂1-2-3";
const buildEntry = (restaurant: Record<string, unknown> = {}) =>
	({
		restaurant: { id: ID, name: "麺屋 はる", google_place_id: "place-1", address: ADDRESS, ...restaurant },
		meta: { averageRating: 0, reviewCount: 0, totalCents: 0, maxEndDate: null },
	}) as unknown as RestaurantEntry;

const PROFILE: GetRestaurantProfileResponse = {
	address: ADDRESS,
	phone: { e164: "+81300001234", display: "03-0000-1234" },
	links: [{ kind: "instagram", url: "https://www.instagram.com/shop" }],
	mapCenter: { lat: 35.6581, lng: 139.6975 },
	isManagedByStore: true,
	isClosed: false,
};
const card = (name: string, extra: Partial<DishCardSummary> = {}): DishCardSummary => ({
	id: `card-${name}`,
	type: "posts",
	menuItemId: null,
	dishId: "d",
	dishCategoryId: "Q1",
	name,
	price: null,
	rating: null,
	cover: {
		dishMediaId: `media-${name}`,
		thumbnailUrl: `https://cdn/${name}`,
		isVideo: false,
		origin: "guest",
		isSponsored: false,
	},
	mediaCount: 1,
	servingSlots: [],
	isDrink: false,
	isSoldOut: false,
	soldOutSlots: [],
	...extra,
});
const price = (amount: number | null, note: string | null = null) => ({
	amount,
	lunch: null,
	currency: "JPY",
	isFrom: false,
	note,
});
const priceOnly = (name: string, extra: Partial<GuestDish> = {}) =>
	({
		id: name,
		name,
		price: price(380),
		servingSlots: [],
		isDrink: false,
		isSoldOut: false,
		allergens: { status: "unchecked", contains: [], mayContain: [], checkedMs: null },
		...extra,
	}) as unknown as GuestDish;
const RAMEN = card("ラーメン", { type: "registered", price: price(900) });
const NONE: RestaurantDishes = { cards: [], priceList: [], filters: [] };
const mockReload = jest.fn();
const loaded = (data: RestaurantDishes | null, error: unknown = null) => ({
	data,
	error,
	isLoading: false,
	isStale: false,
	reload: mockReload,
});
const COUPON: PublicCoupon = {
	id: "c1",
	title: "生ビール1杯無料",
	benefitKind: "item",
	benefitMinor: null,
	percentBp: null,
	currency: "JPY",
	minSpendMinor: 3000,
	perPartyLimit: 1,
	audience: "all",
	reuseDays: 0,
	validFrom: "2027-01-01",
	validUntil: "2027-01-31",
};
const OPEN: StorePage = { ...EMPTY_STORE_PAGE, canReserve: true, today: "2027-01-02", timeZone: "Asia/Tokyo" };

let tree: TestRenderer.ReactTestRenderer | undefined;
const render = async (props: Partial<React.ComponentProps<typeof SelectedRestaurantDetails>> = {}) => {
	await act(async () => tree?.unmount());
	await act(async () => {
		tree = TestRenderer.create(
			<SelectedRestaurantDetails
				restaurantEntry={buildEntry()}
				profile={PROFILE}
				dishes={loaded({ ...NONE, cards: [RAMEN] })}
				{...props}
			/>,
		);
	});
	return tree!;
};
const has = (testID: string) => tree!.root.findAll((node) => node.props?.testID === testID).length > 0;
const press = async (testID: string) => {
	await act(async () => {
		await tree!.root.findAll((node) => node.props?.testID === testID && node.props?.onPress)[0].props.onPress();
	});
};
const textOf = (node: TestRenderer.ReactTestInstance): string =>
	node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const allText = () =>
	tree!.root
		.findAll((node) => (node.type as unknown) === "Text")
		.map(textOf)
		.join("\n");
const images = () =>
	tree!.root.findAll((node) => (node.type as unknown) === "Image").map((node) => node.props.source.uri);

beforeEach(() => {
	jest.clearAllMocks();
	mockLocale = "ja-JP";
	i18n.locale = "ja-JP";
});
afterEach(async () => {
	await act(async () => tree?.unmount());
	tree = undefined;
});

describe("下に固定する主な操作は 1 つ", () => {
	it("予約を受ける店は «予約する» を、最初に空いている日で始める。地図は店の情報の小さい操作にし、電話は店舗情報に置く", async () => {
		const firstOpen = { date: "2027-01-08", partySize: 2 };
		await render({ page: { ...OPEN, firstOpen }, fromPostId: "post-1" });
		expect(has("restaurant-detail-google-maps-button")).toBe(true);
		expect(has("restaurant-detail-call-button")).toBe(false);

		await press("restaurant-detail-reserve-button");
		expect(mockPush).toHaveBeenCalledWith({
			pathname: "/[locale]/restaurant/[restaurantId]/reserve",
			params: { locale: "ja-JP", restaurantId: ID, date: "2027-01-08", party: "2", post: "post-1" },
		});
	});

	it("予約を受けない店は «Google マップで開く»。電話は店の情報の小さい操作にする", async () => {
		await render();
		expect(has("restaurant-detail-reserve-button")).toBe(false);
		await press("restaurant-detail-google-maps-button");
		expect(mockShowMap).toHaveBeenCalledTimes(1);
		await press("restaurant-detail-call-button");
		expect(mockOpenUrl).toHaveBeenCalledWith("tel:+81300001234");
	});

	it("決まるまでは、場所だけを取り、操作も料理も出さない（押す直前に別のものへ変わらない）", async () => {
		await render({ isPending: true });
		expect(has("restaurant-detail-footer")).toBe(true);
		expect(has("restaurant-dishes-loading")).toBe(true);
		for (const id of [
			"restaurant-detail-google-maps-button",
			"restaurant-detail-call-button",
			"restaurant-review-tile",
		])
			expect(has(id)).toBe(false);
	});

	it("ネット予約を止めている店は、理由と «電話で予約する» を出す。電話が無ければ理由だけ", async () => {
		const page = { ...EMPTY_STORE_PAGE, closedReason: "現在、ネット予約を停止しています" };
		await render({ page });
		expect(allText()).toContain(page.closedReason);
		expect(has("restaurant-detail-reserve-button")).toBe(false);
		expect(has("restaurant-detail-call-button")).toBe(false);
		await press("restaurant-detail-call");
		expect(mockOpenUrl).toHaveBeenCalledTimes(1);

		await render({ page, profile: { ...PROFILE, phone: null } });
		expect(allText()).toContain(page.closedReason);
		expect(has("restaurant-detail-call")).toBe(false);
	});

	it("電話を掛けられない端末では、番号をコピーして知らせる", async () => {
		mockOpenUrl.mockRejectedValueOnce(new Error("no telephony"));
		await render();
		await press("restaurant-detail-call-button");
		expect(mockSetString).toHaveBeenCalledWith("03-0000-1234");
		expect(mockShowSnackbar).toHaveBeenCalledTimes(1);
	});
});

describe("この店の料理", () => {
	it("API の順のまま並べ、先頭の料理の写真を店のサムネイルにする。投稿と登録した料理を 1 つの一覧にする", async () => {
		const posted = card("餃子", { rating: { average: 4.2, count: 3 }, mediaCount: 3 });
		await render({ dishes: loaded({ ...NONE, cards: [posted, RAMEN] }) });
		expect(images()).toEqual(["https://cdn/餃子", "https://cdn/餃子", "https://cdn/ラーメン"]);
		expect(allText()).toMatch(/餃子[\s\S]*4\.2[\s\S]*ラーメン[\s\S]*￥900/);
		expect(has("restaurant-dish-origin-guest")).toBe(false);
	});

	it("出所は «店舗» «店舗が追加» だけを付け、«公式» «PR» とは書かない", async () => {
		const from = (name: string, origin: "store" | "added") =>
			card(name, { cover: { ...RAMEN.cover, origin, isSponsored: true } });
		await render({ dishes: loaded({ ...NONE, cards: [from("a", "store"), from("b", "added")] }) });
		expect(allText()).toMatch(/店舗\n[\s\S]*店舗が追加/);
		expect(allText()).not.toMatch(/公式|PR/);
	});

	it("売り切れを写真に重ねる。昼だけ・夜だけの売り切れは、一覧には出さない", async () => {
		await render({ dishes: loaded({ ...NONE, cards: [{ ...RAMEN, soldOutSlots: ["lunch"] }] }) });
		expect(has("restaurant-dish-sold-out")).toBe(false);
		await render({ dishes: loaded({ ...NONE, cards: [{ ...RAMEN, isSoldOut: true }] }) });
		expect(has("restaurant-dish-sold-out")).toBe(true);
	});

	it("金額が無い料理は条件の文を出し、どちらも無ければ価格の行を出さない", async () => {
		await render({ dishes: loaded({ ...NONE, cards: [card("刺身", { price: price(null, "時価") })] }) });
		expect(allText()).toContain("時価");
		await render({ dishes: loaded({ ...NONE, cards: [card("刺身", { price: price(null) })] }) });
		expect(allText()).not.toContain("価格は店舗にご確認ください");
	});

	it("写真の無い料理は価格の一覧に出す。品数は、絞り込んでも変わらない", async () => {
		const data: RestaurantDishes = {
			cards: [RAMEN],
			priceList: [
				{
					id: "s",
					name: "飲み物",
					dishes: [
						priceOnly("梅酒", { isDrink: true, price: price(null) }),
						priceOnly("枝豆", {
							servingSlots: ["dinner"],
							allergens: { status: "listed", contains: ["soybean", "wheat"], mayContain: [], checkedMs: 1 },
						}),
					],
				},
			],
			filters: ["dinner", "drink"],
		};
		await render({ dishes: loaded(data) });
		expect(allText()).toContain("3品");
		expect(allText()).toContain("アレルギー: 大豆・小麦");
		expect(allText()).toContain("価格は店舗にご確認ください");
		expect(allText()).toContain("価格はすべて税込です。アレルギーは店舗にご確認ください。");

		await press("restaurant-dishes-filter-drink");
		expect(has("restaurant-review-tile")).toBe(false);
		expect(allText()).toContain("梅酒");
		expect(allText()).not.toContain("枝豆");
		expect(allText()).toContain("3品");
		// 写真のある料理が無くても、価格の一覧があるので «まだ無い» とは書かない
		expect(has("restaurant-reviews-empty")).toBe(false);
	});

	it("価格の一覧の行を押すと、詳しい内容のシートを開く。アレルギーが未確認の料理では、必ず店舗への確認を案内する", async () => {
		const edamame = priceOnly("枝豆", {
			description: "丹波の黒枝豆です。",
			price: { ...price(350), lunch: { amount: 250, isFrom: false } },
			takeoutPrice: 360,
			deliveryPrice: null,
			serveFromMinute: 1020,
			serveUntilMinute: 1320,
			listedUntil: "2027-01-31",
			soldOutSlots: ["lunch"],
			options: [{ kind: "addition", name: "大盛り", priceDelta: 120, servingSlot: null }],
		});
		await render({ dishes: loaded({ ...NONE, priceList: [{ id: "s", name: null, dishes: [edamame] }] }) });
		expect(has("restaurant-dish-detail-sheet")).toBe(false);
		await press("restaurant-price-row");

		const sheet = () => textOf(tree!.root.findAll((node) => node.props?.testID === "restaurant-dish-detail-sheet")[0]);
		for (const text of [
			"枝豆",
			"ランチ ￥250",
			"ディナー ￥350",
			"本日のランチは売り切れました",
			"丹波の黒枝豆です。",
			"持ち帰り￥360",
			"17:00 – 22:00",
			"1月31日",
			"大盛り\u200E+￥120",
			"アレルギーは店舗にご確認ください。",
			"価格はすべて税込です。",
		])
			expect(sheet()).toContain(text);
		// 登録の無い項目は、行も見出しも出さない
		for (const text of ["配達", "サイズ"]) expect(sheet()).not.toContain(text);

		await press("restaurant-dish-detail-sheet-close");
		expect(has("restaurant-dish-detail-sheet")).toBe(false);
	});

	it("確認済みのアレルギーは、含むもの・混入の可能性・使用していないことを区別して書く", async () => {
		const open = async (allergens: Partial<GuestDish["allergens"]>) => {
			const dish = priceOnly("冷奴", {
				allergens: { status: "listed", contains: [], mayContain: [], checkedMs: 1, ...allergens },
				takeoutPrice: null,
				deliveryPrice: null,
				serveFromMinute: null,
				serveUntilMinute: null,
				soldOutSlots: [],
				options: [],
			});
			await render({ dishes: loaded({ ...NONE, priceList: [{ id: "s", name: null, dishes: [dish] }] }) });
			await press("restaurant-price-row");
			return textOf(tree!.root.findAll((node) => node.props?.testID === "restaurant-dish-detail-allergens")[0]);
		};
		expect(await open({ contains: ["soybean"], mayContain: ["shrimp"] })).toBe("アレルギー: 大豆混入の可能性: えび");
		expect(await open({ status: "none" })).toBe("アレルギー29品目は使用していません（店舗の登録内容）。");
		// 品目の登録が無い場合は、使用していないとは書かない
		expect(await open({})).toBe("アレルギーは店舗にご確認ください。");
	});

	it("0 件なら «食べたを記録» を出す。料理が無い店のサムネイルは店の画像を使う", async () => {
		await render({
			dishes: loaded(NONE),
			restaurantEntry: buildEntry({ imageUrls: { sm: "s", md: "https://cdn/store" } }),
		});
		expect(images()).toEqual(["https://cdn/store"]);
		expect(has("restaurant-reviews-empty")).toBe(true);
		await press("restaurant-reviews-empty-action");
		expect(mockPush).toHaveBeenCalledWith({
			pathname: "/[locale]/restaurant/[restaurantId]/review",
			params: { locale: "ja-JP", restaurantId: ID },
		});
	});

	it.each([
		["予約を受けない店", EMPTY_STORE_PAGE],
		["予約を受ける店", OPEN],
	])("読み込めなかったときは、0 件と区別し、理由と «再試行» を出す（%s）", async (_name, page) => {
		await render({ dishes: loaded(null, { code: "network_error" }), page });
		expect(has("restaurant-reviews-empty")).toBe(false);
		expect(allText()).toContain("インターネットに接続されていません");
		await press("restaurant-dishes-error-retry");
		expect(mockReload).toHaveBeenCalledTimes(1);
	});
});

describe("クーポンと店の情報", () => {
	it("券に、内容・必要な会計額・期限・ほかの件数を書き、押すと全件の条件を出す", async () => {
		await render({ page: { ...OPEN, coupons: [COUPON, { ...COUPON, id: "c2", title: "デザート1品無料" }] } });
		for (const text of ["生ビール1杯無料", "会計￥3,000以上", "1月31日まで", "ほか1件"])
			expect(allText()).toContain(text);
		expect(allText()).not.toContain("デザート1品無料");

		await press("restaurant-detail-coupon");
		expect(allText()).toContain("デザート1品無料");
		expect(allText()).toContain("予約の手続きの中で選べます。");
	});

	it("住所・電話・SNS・お知らせ・写真は «店舗情報» を押した後に出す。外へ出る操作は 1 回ずつ店の分析へ送る", async () => {
		const onStoreAction = jest.fn();
		const image = { thumbUrl: "https://cdn/inside", mediumUrl: "m", focal: { x: 50, y: 50 } };
		const page = {
			...OPEN,
			news: [{ id: "n", title: "年始の営業", body: null, image: null }],
			photos: [{ id: "p", caption: "店内", image }],
		} as unknown as StorePage;
		await render({ page, onStoreAction });
		expect(allText()).not.toContain(ADDRESS);
		expect(images()).not.toContain("https://cdn/inside");

		await press("restaurant-detail-info");
		for (const text of [ADDRESS, "03-0000-1234", "@shop", "年始の営業"]) expect(allText()).toContain(text);
		await press("restaurant-detail-address");
		expect(mockSetString).toHaveBeenCalledWith(ADDRESS);
		expect(allText()).toContain("住所をコピーしました");
		await press("restaurant-detail-social-instagram");
		expect(mockOpenExternalUrl).toHaveBeenCalledWith("https://www.instagram.com/shop");
		await press("restaurant-detail-phone");
		expect(onStoreAction.mock.calls).toEqual([["site_open"], ["phone_call"]]);

		await press("restaurant-detail-info");
		await press("restaurant-detail-photo");
		expect(mockPush).toHaveBeenCalledWith({
			pathname: "/[locale]/restaurant/[restaurantId]/photos",
			params: { locale: "ja-JP", restaurantId: ID, initialIndex: "0" },
		});
	});

	it("情報がほぼ無い店では、空の項目を残さない", async () => {
		await render({ restaurantEntry: buildEntry({ address: null }), profile: null, dishes: loaded(NONE) });
		for (const id of ["restaurant-detail-info", "restaurant-opening-hours", "restaurant-detail-coupon"])
			expect(has(id)).toBe(false);
		// 残るのは、地図への道と «情報の誤りを報告»
		expect(has("restaurant-detail-google-maps-button")).toBe(true);
		expect(has("restaurant-detail-report-button")).toBe(true);
	});

	it("店の情報の一部を取得できないときは、1 か所に理由と «再試行» を出す", async () => {
		const onRetry = jest.fn();
		await render({ hasFailed: true, onRetry });
		expect(allText()).toContain("店舗の情報を読み込めませんでした。");
		await press("restaurant-detail-load-retry");
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("閉店した店は、営業時間・価格の一覧・絞り込み・店舗情報を出さず、料理の投稿と誤りの報告を残す", async () => {
		const span = { opensAt: "17:00", closesAt: "23:00", crossesMidnight: false };
		await render({
			profile: { ...PROFILE, isClosed: true },
			openingHours: { days: [{ dayOfWeek: 1, spans: [span] }], sources: ["owner"], fetchedAt: null },
			dishes: loaded({
				cards: [RAMEN],
				priceList: [{ id: "s", name: "酒", dishes: [priceOnly("梅酒", { isDrink: true })] }],
				filters: ["drink"],
			}),
		});
		expect(allText()).toContain("1品");
		for (const id of ["restaurant-detail-closed", "restaurant-review-tile", "restaurant-detail-report-button"])
			expect(has(id)).toBe(true);
		for (const id of [
			"restaurant-opening-hours",
			"restaurant-price-list",
			"restaurant-dishes-filter-drink",
			"restaurant-detail-info",
			"restaurant-detail-call-button",
		])
			expect(has(id)).toBe(false);
	});

	it("右から左へ書く言語では、この画面の並びを逆にする", async () => {
		mockLocale = "ar-SA";
		await render();
		const hasRtl = tree!.root.findAll((node) => [node.props?.style].flat(9).some((s) => s?.direction === "rtl"));
		expect(hasRtl.length).toBeGreaterThan(0);
	});
});
