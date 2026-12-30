/**
 * #2197 報酬の画面で約束することを固定する。
 *
 * - 年齢・居住地・条件への同意の 3 つがそろうまで、登録できない
 * - 登録も報酬も無い人には、未払い報酬の額を見せない
 */
import type { MyRewards } from "@shared/contracts/ads";
import { act } from "react";
import TestRenderer, { type ReactTestInstance } from "react-test-renderer";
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
	nextPayoutOn: "2027-01-31",
	minPayoutMinor: 0,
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
		expect(has(root, "rewards-post")).toBe(true);
	});

	it("振込の受け付けの前は、登録を終えた人に再度の登録を求めない", () => {
		const root = open(rewardsOf({ money: "off", account: "incomplete" }));
		expect(has(root, "rewards-register")).toBe(false);
		expect(has(root, "rewards-unpaid")).toBe(true);
	});
});
