/**
 * 予約の流れ（日時 → コースと席 → 連絡先 → 確定）で、客が損をしない約束を固定する。
 *
 * - 店のページで時刻を押してきた人には、同じ時刻をもう一度押させない。URL を開いただけの人の席は押さえない
 * - 押さえが切れていても、まだ空いていれば取り直して、そのまま決める
 * - 埋まっていたら日時の画面へ戻す
 * - 戻る操作は 1 画面ずつ。入力した内容は残り、最初の画面から離れると、確保した席を手放す
 */
import { readBookingLink } from "@shared/domain/guestBooking";
import type { GuestBookingPage } from "@shared/contracts/guestBooking";
import { act } from "react";
import TestRenderer from "react-test-renderer";
import { ReserveFlow } from "@/features/booking/components/ReserveFlow";
import i18n from "@/lib/i18n";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";

jest.mock("expo-crypto", () => ({ randomUUID: () => "0f1e2d3c-0000-4000-8000-000000000001" }));
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@react-navigation/native", () => ({
	...jest.requireActual("@react-navigation/native"),
	useNavigation: () => ({}),
	usePreventRemove: jest.fn(),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/components/SkeletonShimmer", () => ({ SkeletonShimmer: () => null }));
jest.mock("@/contexts/AuthProvider", () => ({ useAuth: () => ({ user: { id: "u1", email: "guest@example.com" } }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useLogger", () => {
	const logFrontendEvent = jest.fn();
	return { useLogger: () => ({ logFrontendEvent }) };
});
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ selectionChanged: jest.fn(), successNotification: jest.fn(), errorNotification: jest.fn() }),
}));
jest.mock("@/components/KeyboardAwareForm", () => ({
	KeyboardAwareForm: ({
		children,
		bottomNode,
	}: {
		children: (focus: object) => React.ReactNode;
		bottomNode?: React.ReactNode;
	}) => [
		children({ recordY: () => () => {}, registerInput: () => () => {}, onFocusFactory: () => () => {} }),
		bottomNode,
	],
}));

const NOW = Date.UTC(2027, 0, 9, 0, 0);
const at = (hour: number) => Date.UTC(2027, 0, 10, hour - 9, 0);
const PAGE: GuestBookingPage = {
	storeId: "s1",
	key: "sample",
	restaurantId: "r1",
	storeName: "見本酒場",
	storePhone: null,
	timeZone: "Asia/Tokyo",
	isPractice: false,
	state: "open",
	pausedUntilMs: null,
	confirmMode: "instant",
	minParty: 1,
	maxParty: 8,
	firstDate: "2027-01-09",
	lastDate: "2027-02-08",
	isWaitlistOpen: true,
	courses: [],
	seatTypes: [],
	questions: [],
	notePrompt: null,
	cancelPolicyText: null,
	changeDeadlineMinutes: 180,
};
const slot = (hour: number, isAvailable: boolean) => ({
	startMs: at(hour),
	endMs: at(hour + 2),
	minute: hour * 60,
	isFew: false,
	isAvailable,
	reason: isAvailable ? null : ("full" as const),
	shortStay: null,
});
const refusal = (errorCode: string, status: number) => Object.assign(new Error(errorCode), { errorCode, status });

function setUp(search: string, { isTimePicked = true, page = {}, api = {}, coupon = null as string | null } = {}) {
	const calls = {
		calendar: jest.fn().mockResolvedValue({ days: [] }),
		slots: jest.fn().mockResolvedValue({
			date: "2027-01-10",
			dayReason: null,
			slots: [slot(18, true), slot(19, false)],
			alternatives: null,
		}),
		hold: jest.fn().mockResolvedValue({
			token: "hold-token",
			expiresMs: NOW + 600_000,
			startMs: at(18),
			endMs: at(20),
			partySize: 2,
			terms: null,
			payment: null,
		}),
		changeHold: jest.fn(),
		releaseHold: jest.fn().mockResolvedValue({}),
		coupons: jest.fn().mockResolvedValue({ items: [] }),
		thumbnail: jest.fn().mockResolvedValue(null),
		confirm: jest.fn().mockResolvedValue({ id: "b1", code: "A1B2C3", status: "confirmed", token: "guest-token" }),
		...api,
	};
	const onBooked = jest.fn();
	const onLeave = jest.fn();
	const onOtherStore = jest.fn();
	let tree!: TestRenderer.ReactTestRenderer;
	const settle = () => act(async () => void (await jest.advanceTimersByTimeAsync(20)));
	const start = async () => {
		act(() => {
			tree = TestRenderer.create(
				<ReserveFlow
					api={calls as unknown as BookingApi}
					page={{ ...PAGE, ...page }}
					link={readBookingLink(search)}
					fromCouponId={coupon}
					isTimePicked={isTimePicked}
					onLeave={onLeave}
					onBooked={onBooked}
					onWaiting={jest.fn()}
					onOtherStore={onOtherStore}
				/>,
			);
		});
		await settle();
	};
	const find = (testID: string) => tree.root.findAll((node) => node.props.testID === testID);
	return {
		calls,
		onBooked,
		onLeave,
		onOtherStore,
		start,
		find,
		has: (testID: string) => find(testID).length > 0,
		texts: () =>
			tree.root.findAll((node) => typeof node.props.children === "string").map(({ props }) => props.children),
		press: async (testID: string) => {
			act(() =>
				find(testID)
					.find((node) => node.props.onPress)!
					.props.onPress(),
			);
			await settle();
		},
		fill: (testID: string, text: string) =>
			act(() =>
				find(testID)
					.find((node) => node.props.onChangeText)!
					.props.onChangeText(text),
			),
		end: () => act(() => tree.unmount()),
	};
}
let flow: ReturnType<typeof setUp>;

