/*
#2194 店のページに «何を・どの条件で» 出すかを固定する。

守るもの
- 情報を持たない店で、見出しだけ・空の枠だけを残さない
- 下の主ボタンは 1 つ。予約 → 電話 → 経路 の順に決まり、電話の有無が分かるまでは出さない
- 予約・メニュー・クーポン・写真集の追加区画は、渡した店でだけ、決めた順に出る
*/
import React, { act } from "react";
import { Text } from "react-native";
import TestRenderer from "react-test-renderer";
import type { GetRestaurantProfileResponse } from "@shared/api/v1/res";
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
let mockMapFails = false;
jest.mock("@/features/maps/components/MapsEmbedView", () => {
	const ReactActual = jest.requireActual("react");
	return {
		MapsEmbedView: ({ onFallback }: { onFallback?: () => void }) => {
			ReactActual.useEffect(() => {
				if (mockMapFails) onFallback?.();
			}, []);
			return null;
		},
	};
});
jest.mock("@/features/restaurant/components/ReportRestaurantSheet", () => ({ ReportRestaurantSheet: () => null }));
jest.mock("@/features/map/components/tabs/RestaurantReviewsTab", () => {
	const ReactActual = jest.requireActual("react");
	return {
		RestaurantReviewsTab: ({
			listHeader,
			listFooter,
		}: {
			listHeader?: React.ReactElement;
			listFooter?: React.ReactElement;
		}) => ReactActual.createElement(ReactActual.Fragment, null, listHeader, listFooter),
	};
});
const mockSetString = jest.fn(async (_text: string) => {});
jest.mock("expo-clipboard", () => ({ setStringAsync: (text: string) => mockSetString(text) }));
const mockOpenUrl = jest.fn(async (_url: string) => {});
jest.mock("expo-linking", () => ({ openURL: (url: string) => mockOpenUrl(url) }));
const mockOpenExternalUrl = jest.fn(async (_url: string) => {});
jest.mock("@/lib/openExternalUrl", () => ({ openExternalUrl: (url: string) => mockOpenExternalUrl(url) }));

import { SelectedRestaurantDetails } from "./SelectedRestaurantDetails";
import { RestaurantSection } from "./RestaurantSection";
import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import { mapReviewsKey } from "@/features/map/constants";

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
const loaded = (profile: GetRestaurantProfileResponse | null) => ({ profile, isSettled: true });

/** 投稿一覧が «取り終えた» 状態を作る */
const seedPosts = (posts: { id: string; media_type: string; mediaUrl: string | null; thumbnailImageUrl: string }[]) => {
	const key = mapReviewsKey(ID);
	useDishMediaEntriesStore.setState({
		mediaIdsByKey: { [key]: posts.map((post) => post.id) },
		hasFetchedInitialByKey: { [key]: true },
		entriesByMediaId: Object.fromEntries(posts.map((post) => [post.id, { dish_media: post }])),
	} as never);
};

