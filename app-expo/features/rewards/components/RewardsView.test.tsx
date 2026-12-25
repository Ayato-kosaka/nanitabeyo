/**
 * #2197 報酬の画面と、投稿に付く «PR» の表示で約束することを固定する。
 *
 * - 年齢・居住地・条件への同意の 3 つがそろうまで、登録できない
 * - 登録も報酬も無い人には、未払い報酬の額を見せない
 * - «PR» は、対価を受けた投稿にだけ表示し、選択すると理由を説明する
 */
import type { MyRewards } from "@shared/contracts/ads";
import { act } from "react";
import TestRenderer, { type ReactTestInstance } from "react-test-renderer";
import { PrBadge, PrButton } from "@/components/PrBadge";
import { RewardsView } from "@/features/rewards/components/RewardsView";

jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ selectionChanged: jest.fn(), lightImpact: jest.fn(), mediumImpact: jest.fn() }),
}));
jest.mock("@/components/PrimaryButton", () => ({
	PrimaryButton: (props: object) => {
		const { createElement } = jest.requireActual<typeof import("react")>("react");
		return createElement("primary-button", props);
	},
}));

const rewardsOf = (extra: Partial<MyRewards> = {}): MyRewards => ({
	isAvailable: true,
	money: "fake",
	account: "none",
	currency: "JPY",
	unpaidMinor: 0,
	nextPayoutMinor: 0,
	nextPayoutOn: "2027-01-15",
	terms: { creatorRateBp: 7000, capPerCreatorBp: 5000, payoutDay: 15, minPayoutMinor: 3000 },
	items: [],
	payouts: [],
	...extra,
});
const render = (element: React.ReactElement) => {
	let tree!: TestRenderer.ReactTestRenderer;
	act(() => {
		tree = TestRenderer.create(element);
	});
	return tree.root;
};
const open = (rewards: MyRewards, onRegister = jest.fn()) =>
	render(
		<RewardsView
			rewards={rewards}
			campaigns={[]}
			isRegistering={false}
			onRegister={onRegister}
			onOpenPost={jest.fn()}
			onOpenRestaurant={jest.fn()}
		/>,
	);
const has = (root: ReactTestInstance, testID: string) => root.findAllByProps({ testID }).length > 0;
const button = (root: ReactTestInstance) => root.findByProps({ testID: "rewards-register-button" });
const textsOf = (root: ReactTestInstance) =>
	root
		.findAll((node) => (node.type as unknown) === "Text")
		.map((node) => [node.props.children].flat().join(""))
		.join("\n");

describe("報酬の画面", () => {
	it("年齢・居住地・同意の 3 つがそろうまで登録できない", () => {
		const root = open(rewardsOf());
		expect(has(root, "rewards-unpaid")).toBe(false);
		for (const key of ["isAdult", "isResident", "isAgreed"]) {
			expect(button(root).props.disabled).toBe(true);
			act(() =>
				root
					.findAllByProps({ testID: `rewards-${key}` })
					.find((node) => node.props.onValueChange)!
					.props.onValueChange(true),
			);
		}
		expect(button(root).props.disabled).toBe(false);
	});

	it("登録した人には、未払い報酬と投稿ごとの状態を見せる", () => {
		const root = open(
			rewardsOf({
				account: "active",
				unpaidMinor: 1200,
				nextPayoutMinor: 1200,
				items: [
					{
						campaignId: "c1",
						restaurantName: "見本酒場",
						dishMediaId: "m1",
						dishName: "鍋",
						endsOn: "2026-12-20",
						state: "confirmed",
						counts: { map_open: 3, reservation: 1, visit: 1 },
						amountMinor: 1200,
					},
				],
			}),
		);
		expect(has(root, "rewards-register")).toBe(false);
		expect(textsOf(root)).toMatch(/1,200/);
		// 振込日と最低額は、規則の版の値を表示する
		expect(textsOf(root)).toMatch(/15.*3,000/);
		expect(has(root, "rewards-post")).toBe(true);
	});

	it("振込の受け付けの前は、登録を終えた人に再度の登録を求めない", () => {
		const root = open(rewardsOf({ money: "off", account: "incomplete" }));
		expect(has(root, "rewards-register")).toBe(false);
		expect(has(root, "rewards-unpaid")).toBe(true);
	});
});

describe("PR の表示", () => {
	it("対価を受けた投稿にだけ付き、選択すると店舗の名前つきで説明する", () => {
		expect(has(render(<PrBadge sponsorship={null} />), "pr-badge")).toBe(false);
		expect(has(render(<PrButton sponsorship={undefined} />), "pr-button")).toBe(false);
		expect(has(render(<PrBadge sponsorship={{ sponsorName: null }} />), "pr-badge")).toBe(true);
		const root = render(<PrButton sponsorship={{ sponsorName: "見本酒場" }} />);
		expect(has(root, "pr-note")).toBe(false);
		act(() =>
			root
				.findAllByProps({ testID: "pr-button" })
				.find((node) => node.props.onPress)!
				.props.onPress(),
		);
		expect(textsOf(root)).toContain("見本酒場");
	});
});