beforeAll(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
	jest.useFakeTimers({ now: NOW });
});
afterEach(() => {
	flow.end();
	jest.useRealTimers();
});

const PICKED = "date=2027-01-10&time=1080&party=2";

it("店のページで押した時刻は、そのまま押さえて連絡先から始める", async () => {
	flow = setUp(PICKED);
	await flow.start();
	expect(flow.calls.hold).toHaveBeenCalledTimes(1);
	expect(flow.calls.hold.mock.calls[0]).toEqual([
		expect.any(String),
		expect.objectContaining({ startMs: at(18), partySize: 2 }),
	]);
	expect(flow.has("booking-submit")).toBe(true);

	await flow.press("booking-submit");
	expect(flow.calls.confirm).not.toHaveBeenCalled();
	flow.fill("booking-name", "見本 花子");
	await flow.press("booking-submit");
	expect(flow.calls.confirm).toHaveBeenCalledWith("hold-token", expect.objectContaining({ name: "見本 花子" }));
	expect(flow.onBooked).toHaveBeenCalledWith(expect.objectContaining({ id: "b1" }));
});

it("URL を開いただけの人の席は押さえない。時刻を押したところで押さえる", async () => {
	flow = setUp(PICKED, { isTimePicked: false });
	await flow.start();
	expect(flow.calls.hold).not.toHaveBeenCalled();
	await flow.press("booking-slot-1080");
	expect(flow.calls.hold).toHaveBeenCalledTimes(1);
});

it("押した時刻が、開く間に埋まっていたら、日時の画面で伝える", async () => {
	flow = setUp("date=2027-01-10&time=1140&party=2");
	await flow.start();
	expect(flow.calls.hold).not.toHaveBeenCalled();
	expect(flow.has("booking-day-empty")).toBe(true);
	expect(flow.has("booking-slot-1080")).toBe(true);
});

it("席の種類がある店では、連絡先の前にコースと席を選ぶ", async () => {
	flow = setUp(PICKED, {
		page: {
			seatTypes: [
				{ id: "a", name: "テーブル" },
				{ id: "b", name: "カウンター" },
			],
		},
	});
	await flow.start();
	expect(flow.has("booking-submit")).toBe(false);
	await flow.press("booking-next");
	expect(flow.has("booking-submit")).toBe(true);
	expect(flow.calls.hold).toHaveBeenCalledTimes(1);
});

it("押さえが先に外れていても、まだ空いていれば取り直して、1 回で決まる", async () => {
	const confirm = jest
		.fn()
		.mockRejectedValueOnce(refusal("NOT_FOUND", 404))
		.mockResolvedValue({ id: "b1", code: "A1B2C3", status: "confirmed", token: "guest-token" });
	flow = setUp(PICKED, { api: { confirm } });
	await flow.start();
	flow.fill("booking-name", "見本 花子");
	await flow.press("booking-submit");
	expect(flow.calls.hold).toHaveBeenCalledTimes(2);
	expect(flow.onBooked).toHaveBeenCalledTimes(1);
});

