/**
 * #2197 投稿の画面での、募集への参加と自己申告。
 *
 * - 募集の id を送るのは、受け取りの登録があり、画面に案内を表示した投稿だけ（案内を見ないまま参加にしない）
 * - 案内は、撮影・選択の前から表示し、店舗の広告原資の総額を示す
 * - 報酬を受け取らないことを選べる
 * - 案内を読み込めないときも、投稿は通常どおりできる
 */
import type { RestaurantCampaign } from "@shared/contracts/ads";
import { act } from "react";
import TestRenderer from "react-test-renderer";
import {
	PostCampaignNotice,
	PostDisclosureFields,
	usePostDisclosure,
} from "@/features/rewards/components/PostCampaign";

jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ selectionChanged: jest.fn(), lightImpact: jest.fn(), mediumImpact: jest.fn() }),
}));
const mockUser: { value: object | null } = { value: null };
jest.mock("@/contexts/AuthProvider", () => ({ useAuth: () => ({ user: mockUser.value }) }));
const mockOf = jest.fn();
jest.mock("@/features/rewards/hooks/useRewardsApi", () => {
	const api = { ofRestaurant: (...args: unknown[]) => mockOf(...args) };
	return { useRewardsApi: () => api };
});

const offer = (extra: Partial<RestaurantCampaign> = {}): RestaurantCampaign => ({
	account: "active",
	isStoreMember: false,
	isSponsored: true,
	campaign: {
		id: "campaign-1",
		restaurantId: "restaurant-1",
		restaurantName: "見本酒場",
		title: "冬の鍋",
		message: "鍋の写真を投稿してください。",
		focusItems: ["牡蠣の土手鍋"],
		endsOn: "2027-01-30",
		budgetMinor: 10_000,
		currency: "JPY",
	},
	...extra,
});
let latest!: ReturnType<typeof usePostDisclosure>;
function Harness({ canPost = true, isNewPost = true }: { canPost?: boolean; isNewPost?: boolean }) {
	latest = usePostDisclosure("restaurant-1", { canPost, isNewPost });
	return (
		<>
			<PostCampaignNotice offer={latest.offer} />
			{isNewPost ? <PostDisclosureFields {...latest} /> : null}
		</>
	);
}
const open = async (element = <Harness />) => {
	let tree!: TestRenderer.ReactTestRenderer;
	await act(async () => {
		tree = TestRenderer.create(element);
	});
	return tree.root;
};
const has = (root: TestRenderer.ReactTestInstance, testID: string) => root.findAllByProps({ testID }).length > 0;

beforeEach(() => {
	mockOf.mockReset();
	mockUser.value = { id: "user-1", is_anonymous: false };
});

it("受け取りの登録がある人は募集に参加し、報酬を受け取らないことも選べる", async () => {
	mockOf.mockResolvedValue(offer());
	const root = await open();
	expect(has(root, "post-campaign-toggle")).toBe(true);
	expect(latest.input).toEqual({ campaign: { id: "campaign-1", isOptedOut: false } });
	act(() => latest.setIsOptedOut(true));
	expect(latest.input).toEqual({ campaign: { id: "campaign-1", isOptedOut: true } });
});

it("写真を選ぶ前から案内し、店舗の広告原資の総額を表示する。選ぶまでは何も送らない", async () => {
	mockOf.mockResolvedValue(offer());
	const root = await open(<Harness isNewPost={false} />);
	expect(has(root, "post-campaign")).toBe(true);
	const [budget] = root.findAllByProps({ testID: "post-campaign-budget" });
	expect([budget!.props.children].flat().join("")).toContain("10,000");
	expect(latest.input).toEqual({});
});

it("登録が無い人には案内だけを表示し、募集の id を送らない。金銭・無償の提供・招待・依頼の申告はできる", async () => {
	mockOf.mockResolvedValue(offer({ account: "none" }));
	const root = await open();
	expect(has(root, "post-campaign")).toBe(true);
	expect(has(root, "post-campaign-toggle")).toBe(false);
	expect(latest.input).toEqual({});
	const press = (kind: string) =>
		act(() => root.findAllByProps({ testID: `post-sponsor-${kind}` })[0]!.props.onPress());
	press("gift");
	press("instruction");
	expect(latest.input).toEqual({ sponsorKinds: ["gift", "instruction"] });
	press("gift");
	expect(latest.input).toEqual({ sponsorKinds: ["instruction"] });
	press("instruction");
	expect(latest.input).toEqual({});
});

it("店舗の関係者には、PR と表示されることだけを案内し、報酬の受け取りを選ばせない", async () => {
	mockOf.mockResolvedValue(offer({ isStoreMember: true }));
	const root = await open();
	expect(has(root, "post-campaign")).toBe(true);
	expect(has(root, "post-campaign-toggle")).toBe(false);
	expect(latest.input).toEqual({});
});

it("受け付けの停止中は、PR と表示されることを案内し、報酬の対象にしない。募集の無い店舗では案内しない", async () => {
	mockOf.mockResolvedValue(offer({ campaign: null, account: "none" }));
	const paused = await open();
	expect(has(paused, "post-campaign-paused")).toBe(true);
	expect(has(paused, "post-campaign-toggle")).toBe(false);
	expect(latest.input).toEqual({});
	mockOf.mockResolvedValue(offer({ campaign: null, account: "none", isSponsored: false }));
	expect(has(await open(), "post-campaign-paused")).toBe(false);
});

it("案内を読み込めないときは、通常の投稿として扱う", async () => {
	mockOf.mockRejectedValue(new Error("offline"));
	const root = await open();
	expect(has(root, "post-campaign")).toBe(false);
	expect(latest.input).toEqual({});
});

it("既存の写真を使う記録と、ログインしていない人では、募集を問い合わせない", async () => {
	await open(<Harness canPost={false} isNewPost={false} />);
	mockUser.value = null;
	await open();
	expect(mockOf).not.toHaveBeenCalled();
	expect(latest.input).toEqual({});
});
