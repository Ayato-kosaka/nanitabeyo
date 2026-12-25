/*
#2235 店舗詳細に «何を・どの条件で» 表示するかを固定する。

守るもの
- 店舗側の機能を使っていない店舗は、カードと「みんなの投稿」だけの基本形のまま
- 特典・店舗情報・メニュー・「予約する」は、登録がある店舗にだけ加わる
- 店舗の写真を一覧の上に大きく置かない。サムネイルは料理の投稿から取る
- 下端のボタンは「予約する」の 1 つだけ
*/
import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import type { GetRestaurantProfileResponse } from "@shared/api/v1/res";
import type { PublicMenus } from "@shared/contracts/menus";
import type { StorePage } from "@/features/restaurant/storePage";
import type { RestaurantEntry } from "@/stores/useRestaurantStore";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
let mockLocale = "ja-JP";
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: mockLocale }) }));
jest.mock("@/hooks/useHaptics", () => ({ useHaptics: () => ({ lightImpact: jest.fn() }) }));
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
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: jest.fn() }) }));
jest.mock("@/features/maps/hooks/useMapsEmbedModal", () => ({
	useMapsEmbedModal: () => ({ showMapsEmbedModal: jest.fn() }),
}));
jest.mock("@/features/restaurant/components/ReportRestaurantSheet", () => ({ ReportRestaurantSheet: () => null }));
const mockSetString = jest.fn(async (_text: string) => {});
jest.mock("expo-clipboard", () => ({ setStringAsync: (text: string) => mockSetString(text) }));
const mockOpenUrl = jest.fn(async (_url: string) => {});
jest.mock("expo-linking", () => ({ openURL: (url: string) => mockOpenUrl(url) }));
const mockOpenExternalUrl = jest.fn(async (_url: string) => {});
jest.mock("@/lib/openExternalUrl", () => ({ openExternalUrl: (url: string) => mockOpenExternalUrl(url) }));

import { SelectedRestaurantDetails } from "./SelectedRestaurantDetails";
import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import { mapReviewsKey } from "@/features/map/constants";
import i18n from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "restaurant-42";
const buildEntry = (restaurant: Record<string, unknown> = {}) =>
	({
		restaurant: {
			id: ID,
			name: "麺屋 はる",
			google_place_id: "place-1",
			latitude: 35.6581,
			longitude: 139.6975,
			address: "東京都渋谷区道玄坂1-2-3",
			...restaurant,
		},
		meta: { averageRating: 0, reviewCount: 0, totalCents: 0, maxEndDate: null },
	}) as unknown as RestaurantEntry;

const PROFILE: GetRestaurantProfileResponse = {
	address: "東京都渋谷区道玄坂1-2-3",
	phone: { e164: "+81300001234", display: "03-0000-1234" },
	links: [{ kind: "instagram", url: "https://www.instagram.com/shop" }],
	mapCenter: { lat: 35.6581, lng: 139.6975 },
	isManagedByStore: false,
	isClosed: false,
};
const item = (id: string, name: string, over: Record<string, unknown> = {}) => ({
	id,
	name,
	description: null,
	price: 580,
	currency: "JPY",
	priceNote: null,
	photos: [],
	image: null,
	isSoldOut: false,
	serveFromMinute: null,
	serveUntilMinute: null,
	labels: [],
	isSignature: false,
	allergens: { status: "listed", contains: [], mayContain: [], checkedMs: null },
	options: [],
	videoIds: [],
	...over,
});
const PHOTO_ITEM = item("m1", "つくね", {
	photos: [{ id: "x1", thumbnailUrl: "https://cdn/m1", imageUrl: "https://cdn/m1l" }],
});
const menusOf = (...items: unknown[]) =>
	({
		updatedMs: 1,
		menus: [
			{
				id: "menu",
				kind: "dinner",
				name: "ディナー",
				description: null,
				validUntil: null,
				sections: [{ id: "s", name: "一品", items }],
			},
		],
	}) as unknown as PublicMenus;
const COUPON = {
	id: "c1",
	title: "ビール1杯無料",
	benefitKind: "item",
	benefitMinor: null,
	percentBp: null,
	currency: "JPY",
	minSpendMinor: 3000,
	perPartyLimit: 1,
	audience: "all",
	reuseDays: 0,
	validFrom: "2026-12-01",
	validUntil: "2027-01-31",
};
const storeOf = (over: Partial<StorePage> = {}): StorePage => ({
	onReserve: null,
	closedReason: null,
	coupons: [],
	menus: null,
	news: [],
	photos: [],
	timeZone: null,
	today: "2026-12-25",
	onOpenPhoto: jest.fn(),
	isSettled: true,
	...over,
});