let tree: TestRenderer.ReactTestRenderer | undefined;
const render = async (props: Partial<React.ComponentProps<typeof SelectedRestaurantDetails>> = {}) => {
	await act(async () => {
		tree = TestRenderer.create(
			<SelectedRestaurantDetails restaurantEntry={buildEntry()} profile={loaded(PROFILE)} {...props} />,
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
const allText = () =>
	tree!.root
		.findAll((node) => (node.type as unknown) === "Text")
		.map((node) => [node.props.children].flat().join(""))
		.join("\n");

beforeEach(() => {
	jest.clearAllMocks();
	mockLocale = "ja-JP";
	mockMapFails = false;
	seedPosts([]);
});
afterEach(async () => {
	await act(async () => tree?.unmount());
	tree = undefined;
});

describe("#2194 店のページの主ボタン", () => {
	it("電話がある店は «電話する» の 1 つだけ", async () => {
		await render();
		expect(byId("restaurant-detail-call-button")).toHaveLength(1);
		expect(byId("restaurant-detail-directions-primary-button")).toHaveLength(0);
		// 経路は灰の操作として住所の下に残る
		expect(byId("restaurant-detail-directions-button")).toHaveLength(1);

		await press("restaurant-detail-call-button");
		expect(mockOpenUrl).toHaveBeenCalledWith("tel:+81300001234");
	});

	it("電話が無い店は «経路を見る»。同じ操作を住所の下に重ねて出さない", async () => {
		await render({ profile: loaded({ ...PROFILE, phone: null }) });
		expect(byId("restaurant-detail-call-button")).toHaveLength(0);
		expect(byId("restaurant-detail-directions-button")).toHaveLength(0);

		await press("restaurant-detail-directions-primary-button");
		expect(mockOpenExternalUrl).toHaveBeenCalledWith(
			"https://www.google.com/maps/dir/?api=1&destination=35.6581%2C139.6975&destination_place_id=place-1",
		);
	});

	it("電話の有無が分かるまでは、どちらのボタンも出さない（押す直前に別のボタンへ変わらない）", async () => {
		await render({ profile: { profile: null, isSettled: false } });
		expect(byId("restaurant-detail-footer")).toHaveLength(1);
		expect(byId("restaurant-detail-call-button")).toHaveLength(0);
		expect(byId("restaurant-detail-directions-primary-button")).toHaveLength(0);
	});

	it("予約を受けている店は予約が主役になり、電話は横に添える", async () => {
		const onPress = jest.fn();
		await render({ slots: { reservation: { label: "予約する", onPress } } });

		await press("restaurant-detail-reserve-button");
		expect(onPress).toHaveBeenCalledTimes(1);
		expect(byId("restaurant-detail-call-button")).toHaveLength(1);
	});

	it("電話を掛けられない端末では、番号をコピーして知らせる", async () => {
		mockOpenUrl.mockRejectedValueOnce(new Error("no telephony"));
		await render();
		await press("restaurant-detail-call-button");

		expect(mockSetString).toHaveBeenCalledWith("03-0000-1234");
		expect(mockShowSnackbar).toHaveBeenCalledTimes(1);
	});
});

describe("#2194 閉店した店舗", () => {
	it("閉店と表示し、予約・電話・経路・営業時間を出さない。投稿と住所は残す", async () => {
		const span = { opensAt: "17:00", closesAt: "23:00", crossesMidnight: false };
		await render({
			profile: loaded({ ...PROFILE, phone: null, links: [], isClosed: true }),
			openingHours: { days: [{ dayOfWeek: 1, spans: [span] }], sources: ["owner"], fetchedAt: null },
			slots: { reservation: { label: "予約する", onPress: jest.fn() }, availability: <Text>空席</Text> },
		});
		expect(byId("restaurant-detail-closed")).toHaveLength(1);
		expect(byId("restaurant-detail-address")).toHaveLength(1);
		for (const id of ["footer", "reserve-button", "call-button", "directions-button", "directions-primary-button"])
			expect(byId(`restaurant-detail-${id}`)).toHaveLength(0);
		expect(byId("restaurant-opening-hours")).toHaveLength(0);
		expect(allText()).not.toContain("空席");
	});
});

describe("#2194 店の分析へ送る操作", () => {
	it("電話・経路・SNS を開くと、それぞれの種類で 1 回ずつ知らせる", async () => {
		const onStoreAction = jest.fn();
		await render({ onStoreAction });
		await press("restaurant-detail-call-button");
		await press("restaurant-detail-directions-button");
		await press("restaurant-detail-social-instagram");
		expect(onStoreAction.mock.calls).toEqual([["phone_call"], ["map_open"], ["site_open"]]);
	});

	it("住所のコピーは数えない", async () => {
		const onStoreAction = jest.fn();
		await render({ onStoreAction });
		await press("restaurant-detail-copy-address-button");
		expect(onStoreAction).not.toHaveBeenCalled();
	});
});

describe("#2194 店の情報", () => {
	it("住所をコピーでき、電話番号と SNS が出る", async () => {
		await render();
		expect(allText()).toContain("03-0000-1234");

		await press("restaurant-detail-copy-address-button");
		expect(mockSetString).toHaveBeenCalledWith("東京都渋谷区道玄坂1-2-3");

		await press("restaurant-detail-social-instagram");
		expect(mockOpenExternalUrl).toHaveBeenCalledWith("https://www.instagram.com/shop");
	});

	it("情報がほぼ無い店では、空の区画を残さない", async () => {
		await render({ restaurantEntry: buildEntry({ address: null }), profile: loaded(null) });

		expect(byId("restaurant-detail-contact")).toHaveLength(0);
		expect(byId("restaurant-detail-address")).toHaveLength(0);
		expect(byId("restaurant-detail-copy-address-button")).toHaveLength(0);
		expect(byId("restaurant-opening-hours")).toHaveLength(0);
		expect(byId("restaurant-detail-hero")).toHaveLength(0);
		expect(byId("restaurant-detail-hero-loading")).toHaveLength(0);
		// 残るのは、地図への道と «この情報が違う»
		expect(byId("restaurant-detail-google-maps-button")).toHaveLength(1);
		expect(byId("restaurant-detail-report-button")).toHaveLength(1);
	});

	it("地図は、開けたときだけ出す", async () => {
		await render({ mapUrl: "https://api.example.com/v1/maps/embed?token=t" });
		expect(byId("restaurant-detail-map")).toHaveLength(1);
		await act(async () => tree?.unmount());

		mockMapFails = true;
		await render({ mapUrl: "https://api.example.com/v1/maps/embed?token=t" });
		expect(byId("restaurant-detail-map")).toHaveLength(0);
	});

	it("右から左へ書く言語では、この画面の並びを逆にする", async () => {
		mockLocale = "ar-SA";
		await render();
		const hasRtl = tree!.root.findAll((node) => [node.props?.style].flat(9).some((s) => s?.direction === "rtl"));
		expect(hasRtl.length).toBeGreaterThan(0);
	});
});

describe("#2194 上部の写真・動画", () => {
	const PHOTO = {
		id: "p1",
		media_type: "image",
		mediaUrl: "https://cdn/photo.jpg",
		thumbnailImageUrl: "https://cdn/t1",
	};
	const VIDEO = { id: "v1", media_type: "video", mediaUrl: "https://cdn/v.m3u8", thumbnailImageUrl: "https://cdn/t2" };
	const images = () =>
		tree!.root.findAll((node) => (node.type as unknown) === "Image").map((node) => node.props.source.uri);

	it("投稿を並べ、写真は元の大きさ、動画は表紙を使う", async () => {
		seedPosts([PHOTO, VIDEO]);
		await render({ restaurantEntry: buildEntry({ imageUrls: { sm: "s", md: "https://cdn/store" } }) });
		// 投稿があるときは、粗い店の画像（256px）を混ぜない
		expect(images()).toEqual(["https://cdn/photo.jpg", "https://cdn/t2"]);
	});

	it("押した投稿の位置からフィードを開く", async () => {
		seedPosts([PHOTO, VIDEO]);
		await render();
		await act(async () => {
			tree!.root
				.findAll((node) => node.props?.testID === "restaurant-detail-hero-item" && node.props?.onPress)
				.slice(-1)[0]
				.props.onPress();
		});
		expect(mockPush).toHaveBeenCalledWith(
			expect.objectContaining({ params: { locale: "ja-JP", restaurantId: ID, initialIndex: "1" } }),
		);
	});

	it("投稿が無い店は、店の画像を使う", async () => {
		await render({ restaurantEntry: buildEntry({ imageUrls: { sm: "s", md: "https://cdn/store" } }) });
		expect(images()).toEqual(["https://cdn/store"]);
	});

	it("投稿を読み終えるまでは場所だけ取る", async () => {
		useDishMediaEntriesStore.setState({ hasFetchedInitialByKey: {} } as never);
		await render();
		expect(byId("restaurant-detail-hero-loading")).toHaveLength(1);
	});

	it("店が公開した写真が先頭に来る", async () => {
		seedPosts([PHOTO]);
		await render({ slots: { photos: [{ id: "s1", imageUrl: "https://cdn/shop.jpg", isVideo: false }] } });
		expect(images()).toEqual(["https://cdn/shop.jpg", "https://cdn/photo.jpg"]);
	});
});

describe("#2194 追加区画", () => {
	const slot = (title: string) => (
		<RestaurantSection title={title}>
			<Text>{`${title}の中身`}</Text>
		</RestaurantSection>
	);

	it("渡した区画だけが、決めた順に並ぶ", async () => {
		await render({
			slots: {
				availability: <Text>今日の空席</Text>,
				coupons: slot("クーポン"),
				menu: slot("メニュー"),
				about: slot("お店について"),
			},
		});
		const text = allText();
		const order = ["麺屋 はる", "今日の空席", "東京都渋谷区", "03-0000-1234", "クーポン", "メニュー", "お店について"];
		const positions = order.map((label) => text.indexOf(label));
		expect(positions.every((position) => position >= 0)).toBe(true);
		expect([...positions].sort((a, b) => a - b)).toEqual(positions);
	});
});
