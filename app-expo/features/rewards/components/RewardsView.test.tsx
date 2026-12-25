/**
 * #2197 報酬の画面と、投稿に付く «PR» の表示で約束することを固定する。
 *
 * - 年齢・居住地・条件への同意の 3 つがそろうまで、登録できない
 * - 登録も報酬も無い人には、未払い報酬の額を見せない
 * - «PR» は、対価を受けた投稿にだけ表示し、選択すると理由を説明する
 */
import type { MyRewards, OpenCampaign } from "@shared/contracts/ads";
import { REWARD_NOTICE_KINDS } from "@shared/domain/ads/notice";
import { act } from "react";
import TestRenderer, { type ReactTestInstance } from "react-test-renderer";
import { PrBadge, PrButton } from "@/components/PrBadge";
import { RewardNoticeRow } from "@/features/rewards/components/RewardNoticeRow";
import { RewardsView } from "@/features/rewards/components/RewardsView";
import i18n from "@/lib/i18n";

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

const before = i18n.locale;
beforeAll(() => {
	i18n.locale = "ja-JP";
});
afterAll(() => {
	i18n.locale = before;
});

const rewardsOf = (extra: Partial<MyRewards> = {}): MyRewards => ({
	isAvailable: true,
	money: "fake",
	account: "none",
	currency: "JPY",
	unpaidMinor: 0,
	nextPayout: null,
	nextPayoutOn: "2027-01-15",
	terms: {
		creatorRateBp: 7000,
		capPerCreatorBp: 5000,
		payoutDay: 15,
		minPayoutMinor: 3000,
		payoutFeeFixedMinor: 495,
		payoutFeeRateBp: 55,
	},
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
const open = (rewards: MyRewards, onRegister = jest.fn(), campaigns: OpenCampaign[] = [], onWritePost = jest.fn()) =>
	render(
		<RewardsView
			rewards={rewards}
			campaigns={campaigns}
			isRegistering={false}
			onRegister={onRegister}
			onOpenPost={jest.fn()}
			onOpenRestaurant={jest.fn()}
			onWritePost={onWritePost}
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

	it("最低額に満たない報酬は、入金がないことと翌月への繰越を知らせる", () => {
		const root = open(rewardsOf({ account: "active", unpaidMinor: 2400 }));
		expect(has(root, "rewards-carry")).toBe(true);
		expect(has(open(rewardsOf({ account: "active" })), "rewards-carry")).toBe(false);
	});

	it("振り込む月は、確定額・手数料の見込み・入金の予定額・予定日を表示する", () => {
		const nextPayout = { grossMinor: 3200, feeMinor: 510, netMinor: 2690 };
		const root = open(rewardsOf({ account: "active", unpaidMinor: 3200, nextPayout }));
		expect(has(root, "rewards-carry")).toBe(false);
		for (const text of ["3,200", "510", "2,690"]) expect(textsOf(root)).toContain(text);
		expect(textsOf(root)).toMatch(/1.*15|15.*1/);
	});

	it("登録の前に、分配率・1 名の上限・余った額の扱い・振込日・最低額・手数料を、規則の値で示す", () => {
		const shown = textsOf(open(rewardsOf()));
		for (const text of ["70%", "50%", "15日", "3,000", "495", "0.55%"]) expect(shown).toContain(text);
		const { terms } = rewardsOf();
		const other = textsOf(open(rewardsOf({ terms: { ...terms!, creatorRateBp: 6500, capPerCreatorBp: null } })));
		expect(other).toContain("65%");
		expect(other).not.toMatch(/70%|50%/);
		// 条件が登録されていない環境では、数値を示さない
		expect(textsOf(open(rewardsOf({ terms: null })))).not.toContain("%");
	});

	it("条件が変わった人には、再度の同意を求める", () => {
		const root = open(rewardsOf({ account: "incomplete" }));
		expect(has(root, "rewards-register")).toBe(true);
		expect(textsOf(root)).toContain("条件を変更");
	});

	it("募集中の店舗には、広告原資の総額と終了日を表示し、投稿の画面を開ける", () => {
		const campaign = {
			id: "c1",
			restaurantId: "r1",
			restaurantName: "見本酒場",
			title: "冬の鍋",
			message: null,
			focusItems: [],
			endsOn: "2027-01-30",
			budgetMinor: 10_000,
			currency: "JPY",
		};
		const onWritePost = jest.fn();
		const root = open(rewardsOf(), jest.fn(), [campaign], onWritePost);
		expect(textsOf(root)).toContain("10,000");
		act(() =>
			root
				.findAllByProps({ testID: "rewards-campaign-post" })
				.find((node) => node.props.onPress)!
				.props.onPress(),
		);
		expect(onWritePost).toHaveBeenCalledWith("r1");
	});

	it("振込の受け付けの前は、登録を終えた人に再度の登録を求めない", () => {
		const root = open(rewardsOf({ money: "off", account: "incomplete" }));
		expect(has(root, "rewards-register")).toBe(false);
		expect(has(root, "rewards-unpaid")).toBe(true);
	});
});

describe("報酬の通知", () => {
	it.each(REWARD_NOTICE_KINDS)("%s: 金額を出さずに知らせ、選択すると報酬の画面を開く", (kind) => {
		const onPress = jest.fn();
		const root = render(
			<RewardNoticeRow kind={kind} createdAt="2027-01-15T00:00:00Z" locale="ja-JP" onPress={onPress} />,
		);
		expect(textsOf(root)).toContain("報酬");
		expect(textsOf(root)).not.toMatch(/円|¥/);
		act(() =>
			root
				.findAllByProps({ testID: `notification-item-${kind}` })
				.find((node) => node.props.onPress)!
				.props.onPress(),
		);
		expect(onPress).toHaveBeenCalledTimes(1);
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