/** 投稿一覧が «取り終えた» 状態を作る */
type Post = {
	id: string;
	media_type: string;
	mediaUrl: string | null;
	thumbnailImageUrl: string;
	isStorePhoto?: boolean;
};
const seedPosts = (posts: Post[]) => {
	const key = mapReviewsKey(ID);
	useDishMediaEntriesStore.setState({
		mediaIdsByKey: { [key]: posts.map((post) => post.id) },
		hasFetchedInitialByKey: { [key]: true },
		entriesByMediaId: Object.fromEntries(
			posts.map((post) => [
				post.id,
				{ dish_media: post, dish: { id: `dish-${post.id}`, categoryLabels: {}, reviewCount: 0 } },
			]),
		),
	} as never);
};

let tree: TestRenderer.ReactTestRenderer | undefined;
const render = async (props: Partial<React.ComponentProps<typeof SelectedRestaurantDetails>> = {}) => {
	await act(async () => {
		tree = TestRenderer.create(
			<SelectedRestaurantDetails restaurantEntry={buildEntry()} profile={PROFILE} {...props} />,
		);
	});
	return tree!;
};
const byId = (testID: string) =>
	tree!.root.findAll((node) => node.props?.testID === testID && typeof node.type !== "string", { deep: false });
const press = async (testID: string) => {
	await act(async () => {
		await tree!.root.find((node) => node.props?.testID === testID && node.props?.onPress).props.onPress();
	});
};
const images = () =>
	tree!.root.findAll((node) => (node.type as unknown) === "Image").map((node) => node.props.source.uri);
const textIn = (root: TestRenderer.ReactTestInstance) =>
	root
		.findAll((node) => (node.type as unknown) === "Text")
		.map((node) => [node.props.children].flat().join(""))
		.filter(Boolean);
const allText = () => textIn(tree!.root).join("\n");

beforeEach(() => {
	jest.clearAllMocks();
	mockLocale = "ja-JP";
	seedPosts([]);
});
afterEach(async () => {
	await act(async () => tree?.unmount());
	tree = undefined;
});

describe("#2235 店舗側の機能を使っていない店舗", () => {
	it("カードと「みんなの投稿」だけを表示する。予約・電話・店舗情報・メニューは加えない", async () => {
		await render();
		expect(byId("restaurant-detail-google-maps-button")).toHaveLength(1);
		expect(byId("restaurant-detail-report-button")).toHaveLength(1);
		expect(byId("restaurant-detail-tab-posts")).toHaveLength(1);
		for (const id of ["tab-menu", "info", "benefit", "footer", "reserve-button", "phone", "address"])
			expect(byId(`restaurant-detail-${id}`)).toHaveLength(0);
	});

	it("サムネイルは料理の投稿から取り、投稿が無いときだけ店舗の画像を使う", async () => {
		const restaurantEntry = buildEntry({ imageUrls: { sm: "s", md: "https://cdn/store" } });
		seedPosts([{ id: "p1", media_type: "image", mediaUrl: null, thumbnailImageUrl: "https://cdn/dish" }]);
		await render({ restaurantEntry });
		// 先頭がカードのサムネイル。続きは投稿の一覧
		expect(images()[0]).toBe("https://cdn/dish");
		await act(async () => tree?.unmount());

		seedPosts([]);
		await render({ restaurantEntry });
		expect(images()).toEqual(["https://cdn/store"]);
	});
});

