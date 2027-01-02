/**
 * #2197 報酬の画面と、投稿に付く «PR» の表示で約束することを固定する。
 *
 * - 年齢・居住地・条件への同意の 3 つがそろうまで、登録できない
 * - 登録も報酬も無い人には、未払い報酬の額を見せない
 * - «PR» は、対価を受けた投稿にだけ表示し、選択すると理由を説明する
 */
import type { MyRewards, OpenCampaign } from "@shared/contracts/ads";
import type { PrReason } from "@shared/domain/ads/disclosure";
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
		ruleVersion: 7,
		weights: { map_open: 1, reservation: 5, visit: 10 },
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
	it("年齢・居住地・同意の 3 つがそろうまで登録できない。登録では、表示した条件の版を送る", () => {
		const onRegister = jest.fn();
		const root = open(rewardsOf(), onRegister);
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
		act(() => button(root).props.onPress());
		expect(onRegister).toHaveBeenCalledWith(7);
	});

	it("開始の条件が整うまでは «提供準備中» と表示し、登録を受け付けない", () => {
		for (const extra of [{ money: "off" as const }, { terms: null }]) {
			const root = open(rewardsOf(extra));
			expect(textsOf(root)).toContain("提供準備中");
			expect(has(root, "rewards-register")).toBe(false);
		}
		expect(has(open(rewardsOf()), "rewards-preparing")).toBe(false);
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
						reversedMinor: 0,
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

	it("確定後に取り消した報酬は、取り消した額を表示する。全額の取り消しを «報酬なし» とは表示しない", () => {
		const itemOf = (state: "confirmed" | "none", amountMinor: number) => ({
			campaignId: "c1",
			restaurantName: "見本酒場",
			dishMediaId: "m1",
			dishName: "鍋",
			endsOn: "2026-12-20",
			state,
			counts: { map_open: 1, reservation: 0, visit: 0 },
			amountMinor,
			reversedMinor: 210,
		});
		const partly = textsOf(open(rewardsOf({ account: "active", items: [itemOf("confirmed", 140)] })));
		expect(partly).toMatch(/確定額.*140/);
		expect(partly).toMatch(/取り消し.*210/);
		const whole = textsOf(open(rewardsOf({ account: "active", items: [itemOf("none", 0)] })));
		expect(whole).toMatch(/取り消し.*210/);
		expect(whole).not.toContain(i18n.t("Rewards.state_none"));
	});

	it("最低額に満たない報酬は、確定額と、入金がないことと翌月への繰越を知らせる", () => {
		const root = open(rewardsOf({ account: "active", unpaidMinor: 2400 }));
		expect(has(root, "rewards-carry")).toBe(true);
		expect(textsOf(root)).toMatch(/報酬確定額\n.*2,400/);
		expect(has(open(rewardsOf({ account: "active" })), "rewards-carry")).toBe(false);
	});

	it("振り込む月は、確定額・手数料の見込み・入金の予定額・予定日を表示する", () => {
		const nextPayout = { grossMinor: 3200, feeMinor: 510, netMinor: 2690 };
		const root = open(rewardsOf({ account: "active", unpaidMinor: 3200, nextPayout }));
		expect(has(root, "rewards-carry")).toBe(false);
		for (const text of ["3,200", "510", "2,690"]) expect(textsOf(root)).toContain(text);
		expect(textsOf(root)).toMatch(/1.*15|15.*1/);
		// 予定日を過ぎても振り込まれていない間は、過ぎた日を示さない
		const late = open(rewardsOf({ account: "active", unpaidMinor: 3200, nextPayout, nextPayoutOn: null }));
		expect(textsOf(late)).toContain("手続き中");
	});

	it("登録の前に、点数・分配率・1 名の上限・超えた額の扱い・振込日・最低額・手数料を、規則の値で示す", () => {
		const shown = textsOf(open(rewardsOf()));
		for (const text of ["来店 10 点", "予約 5 点", "表示 1 点"]) expect(shown).toContain(text);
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
	it("対価を受けた投稿にだけ付く", () => {
		expect(has(render(<PrBadge sponsorship={null} />), "pr-badge")).toBe(false);
		expect(has(render(<PrButton sponsorship={undefined} />), "pr-button")).toBe(false);
		expect(has(render(<PrBadge sponsorship={{ sponsorName: null, reasons: ["gift"] }} />), "pr-badge")).toBe(true);
	});

	const noteOf = (sponsorship: { sponsorName: string | null; reasons?: PrReason[] }) => {
		const root = render(<PrButton sponsorship={sponsorship as { sponsorName: string | null; reasons: PrReason[] }} />);
		expect(has(root, "pr-note")).toBe(false);
		act(() =>
			root
				.findAllByProps({ testID: "pr-button" })
				.find((node) => node.props.onPress)!
				.props.onPress(),
		);
		return textsOf(root);
	};
	it("選択すると、店舗の名前と、当てはまる理由だけを説明する", () => {
		const invited = noteOf({ sponsorName: "見本酒場", reasons: ["instruction"] });
		expect(invited).toContain("見本酒場の依頼");
		expect(invited).not.toMatch(/無償|広告費|金銭/);
		const both = noteOf({ sponsorName: "見本酒場", reasons: ["campaign", "gift"] });
		expect(both).toContain("広告費を支払っている募集");
		expect(both).toContain("無償の提供");
	});
	it("理由の無い応答・店舗の名前の無い応答でも、説明を表示する", () => {
		for (const sponsorship of [
			{ sponsorName: null },
			{ sponsorName: null, reasons: [] },
			{ sponsorName: null, reasons: ["payment" as const] },
		]) {
			expect(noteOf(sponsorship)).toMatch(/店舗から(対価|金銭)/);
		}
	});
});
