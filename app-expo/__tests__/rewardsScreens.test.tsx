/*
#2280 投稿の報酬の 6 画面で約束することを固定する。

- ログインしていない人はログインへ移り、終わると開いた画面へ戻る。公開していない間は 1 つ前の画面へ戻る
- 確定した報酬が最低額に達するまでは残りの額を、達したら振込の日と額を出す。登録の操作は、必要な人にだけ出す
- 見込みと確定の額は、応答の値をそのまま出す。割合・点数・最低額も、コードに持たず応答の値を出す
- 予約台帳を使っていない店舗の内訳は、地図を開いた人だけの表と、その理由を出す
- 口座番号の入力欄を、アプリの中に作らない
*/
import type { MyPostRewards, PostReward, PostRewardDetail, PostedStoreSupports } from "@shared/contracts/rewards";
import React, { act } from "react";
import { AppState, type AppStateStatus } from "react-native";
import TestRenderer, { type ReactTestInstance } from "react-test-renderer";
import { useMyDishesFilterStore } from "@/features/myDishes/stores/useMyDishesFilterStore";
import i18n from "@/lib/i18n";
import RewardsScreen from "../app/[locale]/rewards/index";
import PostRewardScreen from "../app/[locale]/rewards/[dishMediaId]";
import RewardHowScreen from "../app/[locale]/rewards/how";
import PayoutAccountScreen from "../app/[locale]/rewards/payout-account";
import RewardPayoutsScreen from "../app/[locale]/rewards/payouts";
import PostedStoreSupportsScreen from "../app/[locale]/rewards/supports";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
let mockCanDismiss = true;
let mockPath = "/ja-JP/rewards";
jest.mock("expo-router", () => {
	const stub = {
		push: (href: unknown) => mockPush(href),
		replace: (href: unknown) => mockReplace(href),
		back: () => mockBack(),
		canGoBack: () => true,
		canDismiss: () => mockCanDismiss,
	};
	return {
		router: stub,
		useRouter: () => stub,
		usePathname: () => mockPath,
		useLocalSearchParams: () => ({ dishMediaId: "post-1" }),
		useGlobalSearchParams: () => ({}),
	};
});
jest.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
let mockUser: { id: string; is_anonymous: boolean } | null = null;
jest.mock("@/contexts/AuthProvider", () => ({
	useAuth: () => ({ user: mockUser, isAuthResolved: true }),
}));
let mockFlag = "true";
jest.mock("@/lib/remoteConfig", () => ({
	getRemoteConfig: () => ({ v1_rewards_enabled: mockFlag }),
	isRemoteConfigSettled: () => true,
	subscribeRemoteConfig: () => () => {},
}));
const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => {
	const api = { callBackend: (...input: unknown[]) => mockCallBackend(...input) };
	return { useAPICall: () => api };
});
const mockOpenPayment = jest.fn((_url: string) => Promise.resolve());
jest.mock("@/features/booking/lib/openPayment", () => ({ openPayment: (url: string) => mockOpenPayment(url) }));
const mockShowSnackbar = jest.fn();
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: mockShowSnackbar }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ selectionChanged: jest.fn(), lightImpact: jest.fn(), mediumImpact: jest.fn() }),
}));
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("expo-image", () => ({ Image: "Image" }));
jest.mock("lottie-react-native", () => "LottieView");
jest.mock("expo-linear-gradient", () => ({
	LinearGradient: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/components/SkeletonShimmer", () => ({ SkeletonShimmer: () => null }));

const DAY = 86_400_000;
const NOW = Date.parse("2027-01-08T03:00:00Z");
const post = (n: number, extra: Partial<PostReward> = {}): PostReward => ({
	dishMediaId: `post-${n}`,
	dishName: `料理${n}`,
	restaurantName: "店舗",
	thumbnailUrl: "https://example.com/a.jpg",
	state: "running",
	amountMinor: 100 * n,
	endsMs: NOW + 12 * DAY,
	...extra,
});
/** 実際の条件とは別の値 */
const TERMS = { currency: "JPY", minPayoutMinor: 2000, payoutDay: 20, minPayoutFeeMinor: 400 };
const RULES = {
	currency: "JPY",
	creatorRateBp: 5000,
	periodDays: 14,
	points: { map_open: 2, reservation: 3, visit: 4 },
	exampleSupportMinor: 2000,
};
const mine = (extra: Partial<MyPostRewards> = {}): MyPostRewards => ({
	currency: "JPY",
	confirmedMinor: 1000,
	nextPayout: null,
	payoutTerms: TERMS,
	payoutAccount: null,
	monthSupportMinor: 5000,
	posts: { items: [post(1), post(2, { state: "confirmed" })], nextCursor: null },
	...extra,
});
const detail = (extra: Partial<PostRewardDetail> = {}): PostRewardDetail => ({
	...post(1, { amountMinor: 1100 }),
	currency: "JPY",
	payoutTerms: TERMS,
	shares: [
		{
			id: "share-1",
			state: "running",
			poolMinor: 2750,
			outcomes: [
				{ kind: "map_open", count: 7, pointsEach: 2 },
				{ kind: "reservation", count: 2, pointsEach: 3 },
				{ kind: "visit", count: 1, pointsEach: 4 },
			],
			totalPoints: 60,
			amountMinor: 1100,
			endsOn: "2027-01-20",
			confirmsOn: "2027-01-31",
			paysOn: null,
		},
	],
	...extra,
});

const trees: TestRenderer.ReactTestRenderer[] = [];
const render = async (element: React.ReactElement) => {
	let tree!: TestRenderer.ReactTestRenderer;
	await act(async () => {
		tree = TestRenderer.create(element);
	});
	trees.push(tree);
	return tree.root;
};
const has = (root: ReactTestInstance, testID: string) => root.findAllByProps({ testID }).length > 0;
/** 画面に出ている文字。testID を渡すと、その要素の中だけ */
const textOf = (root: ReactTestInstance, testID?: string): string => {
	const from = testID ? root.findAllByProps({ testID })[0]! : root;
	const read = (node: ReactTestInstance | string): string =>
		typeof node === "string" ? node : node.children.map(read).join(node.type === ("Text" as never) ? "" : " ");
	return read(from).replace(/\s+/g, " ").trim();
};
const press = async (root: ReactTestInstance, testID: string, index = 0) => {
	const target = root.findAll((node) => node.props.testID === testID && typeof node.props.onPress === "function");
	await act(async () => target.filter((node) => node.parent?.props.testID !== testID)[index]!.props.onPress({}));
};
const respond = (answers: Record<string, unknown>) =>
	mockCallBackend.mockImplementation((path: string) =>
		path in answers ? Promise.resolve(answers[path]) : Promise.reject({ status: 404 }),
	);
const MINE = "v1/users/me/post-rewards";
const ACCOUNT = "v1/users/me/payout-account";

beforeEach(() => {
	i18n.locale = "ja-JP";
	jest.useFakeTimers({ doNotFake: ["queueMicrotask", "setImmediate", "nextTick"] }).setSystemTime(NOW);
	mockUser = { id: "user-1", is_anonymous: false };
	mockFlag = "true";
	mockCanDismiss = true;
	mockPath = "/ja-JP/rewards";
	[mockPush, mockReplace, mockBack, mockCallBackend, mockOpenPayment, mockShowSnackbar].forEach((mock) =>
		mock.mockClear(),
	);
});
afterEach(async () => {
	await act(async () => trees.splice(0).forEach((tree) => tree.unmount()));
	jest.useRealTimers();
});

describe("開ける人", () => {
	// 待つ条件と、ログインせずに戻った場合は、useRewardsGate.test.tsx で確認する
	it("ログインしていない人はログインへ移り、開いた画面を行き先に渡す", async () => {
		mockUser = { id: "guest", is_anonymous: true };
		mockPath = "/ja-JP/rewards/payouts";
		const root = await render(<RewardPayoutsScreen />);
		expect(mockPush.mock.calls).toEqual([
			[{ pathname: "/[locale]/auth/login", params: { locale: "ja-JP", next: "/ja-JP/rewards/payouts" } }],
		]);
		expect(has(root, "rewards-loading")).toBe(true);
		expect(mockCallBackend).not.toHaveBeenCalled();
	});

	it.each([
		["前の画面があれば、1 つ前へ戻る", true, 1, []],
		[
			"リンクから直接開いたときは、マイページへ移る",
			false,
			0,
			[[{ pathname: "/[locale]/(tabs)/profile", params: { locale: "ja-JP" } }]],
		],
	])("公開していない間は、%s", async (_name, canDismiss, backs, replaced) => {
		mockFlag = "false";
		mockCanDismiss = canDismiss;
		await render(<RewardsScreen />);
		expect(mockBack).toHaveBeenCalledTimes(backs);
		expect(mockReplace.mock.calls).toEqual(replaced);
		expect(mockCallBackend).not.toHaveBeenCalled();
	});
});

describe("投稿の報酬", () => {
	it("最低額に達していないときは、残りの額を出す", async () => {
		respond({ [MINE]: mine() });
		const root = await render(<RewardsScreen />);
		expect(textOf(root, "rewards-confirmed")).toBe("1,000円");
		expect(textOf(root, "rewards-remaining")).toBe("あと1,000円で振込");
		expect(has(root, "rewards-register-account")).toBe(false);
	});

	it("達したら振込の日と、手数料を引いた額を出し、振込先が未登録の人にだけ登録の操作を出す", async () => {
		const nextPayout = { on: "2027-01-15", amountMinor: 3090, feeMinor: 410 };
		respond({ [MINE]: mine({ confirmedMinor: 3500, nextPayout }) });
		const root = await render(<RewardsScreen />);
		expect(textOf(root, "rewards-next-payout")).toBe("1月15日(金)に3,090円を振込");
		expect(textOf(root, "rewards-payout-fee")).toBe("振込手数料の見込み 410円を引いた額です。");
		expect(has(root, "rewards-remaining")).toBe(false);
		await press(root, "rewards-register-account");
		expect(mockPush).toHaveBeenLastCalledWith({
			pathname: "/[locale]/rewards/payout-account",
			params: { locale: "ja-JP" },
		});

		respond({ [MINE]: mine({ nextPayout, payoutAccount: { bankName: "見本銀行", last4: "0123" } }) });
		const registered = await render(<RewardsScreen />);
		expect(has(registered, "rewards-register-account")).toBe(false);
		expect(textOf(registered, "rewards-open-payout-account")).toContain("見本銀行 ••••0123");
	});

	it("投稿の写真の上に額と状態を出し、選択すると内訳を開く", async () => {
		respond({ [MINE]: mine() });
		const root = await render(<RewardsScreen />);
		const text = textOf(root, "rewards-list");
		expect(text).toContain("100円 見込み・残り12日");
		expect(text).toContain("200円 確定");
		await press(root, "reward-post", 1);
		expect(mockPush).toHaveBeenLastCalledWith({
			pathname: "/[locale]/rewards/[dishMediaId]",
			params: { locale: "ja-JP", dishMediaId: "post-2" },
		});
	});

	it("投稿が無いときは、報酬のある店舗を地図で開ける", async () => {
		respond({ [MINE]: mine({ confirmedMinor: 0, monthSupportMinor: 0, posts: { items: [], nextCursor: null } }) });
		const root = await render(<RewardsScreen />);
		// 今月の応援が無いときは、行だけを出す
		expect(textOf(root, "rewards-open-supports")).toBe("今月、投稿した店舗への応援");
		// 絞り込みで報酬の表示を消していても、移った先の地図には出す
		useMyDishesFilterStore.getState().patch({ showsRewards: false });
		await press(root, "rewards-empty-action");
		expect(useMyDishesFilterStore.getState().filter.showsRewards).toBe(true);
		expect(mockPush).toHaveBeenLastCalledWith({
			pathname: "/[locale]/(tabs)/my-dishes",
			params: { locale: "ja-JP", view: "map" },
		});
	});

	it("続きの投稿を読み、同じ投稿を 2 回出さない", async () => {
		respond({
			[MINE]: mine({ posts: { items: [post(1), post(2)], nextCursor: "c2" } }),
			[`${MINE}/posts`]: { items: [post(2), post(3)], nextCursor: null },
		});
		const root = await render(<RewardsScreen />);
		const list = () => root.findAll((node) => node.props.testID === "rewards-list" && !!node.props.onEndReached)[0]!;
		await act(async () => list().props.onEndReached());
		await act(async () => list().props.onEndReached());
		expect(list().props.data.map(({ id }: { id: string }) => id)).toEqual(["post-1", "post-2", "post-3"]);
		const pages = mockCallBackend.mock.calls.filter(([path]) => path === `${MINE}/posts`);
		expect(pages.map(([, { requestPayload }]) => requestPayload)).toEqual([{ cursor: "c2" }]);
	});

	it("取得できないときは、理由と再試行を出す", async () => {
		respond({});
		const root = await render(<RewardsScreen />);
		expect(has(root, "rewards-error")).toBe(true);
		respond({ [MINE]: mine() });
		await press(root, "rewards-error-retry");
		expect(textOf(root, "rewards-confirmed")).toBe("1,000円");
	});
});

describe("投稿の内訳", () => {
	const PATH = `${MINE}/posts/post-1`;

	it("種類ごとの人数と点数、計算式、日付を出す", async () => {
		respond({ [PATH]: detail() });
		const root = await render(<PostRewardScreen />);
		expect(textOf(root, "reward-share-amount")).toBe("1,100円");
		expect(textOf(root, "reward-share-formula")).toBe("2,750円 × 24点 ÷ 60点");
		const table = textOf(root, "reward-share-table");
		expect(table).toContain("地図を開いた人 1人につき2点 7人 14点");
		expect(table).toContain("予約した人 1人につき3点 2人 6点");
		expect(table).toContain("来店した人 1人につき4点 1人 4点");
		expect(table).toContain("合計 24点");
		const text = textOf(root, "reward-detail");
		expect(text).toContain("集計の終了日 1月20日(水)");
		expect(text).toContain("報酬の確定日 1月31日(日)");
		expect(text).toContain("振込日 合計2,000円に達した月の翌月20日");
		expect(has(root, "reward-share-map-only")).toBe(false);
	});

	it("予約台帳を使っていない店舗は、地図を開いた人だけの表と理由を出す", async () => {
		const [share] = detail().shares;
		const outcomes = [{ kind: "map_open" as const, count: 6, pointsEach: 1 }];
		respond({ [PATH]: detail({ shares: [{ ...share!, outcomes, totalPoints: 30 }] }) });
		const root = await render(<PostRewardScreen />);
		expect(textOf(root, "reward-share-table")).not.toContain("予約した人");
		expect(has(root, "reward-share-map-only")).toBe(true);
	});

	it("だれの点数も無いうちは、0 で割る計算式を出さない", async () => {
		const [share] = detail().shares;
		const outcomes = share!.outcomes.map((outcome) => ({ ...outcome, count: 0 }));
		respond({ [PATH]: detail({ shares: [{ ...share!, outcomes, totalPoints: 0, amountMinor: 0 }] }) });
		const root = await render(<PostRewardScreen />);
		expect(textOf(root, "reward-share-amount")).toBe("0円");
		expect(has(root, "reward-share-formula")).toBe(false);
	});
});

describe("投稿した店舗への応援", () => {
	const supports = (month: string): PostedStoreSupports => ({
		month,
		oldestMonth: "2026-12",
		currency: "JPY",
		totalMinor: 5000,
		items: [
			{
				restaurantId: "store-1",
				restaurantName: `店舗 ${month}`,
				thumbnailUrl: null,
				supportMinor: 5000,
				reward: {
					totalMinor: 2500,
					currency: "JPY",
					endsMs: month === "2027-01" ? NOW + 12 * DAY : NOW - DAY,
					periodDays: 14,
				},
			},
		],
	});

	it("今月から最も古い月までを切り替える", async () => {
		mockCallBackend.mockImplementation((_path: string, { requestPayload }: { requestPayload: { month: string } }) =>
			Promise.resolve(supports(requestPayload.month)),
		);
		const root = await render(<PostedStoreSupportsScreen />);
		const isDisabled = (testID: string) => root.findAllByProps({ testID })[0]!.props.disabled;
		expect(textOf(root, "reward-month")).toBe("2027年1月");
		expect(textOf(root, "reward-support")).toContain("応援 5,000円・残り12日 報酬 2,500円を投稿した人で分配");
		expect(isDisabled("reward-month-next")).toBe(true);

		await press(root, "reward-month-previous");
		expect(textOf(root, "reward-month")).toBe("2026年12月");
		expect(textOf(root, "reward-support")).toContain("店舗 2026-12 応援 5,000円・終了");
		expect(isDisabled("reward-month-previous")).toBe(true);
		expect(isDisabled("reward-month-next")).toBe(false);
	});
});

describe("振込", () => {
	it("履歴に、日付・状態・口座に届いた額と、報酬・手数料の内訳を出す", async () => {
		const item = { id: "1", on: "2026-12-15", amountMinor: 2640, feeMinor: 510, currency: "JPY" };
		respond({ [`${MINE}/payouts`]: { items: [{ ...item, status: "paid" }], payoutTerms: TERMS } });
		expect(textOf(await render(<RewardPayoutsScreen />), "reward-payout")).toBe(
			"2026年12月15日 振込済み 2,640円 報酬 3,150円・手数料 510円",
		);
		respond({ [`${MINE}/payouts`]: { items: [], payoutTerms: TERMS } });
		expect(textOf(await render(<RewardPayoutsScreen />), "reward-payouts-empty")).toContain(
			"合計2,000円に達した月の翌月20日に、登録した振込先へ振り込みます。振込手数料は報酬から差し引きます。",
		);
	});

	it("口座は登録のページで登録し、閉じたら結果を取り直す。アプリの中に入力欄を作らない", async () => {
		const url = "https://example.com/register";
		respond({ [ACCOUNT]: { account: null, payoutTerms: TERMS }, [`${ACCOUNT}/registrations`]: { url } });
		const root = await render(<PayoutAccountScreen />);
		expect(root.findAll((node) => node.type === ("TextInput" as never))).toHaveLength(0);
		// 手数料の負担は、登録へ進む前に示す
		expect(textOf(root, "payout-account")).toContain("振込手数料 約400円（2,000円の場合）");
		expect(has(root, "payout-account-fee-note")).toBe(true);
		mockOpenPayment.mockImplementationOnce(async () => {
			respond({ [ACCOUNT]: { account: { bankName: "見本銀行", last4: "0123" }, payoutTerms: TERMS } });
		});
		await press(root, "payout-account-register");
		expect(mockOpenPayment).toHaveBeenCalledWith(url);
		expect(textOf(root, "payout-account")).toContain("口座番号 ••••0123");
		expect(has(root, "payout-account-register")).toBe(false);
	});

	it("登録のページを別のタブで開く場合も、画面が再び見えたら結果を取り直し、登録の完了を 1 回だけ知らせる", async () => {
		let onChange: (state: AppStateStatus) => void = () => {};
		const remove = jest.fn();
		jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
			onChange = listener;
			return { remove } as unknown as ReturnType<typeof AppState.addEventListener>;
		});
		const unregistered = { account: null, payoutTerms: TERMS };
		respond({ [ACCOUNT]: unregistered, [`${ACCOUNT}/registrations`]: { url: "https://example.com/register" } });
		const root = await render(<PayoutAccountScreen />);
		// ブラウザでは、別のタブを開いた時点で返る
		await press(root, "payout-account-register");
		expect(textOf(root, "payout-account")).toContain("振込先はまだ登録されていません");
		expect(mockShowSnackbar).not.toHaveBeenCalled();

		respond({ [ACCOUNT]: { account: { bankName: "見本銀行", last4: "0123" }, payoutTerms: TERMS } });
		await act(async () => onChange("background"));
		expect(textOf(root, "payout-account")).toContain("振込先はまだ登録されていません");
		await act(async () => onChange("active"));
		expect(textOf(root, "payout-account")).toContain("口座番号 ••••0123");
		await act(async () => onChange("active"));
		expect(mockShowSnackbar.mock.calls).toEqual([["振込先を登録しました"]]);

		await act(async () => trees.splice(0).forEach((tree) => tree.unmount()));
		expect(remove).toHaveBeenCalled();
	});

	it("はじめから登録済みの場合は、登録の完了を知らせない", async () => {
		respond({ [ACCOUNT]: { account: { bankName: "見本銀行", last4: "0123" }, payoutTerms: TERMS } });
		await render(<PayoutAccountScreen />);
		expect(mockShowSnackbar).not.toHaveBeenCalled();
	});

	it("登録のページを用意できないときは、画面を変えずに知らせる", async () => {
		respond({ [ACCOUNT]: { account: null, payoutTerms: TERMS } });
		const root = await render(<PayoutAccountScreen />);
		await press(root, "payout-account-register");
		expect(mockShowSnackbar).toHaveBeenCalledTimes(1);
		expect(mockOpenPayment).not.toHaveBeenCalled();
		expect(has(root, "payout-account-register")).toBe(true);
	});
});

describe("計算の方法", () => {
	it("応答の割合と点数で、表と例を作る", async () => {
		respond({ "v1/reward-rules": RULES });
		const root = await render(<RewardHowScreen />);
		expect(textOf(root, "reward-how")).toContain("応援額の50%を、14日間の点数に応じて、投稿した人で分けます。");
		const points = textOf(root, "reward-how-points");
		expect(points).toContain("地図を開いた人 2点 2点");
		expect(points).toContain("予約した人 3点 数えません");
		expect(points).toContain("来店した人 4点 数えません");
		const example = textOf(root, "reward-how-example");
		expect(example).toContain("投稿A 6人 12点 600円");
		expect(example).toContain("投稿B 4人 8点 400円");
		expect(example).toContain("合計 10人 20点 1,000円");
		expect(textOf(root, "reward-how-refund")).toContain("応援した人へ全額を返金し、報酬はありません");
		expect(textOf(root, "reward-how-own-support")).toBe("ご自身が応援した分からは、ご自身の投稿に報酬は出ません。");
	});
});