describe("#2235 予約を受け付けている店舗", () => {
	it("下端のボタンは「予約する」の 1 つだけ", async () => {
		const onReserve = jest.fn();
		await render({ store: storeOf({ onReserve }) });
		expect(byId("restaurant-detail-footer")).toHaveLength(1);
		await press("restaurant-detail-reserve-button");
		expect(onReserve).toHaveBeenCalledTimes(1);
	});

	it("クーポンは、種別・内容・必要な会計額・期限を書き、押すと条件の全文を表示する", async () => {
		await render({ store: storeOf({ coupons: [COUPON] as never }) });
		const ticket = byId("restaurant-detail-benefit")[0]!;
		expect(textIn(ticket)).toEqual([i18n.t("Booking.coupon.title"), "ビール1杯無料", expect.stringContaining("3,000")]);

		await press("restaurant-detail-benefit");
		expect(byId("restaurant-detail-coupons-sheet").length).toBeGreaterThan(0);
		expect(allText()).toContain("3,000");
	});

	it.each([
		["paused", "Online booking is paused"],
		["off", "Online booking isn't available"],
	] as const)(
		"ネット予約が %s の店舗では、「予約する」の代わりに、電話の行と理由を表示する",
		async (closedReason, text) => {
			const onStoreAction = jest.fn();
			await render({ store: storeOf({ closedReason }), onStoreAction });
			expect(byId("restaurant-detail-reserve-button")).toHaveLength(0);
			expect(allText()).toContain("Book by phone");
			expect(allText()).toContain("03-0000-1234");
			expect(allText()).toContain(text);
			await press("restaurant-detail-call");
			expect(mockOpenUrl).toHaveBeenCalledWith("tel:+81300001234");
			expect(onStoreAction).toHaveBeenCalledWith("phone_call");
		},
	);

	it("電話番号の無い店舗では、理由だけを表示する", async () => {
		await render({ store: storeOf({ closedReason: "off" }), profile: { ...PROFILE, phone: null } });
		expect(byId("restaurant-detail-call")).toHaveLength(0);
		expect(byId("restaurant-detail-booking-closed")).toHaveLength(1);
	});

	it("店舗提案の特典から来た場合は、そのクーポンを選んだ一覧を開いた状態で始まる。閉じた後は開き直さない", async () => {
		jest.useFakeTimers();
		try {
			const coupons = ["1", "2"].map((id) => ({ ...COUPON, id })) as never;
			const store = storeOf({ coupons, onReserve: jest.fn() });
			// クーポンが届く前は、何も開かない
			await render({ store: storeOf(), openCouponId: "2" });
			await act(async () => void jest.runAllTimers());
			expect(byId("restaurant-detail-coupons-sheet")).toHaveLength(0);

			const update = (props: object) =>
				act(async () => {
					tree!.update(
						<SelectedRestaurantDetails
							restaurantEntry={buildEntry()}
							profile={PROFILE}
							store={store}
							openCouponId="2"
							{...props}
						/>,
					);
				});
			await update({});
			await act(async () => void jest.runAllTimers());
			expect(byId("restaurant-detail-coupons-sheet").length).toBeGreaterThan(0);
			const chosen = tree!.root.findAll(
				(node) => /^coupon-option-/.test(node.props?.testID ?? "") && node.props["aria-checked"] === true,
			);
			expect(new Set(chosen.map((node) => node.props.testID))).toEqual(new Set(["coupon-option-2"]));

			await press("restaurant-detail-coupons-sheet-close");
			await update({ store: { ...store } });
			await act(async () => void jest.runAllTimers());
			expect(byId("restaurant-detail-coupons-sheet")).toHaveLength(0);
		} finally {
			jest.useRealTimers();
		}
	});

	it("カードには 1 件目と残りの件数だけを書く。押すと全件を並べ、1 つだけのボタンで、選んだ特典のまま予約へ進める", async () => {
		const onReserve = jest.fn();
		const more = i18n.t("Restaurant.detail.moreBenefits", { n: 2 });
		const coupons = ["1", "2", "3"].map((id) => ({ ...COUPON, id })) as never;
		await render({ store: storeOf({ coupons, onReserve }) });
		expect(byId("restaurant-detail-benefit")).toHaveLength(1);
		expect(allText()).toContain(more);

		await press("restaurant-detail-benefit");
		expect(byId("coupon-book")).toHaveLength(1);
		// 1 件目を選択済みで開く
		const isChecked = (id: string) =>
			tree!.root.findAll((node) => node.props?.testID === `coupon-option-${id}` && node.props["aria-checked"]).length >
			0;
		expect([isChecked("1"), isChecked("2")]).toEqual([true, false]);
		await press("coupon-option-2");
		await press("coupon-book");
		expect(onReserve).toHaveBeenCalledWith("2");
		expect(byId("restaurant-detail-coupons-sheet")).toHaveLength(0);
	});
});

it("クーポンが 1 件だけの店舗では、選択欄を出さない", async () => {
	const onReserve = jest.fn();
	await render({ store: storeOf({ coupons: [COUPON] as never, onReserve }) });
	await press("restaurant-detail-benefit");
	expect(byId("coupon-option-c1")).toHaveLength(0);
	expect(byId("coupon-card")).toHaveLength(1);
	await press("coupon-book");
	expect(onReserve).toHaveBeenCalledWith("c1");
});