it("戻る操作は 1 画面ずつ。人数・日付・時刻・入力した内容が残り、最初の画面から離れると席を手放す", async () => {
	flow = setUp("date=2027-01-10&time=1080&party=3", { api: withCoupons() });
	await flow.start();
	await flow.press("booking-coupon-now");
	await flow.press("booking-next");
	flow.fill("booking-name", "見本 花子");

	await flow.press("reserve-screen-back");
	expect(flow.has("booking-coupons")).toBe(true);
	await flow.press("reserve-screen-back");
	expect(flow.has("booking-slot-1080")).toBe(true);
	expect(flow.onLeave).not.toHaveBeenCalled();
	expect(flow.calls.releaseHold).not.toHaveBeenCalled();

	// 同じ時刻を選ぶと、同じ席のまま進む。選んだクーポンと名前は残っている
	flow.calls.changeHold.mockResolvedValue(await flow.calls.hold.mock.results[0]!.value);
	await flow.press("booking-slot-1080");
	expect(flow.calls.hold).toHaveBeenCalledTimes(1);
	expect(flow.calls.changeHold).toHaveBeenLastCalledWith("hold-token", expect.objectContaining({ partySize: 3 }));
	expect(flow.find("booking-name").some(({ props }) => props.value === "見本 花子")).toBe(true);
	expect(words("booking-hold-benefit")).toContain("500");

	await flow.press("reserve-screen-back");
	await flow.press("reserve-screen-back");
	await flow.press("reserve-screen-back");
	expect(flow.onLeave).toHaveBeenCalledTimes(1);
	flow.end();
	expect(flow.calls.releaseHold).toHaveBeenCalledWith("hold-token");
	await flow.start();
});

it("予約が決まった後は、席を手放さない", async () => {
	flow = setUp(PICKED);
	await flow.start();
	flow.fill("booking-name", "見本 花子");
	await flow.press("booking-submit");
	flow.end();
	expect(flow.calls.releaseHold).not.toHaveBeenCalled();
	await flow.start();
});

it("選んだ時刻が先に満席になった場合は、時刻の一覧の上に 1 回だけ書く", async () => {
	flow = setUp(PICKED, { isTimePicked: false, api: { hold: jest.fn().mockRejectedValue(refusal("full", 409)) } });
	await flow.start();
	flow.calls.slots.mockResolvedValue({
		date: "2027-01-10",
		dayReason: null,
		slots: [slot(18, false), slot(19, true)],
		alternatives: null,
	});
	await flow.press("booking-slot-1080");
	expect(words("booking-day-empty")).toContain(i18n.t("Booking.slotGoneTitle", { time: "18:00" }));
	expect(flow.has("booking-problem")).toBe(false);
	expect(flow.texts()).not.toContain(i18n.t("Booking.timeHint", { n: 10 }));
});

it("取り直しもできなければ、日時の画面へ戻して理由を出す", async () => {
	flow = setUp(PICKED, { api: { confirm: jest.fn().mockRejectedValue(refusal("full", 409)) } });
	await flow.start();
	flow.calls.hold.mockRejectedValue(refusal("full", 409));
	flow.fill("booking-name", "見本 花子");
	await flow.press("booking-submit");
	expect(flow.onBooked).not.toHaveBeenCalled();
	expect(flow.has("booking-problem")).toBe(true);
	expect(flow.has("booking-slot-1080")).toBe(true);
});

const coupon = (id: string, validFrom: string, validUntil: string) => ({
	id,
	title: `クーポン ${id}`,
	benefitKind: "amount_off" as const,
	benefitMinor: 500,
	percentBp: null,
	currency: "JPY",
	minSpendMinor: 3000,
	perPartyLimit: 1,
	audience: "all" as const,
	reuseDays: 0,
	validFrom,
	validUntil,
});
const COUPONS = {
	items: [coupon("now", "2027-01-01", "2027-01-10"), coupon("later", "2027-01-11", "2027-02-28")],
};

const withCoupons = (extra: object = {}) => ({ coupons: jest.fn().mockResolvedValue(COUPONS), ...extra });
const words = (testID: string) =>
	JSON.stringify(
		flow.find(testID).flatMap((node) => node.findAll(() => true).map(({ props }) => props.children)),
		(key, value) => (typeof value === "object" && value !== null && !Array.isArray(value) ? undefined : value),
	);

it("その来店日に使えるクーポンだけを、連絡先の前の画面に並べる。選んだ 1 枚を付けて確定する", async () => {
	flow = setUp(PICKED, { api: withCoupons() });
	await flow.start();
	expect(flow.has("booking-submit")).toBe(false);
	expect(flow.has("booking-coupon-now")).toBe(true);
	expect(flow.has("booking-coupon-later")).toBe(false);
	await flow.press("booking-coupon-now");
	await flow.press("booking-next");
	expect(flow.has("booking-coupons")).toBe(false);
	expect(words("booking-hold-benefit")).toContain("500");
	flow.fill("booking-name", "見本 花子");
	await flow.press("booking-submit");
	expect(flow.calls.confirm).toHaveBeenCalledWith("hold-token", expect.objectContaining({ couponId: "now" }));
});