describe("#2235 店舗情報", () => {
	it("押すまでは、電話・住所・店舗の写真を表示しない。押すと、住所のコピー・電話・SNS を使える", async () => {
		const onStoreAction = jest.fn();
		const photo = { id: "s1", caption: null, image: { thumbUrl: "https://cdn/shop", focal: { x: 50, y: 50 } } };
		const store = storeOf({ photos: [photo] as never });
		await render({ store, onStoreAction });
		expect(allText()).not.toContain("03-0000-1234");
		expect(images()).toEqual([]);

		await press("restaurant-detail-info");
		expect(allText()).toContain("03-0000-1234");
		expect(images()).toEqual(["https://cdn/shop"]);

		await press("restaurant-detail-address");
		expect(mockSetString).toHaveBeenCalledWith("東京都渋谷区道玄坂1-2-3");
		expect(onStoreAction).not.toHaveBeenCalled();

		await press("restaurant-detail-phone");
		expect(mockOpenUrl).toHaveBeenCalledWith("tel:+81300001234");
		await press("restaurant-detail-social-instagram");
		expect(mockOpenExternalUrl).toHaveBeenCalledWith("https://www.instagram.com/shop");
		expect(onStoreAction.mock.calls).toEqual([["phone_call"], ["site_open"]]);

		await press("restaurant-detail-photo");
		expect(store.onOpenPhoto).toHaveBeenCalledWith(0);
		expect(byId("restaurant-detail-info-sheet")).toHaveLength(0);
	});

	it("電話を発信できない端末では、番号をコピーして知らせる", async () => {
		mockOpenUrl.mockRejectedValueOnce(new Error("no telephony"));
		await render({ store: storeOf() });
		await press("restaurant-detail-info");
		await press("restaurant-detail-phone");
		expect(mockSetString).toHaveBeenCalledWith("03-0000-1234");
		expect(mockShowSnackbar).toHaveBeenCalledTimes(1);
	});
});

describe("#2235 この店舗の料理", () => {
	const POST = { id: "p1", media_type: "image", mediaUrl: null, thumbnailImageUrl: "https://cdn/dish" };

	it("登録した料理と利用者の投稿を 1 つの一覧に並べる。登録した料理だけに「公式」を付ける", async () => {
		seedPosts([POST]);
		await render({ store: storeOf({ menus: menusOf(PHOTO_ITEM, item("m2", "枝豆")) }) });
		expect(byId("restaurant-menu-tile")).toHaveLength(1);
		expect(byId("restaurant-review-tile")).toHaveLength(1);
		expect(byId("restaurant-official-badge")).toHaveLength(1);
		expect(byId("restaurant-detail-tab-posts")).toHaveLength(0);
		expect(textIn(byId("restaurant-dishes-count")[0]!)).toEqual(["3"]);

		// 写真の無い品目は、その下に続ける
		expect(allText()).toContain("枝豆");
		await press("restaurant-menu-line");
		expect(byId("restaurant-menu-item-sheet").length).toBeGreaterThan(0);
	});

	it("店舗が登録した写真は、利用者の投稿として並べない", async () => {
		seedPosts([{ ...POST, id: "s1", isStorePhoto: true }]);
		await render({ store: storeOf({ menus: menusOf(PHOTO_ITEM) }) });
		expect(byId("restaurant-menu-tile")).toHaveLength(1);
		expect(byId("restaurant-review-tile")).toHaveLength(0);
	});

	it("動画の投稿には、再生のアイコンを付ける", async () => {
		seedPosts([{ ...POST, media_type: "video" }]);
		await render({ store: storeOf() });
		expect(byId("restaurant-video-icon")).toHaveLength(1);
	});
});

describe("#2235 一部を取得できなかった場合", () => {
	it.each([
		["info", null, "info"],
		["coupon", null, "info"],
		["coupon", "c1", "coupon"],
	] as const)("%s を取得できない（指定したクーポン: %s）場合は、案内と再試行を表示する", async (failure, id, text) => {
		const onRetry = jest.fn();
		await render({ failure, openCouponId: id, onRetry });
		expect(textIn(byId("restaurant-detail-load-failure")[0]!)[0]).toBe(i18n.t(`Restaurant.detail.loadFailed.${text}`));
		await press("restaurant-detail-load-retry");
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("すべて取得できた場合は、案内を表示しない", async () => {
		await render({ store: storeOf() });
		expect(byId("restaurant-detail-load-failure")).toHaveLength(0);
	});
});

describe("#2194 閉店した店舗", () => {
	it("閉店と表示し、予約・特典・メニュー・店舗情報・営業時間を表示しない", async () => {
		const span = { opensAt: "17:00", closesAt: "23:00", crossesMidnight: false };
		await render({
			profile: { ...PROFILE, phone: null, links: [], isClosed: true },
			openingHours: { days: [{ dayOfWeek: 1, spans: [span] }], sources: ["owner"], fetchedAt: null },
			store: storeOf({ onReserve: jest.fn(), coupons: [COUPON] as never, menus: menusOf(PHOTO_ITEM) }),
		});
		expect(byId("restaurant-detail-closed")).toHaveLength(1);
		for (const id of ["footer", "reserve-button", "benefit", "info"])
			expect(byId(`restaurant-detail-${id}`)).toHaveLength(0);
		expect(byId("restaurant-opening-hours")).toHaveLength(0);
	});
});

it("右から左へ書く言語では、この画面の並びを逆にする", async () => {
	mockLocale = "ar-SA";
	await render();
	const hasRtl = tree!.root.findAll((node) => [node.props?.style].flat(9).some((s) => s?.direction === "rtl"));
	expect(hasRtl.length).toBeGreaterThan(0);
});