it("クーポンの選択は任意で、「利用しない」を選択済みとして始める。選び直さなくても次へ進める", async () => {
	flow = setUp(PICKED, { api: withCoupons() });
	await flow.start();
	const isChecked = (testID: string) => flow.find(testID).some(({ props }) => props["aria-checked"] === true);
	expect(isChecked("booking-coupon-none")).toBe(true);
	expect(isChecked("booking-coupon-now")).toBe(false);
	await flow.press("booking-next");
	flow.fill("booking-name", "見本 花子");
	await flow.press("booking-submit");
	expect(flow.calls.confirm).toHaveBeenCalledWith("hold-token", expect.objectContaining({ couponId: null }));
});

it("店舗詳細で選んだ特典は選択済みにし、ほかに選ぶものが無ければ、連絡先へ進む", async () => {
	flow = setUp(PICKED, { api: withCoupons(), coupon: "now" });
	await flow.start();
	expect(flow.has("booking-coupons")).toBe(false);
	flow.fill("booking-name", "見本 花子");
	await flow.press("booking-submit");
	expect(flow.calls.confirm).toHaveBeenCalledWith("hold-token", expect.objectContaining({ couponId: "now" }));
});

it("店舗詳細で選んだ特典を利用できない日では、その旨を示し、利用できる最も近い日へ移れる", async () => {
	flow = setUp(PICKED, { api: withCoupons(), coupon: "later", isTimePicked: false });
	await flow.start();
	await flow.press("booking-coupon-date");
	expect(flow.calls.slots).toHaveBeenLastCalledWith(
		"sample",
		expect.anything(),
		"2027-01-11",
		expect.anything(),
		expect.anything(),
	);
	expect(flow.has("booking-coupon-unusable")).toBe(false);
	expect(flow.has("booking-coupon-usable")).toBe(true);
});

it("店舗詳細で選んだ特典を利用できない日のまま進んだ場合は、使えるものから選び直せる", async () => {
	flow = setUp(PICKED, { api: withCoupons(), coupon: "later", isTimePicked: false });
	await flow.start();
	expect(flow.has("booking-coupon-unusable")).toBe(true);
	await flow.press("booking-slot-1080");
	expect(flow.has("booking-coupon-now")).toBe(true);
	expect(flow.has("booking-submit")).toBe(false);
});

it("クーポンが使えないと断られたら、席を押さえたまま選択を外す。もう一度押すと付けずに決まる", async () => {
	const confirm = jest
		.fn()
		.mockRejectedValueOnce(refusal("COUPON_NOT_USABLE", 409))
		.mockResolvedValue({ id: "b1", code: "A1B2C3", status: "confirmed", token: "guest-token" });
	flow = setUp(PICKED, { api: withCoupons({ confirm }), coupon: "now" });
	await flow.start();
	flow.fill("booking-name", "見本 花子");
	await flow.press("booking-submit");
	expect(flow.has("booking-problem")).toBe(true);
	expect(flow.calls.hold).toHaveBeenCalledTimes(1);
	await flow.press("booking-submit");
	expect(confirm).toHaveBeenLastCalledWith("hold-token", expect.objectContaining({ couponId: null }));
	expect(flow.onBooked).toHaveBeenCalledTimes(1);
});

it("クーポンの一覧の応答が遅くても、席を確保したら次へ進める", async () => {
	flow = setUp(PICKED, { api: { coupons: jest.fn(() => new Promise(() => {})) } });
	await flow.start();
	await act(async () => void (await jest.advanceTimersByTimeAsync(3100)));
	expect(flow.has("booking-submit")).toBe(true);
});

it("コースを選ぶと、確定の直前に、コース名・人数分の合計を表示する", async () => {
	const course = {
		id: "c1",
		name: "季節のコース",
		description: null,
		priceAmount: 4500,
		priceCurrency: "JPY",
		priceUnit: "person" as const,
		durationMinutes: 120,
		minParty: 1,
		maxParty: 8,
		imageUrls: [],
	};
	flow = setUp(PICKED, { page: { courses: [course] } });
	await flow.start();
	await flow.press("booking-course-c1");
	flow.calls.changeHold.mockResolvedValue({ ...(await flow.calls.hold.mock.results[0]!.value) });
	await flow.press("booking-next");
	expect(words("booking-hold-choice")).toContain("季節のコース");
	expect(words("booking-order")).toContain("季節のコース");
	// 合計額と規約への同意の文は、画面の下に固定したボタンの直上に置く
	expect(words("booking-total")).toContain("9,000");
});

it("クーポンを読めなくても、予約はできる。クーポンの無い店では何も出さない", async () => {
	flow = setUp(PICKED, { api: { coupons: jest.fn().mockRejectedValue(refusal("NOT_FOUND", 404)) } });
	await flow.start();
	expect(flow.has("booking-coupons")).toBe(false);
	flow.fill("booking-name", "見本 花子");
	await flow.press("booking-submit");
	expect(flow.onBooked).toHaveBeenCalledTimes(1);
});
