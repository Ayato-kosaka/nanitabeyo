/**
 * 予約 1 件の画面で、来店の前後に約束することを固定する。
 *
 * - 通知の «来店する» で開いた人の返事は、1 回だけ店舗へ送る。«キャンセルする» では、金額を見せてから決めてもらう
 * - 予約した直後の人に «来店の予定» を尋ねない
 * - カードの手続きは、アプリでは予約に続けて 1 回だけ開く
 * - キャンセル料を表示するまで、キャンセルは確定できない
 * - 遅刻の連絡は、時間を選択しただけでは送信しない
 */
import type { GuestReservation } from "@shared/contracts/guestBooking";
import type { ReminderReply } from "@shared/domain/guestNotice";
import { act } from "react";
import { Platform } from "react-native";
import TestRenderer from "react-test-renderer";
import { BookingDetail } from "@/features/booking/components/BookingDetail";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";

const mockOpenBrowser = jest.fn(() => Promise.resolve({ type: "dismiss" }));
jest.mock("expo-web-browser", () => ({
	openBrowserAsync: (...input: unknown[]) => mockOpenBrowser(...(input as [])),
	WebBrowserPresentationStyle: { PAGE_SHEET: "pageSheet" },
}));
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@react-navigation/native", () => ({ useNavigation: () => ({}), usePreventRemove: jest.fn() }));
jest.mock("expo-image", () => ({ Image: "Image" }));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/components/SkeletonShimmer", () => ({ SkeletonShimmer: () => null }));
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: jest.fn() }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useLogger", () => {
	const logFrontendEvent = jest.fn();
	return { useLogger: () => ({ logFrontendEvent }) };
});
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ selectionChanged: jest.fn(), lightImpact: jest.fn() }),
}));
jest.mock("@/features/booking/lib/calendar", () => ({ addToCalendar: jest.fn() }));
jest.mock("@/components/KeyboardAwareForm", () => ({
	KeyboardAwareForm: ({
		children,
		bottomNode,
	}: {
		children: (focus: object) => React.ReactNode;
		bottomNode?: React.ReactNode;
	}) => (
		<>
			{children({ recordY: () => () => {}, onFocusFactory: () => () => {} })}
			{bottomNode}
		</>
	),
}));

const HOUR = 3_600_000;
const bookingOf = (extra: Partial<GuestReservation> = {}): GuestReservation => ({
	id: "b1",
	code: "ABC234",
	status: "confirmed",
	storeId: "s1",
	storeKey: "sample",
	restaurantId: "r1",
	storeName: "見本酒場",
	storePhone: null,
	storeAddress: null,
	timeZone: "Asia/Tokyo",
	isPractice: false,
	startMs: Date.now() + 20 * HOUR,
	endMs: Date.now() + 22 * HOUR,
	serviceDate: "2027-01-10",
	partySize: 2,
	childCount: 0,
	seatType: null,
	courses: [],
	guestName: "見本 花子",
	request: null,
	allergies: [],
	occasion: null,
	lateMinutes: null,
	isGuestConfirmed: false,
	cancelledBy: null,
	holdExpiresMs: null,
	paymentStatus: "none",
	payment: null,
	settlement: null,
	cancelPolicyText: null,
	changeDeadlineMs: Date.now() + 10 * HOUR,
	canChange: true,
	canCancel: true,
	...extra,
});
const reconfirm = jest.fn(() => Promise.resolve());
const cancel = jest.fn();
const cancelPreview = jest.fn();
const coupon = jest.fn();
const late = jest.fn(() => Promise.resolve());
const api = {
	late,
	reconfirm,
	cancel,
	cancelPreview,
	coupon,
	page: () => Promise.resolve({ courses: [{ id: "c1", imageUrls: ["https://cdn.example.invalid/course.jpg"] }] }),
	thumbnail: () => Promise.resolve(null),
} as unknown as BookingApi;

let screen: TestRenderer.ReactTestRenderer | null = null;
const close = () => {
	act(() => screen?.unmount());
	screen = null;
};
const open = async (booking: GuestReservation, options: { reply?: ReminderReply; isNew?: boolean } = {}) => {
	const element = (
		<BookingDetail
			api={api}
			token="t"
			booking={booking}
			isNew={options.isNew ?? false}
			isStale={false}
			reply={options.reply ?? null}
			onBack={jest.fn()}
			onChanged={jest.fn()}
			onStore={jest.fn()}
			onReview={jest.fn()}
		/>
	);
	close();
	await act(async () => {
		screen = TestRenderer.create(element);
	});
	await act(async () => screen?.update(element));
};
const has = (testID: string) => screen!.root.findAllByProps({ testID }).length > 0;
beforeEach(() => {
	jest.clearAllMocks();
	cancelPreview.mockReturnValue(new Promise(() => {}));
	coupon.mockResolvedValue({ coupon: null });
});
afterEach(close);

describe("来店の予定の確認", () => {
	it("来店が近い予約で尋ねる。開いただけでは店舗へ送らない", async () => {
		await open(bookingOf());
		expect(has("booking-visit-submit")).toBe(true);
		expect(reconfirm).not.toHaveBeenCalled();
	});

	it.each([
		["来店がまだ先の予約", { startMs: Date.now() + 72 * HOUR }, false],
		["回答済みの予約", { isGuestConfirmed: true }, false],
		["キャンセルした予約", { status: "cancelled" }, false],
		["予約した直後", {}, true],
	] as const)("%sでは尋ねない", async (_name, extra, isNew) => {
		await open(bookingOf(extra), { isNew });
		expect(has("booking-visit-submit")).toBe(false);
	});

	it("通知の «来店する» は、1 回だけ店舗へ送る", async () => {
		await open(bookingOf(), { reply: "visit" });
		expect(reconfirm).toHaveBeenCalledTimes(1);
		// もう回答している予約では送らない
		await open(bookingOf({ isGuestConfirmed: true }), { reply: "visit" });
		expect(reconfirm).toHaveBeenCalledTimes(1);
	});

	it("通知の «キャンセルする» は、キャンセルの確認を開くだけ。できない予約では予約の内容を出す", async () => {
		await open(bookingOf(), { reply: "cancel" });
		expect(has("booking-cancel-confirm")).toBe(true);
		await open(bookingOf({ canCancel: false }), { reply: "cancel" });
		expect(has("booking-cancel-confirm")).toBe(false);
	});
});

describe("予約の内容と操作", () => {
	const course = { courseId: "c1", name: "季節のコース", quantity: 2, unitAmount: 4500, currency: "JPY" } as never;
	it("コースのある予約では、確定した直後だけ、コースの写真を表示する", async () => {
		await open(bookingOf({ courses: [course] }), { isNew: true });
		expect(has("booking-photo")).toBe(true);
		await open(bookingOf({ courses: [course] }));
		expect(has("booking-photo")).toBe(false);
		await open(bookingOf(), { isNew: true });
		expect(has("booking-photo")).toBe(false);
	});

	it("状態の見出しは、確定した直後と、終わった後だけ大きく出す。確定している間は、カードの中に小さく出す", async () => {
		const isHeader = () =>
			screen!.root.findAllByProps({ testID: "booking-status", accessibilityRole: "header" }).length > 0;
		await open(bookingOf(), { isNew: true });
		expect(isHeader()).toBe(true);
		await open(bookingOf());
		expect(has("booking-status")).toBe(true);
		expect(isHeader()).toBe(false);
		await open(bookingOf({ status: "cancelled" }));
		expect(isHeader()).toBe(true);
	});

	it("コースの合計額を、人数と一緒に表示する", async () => {
		await open(bookingOf({ courses: [course] }));
		const texts = screen!.root
			.findAll(({ props }) => typeof props.children === "string")
			.map(({ props }) => props.children);
		expect(texts.some((text) => /9,000/.test(text))).toBe(true);
	});

	it("変更・キャンセルの期限を過ぎたら、その操作を外し、電話だけを残す", async () => {
		const actions = () => ["change", "cancel", "call"].filter((name) => has(`booking-${name}`));
		await open(bookingOf({ storePhone: "+81300001234" }));
		expect(actions()).toEqual(["change", "cancel", "call"]);
		await open(bookingOf({ storePhone: "+81300001234", canChange: false, canCancel: false }));
		expect(actions()).toEqual(["call"]);
	});
});

describe("日時の変更", () => {
	const START = Date.UTC(2027, 0, 10, 9, 0);
	const dayOf = (date: string, startMs: number) => ({ date, startMs, minute: 1080 });
	const full = (days: object[]) => ({
		date: "2027-01-10",
		dayReason: "full",
		slots: [],
		alternatives: { times: [], days, seatTypes: [], stores: [], canWait: true },
	});
	const openChange = async (days: object[]) => {
		const store = { minParty: 1, maxParty: 8, firstDate: "2027-01-09", lastDate: "2027-02-08", courses: [] };
		Object.assign(api, {
			page: () => Promise.resolve({ ...store, storePhone: "+81300001234" }),
			calendar: () => Promise.resolve({ days: [] }),
			changeSlots: () => Promise.resolve(full(days)),
		});
		await open(bookingOf({ startMs: START, serviceDate: "2027-01-10" }));
		await act(async () => {
			screen!.root
				.findAll((node) => node.props.testID === "booking-change" && typeof node.props.onPress === "function")
				.at(-1)!
				.props.onPress({});
		});
		await act(async () => {});
	};

	it("近い日の候補に、いまの予約と同じ日時を含めない。ほかに無ければ、電話を案内する", async () => {
		await openChange([dayOf("2027-01-10", START)]);
		expect(has("booking-change-none")).toBe(true);
		await openChange([dayOf("2027-01-10", START), dayOf("2027-01-12", START + 48 * HOUR)]);
		expect(has("booking-change-none")).toBe(false);
	});
});

describe("来店の後", () => {
	it("来店の記録がある予約にだけ、投稿の案内を出す", async () => {
		const past = { startMs: Date.now() - 5 * HOUR, endMs: Date.now() - 3 * HOUR };
		await open(bookingOf({ ...past, status: "left" }));
		expect(has("booking-review")).toBe(true);
		await open(bookingOf({ ...past, status: "no_show" }));
		expect(has("booking-review")).toBe(false);
	});
});

describe("カードの手続き", () => {
	const held = bookingOf({
		status: "hold",
		payment: {
			kind: "card_guarantee",
			amountMinor: 0,
			currency: "JPY",
			payToken: "p",
			url: "https://pay.example.invalid/pay/p",
			expiresMs: Date.now() + HOUR,
		},
	});
	it("予約に続けて 1 回だけ開く。あとから開いた画面では、ボタンで進む", async () => {
		await open(held, { isNew: true });
		expect(mockOpenBrowser).toHaveBeenCalledTimes(1);
		await open(held);
		expect(mockOpenBrowser).toHaveBeenCalledTimes(1);
		expect(has("booking-pay")).toBe(true);
	});

	it("ブラウザ版では、操作なしに新しいタブを開かない", async () => {
		const os = Platform.OS;
		Platform.OS = "web";
		await open(held, { isNew: true });
		Platform.OS = os;
		expect(mockOpenBrowser).not.toHaveBeenCalled();
	});
});

describe("キャンセルの確定", () => {
	const quoteOf = (feeMinor: number) => ({
		fee: { feeMinor, currency: "JPY" },
		refund: { refundMinor: 0 },
		next: null,
	});
	const button = () =>
		screen!.root.findAll(
			(node) => node.props.testID === "booking-cancel-confirm" && "disabled" in node.props && "onPress" in node.props,
		);
	const canConfirm = () => button().every((node) => !node.props.disabled);
	const press = (testID: string) =>
		act(async () => {
			await screen!.root
				.findAll((node) => node.props.testID === testID && typeof node.props.onPress === "function")
				.at(-1)!
				.props.onPress({});
		});
	const fee = () => screen!.root.findAllByProps({ testID: "booking-cancel-fee" }).at(-1)?.props.children as string;

	it("金額の取得中と、取得に失敗したときは確定できない。取得し直して表示できたら確定できる", async () => {
		await open(bookingOf(), { reply: "cancel" });
		expect(button().length).toBeGreaterThan(0);
		expect(canConfirm()).toBe(false);

		cancelPreview.mockRejectedValue(new Error("offline"));
		await open(bookingOf(), { reply: "cancel" });
		expect(canConfirm()).toBe(false);

		cancelPreview.mockResolvedValue(quoteOf(3000));
		await press("booking-cancel-fee-retry");
		expect(fee()).toMatch(/3,000/);
		expect(canConfirm()).toBe(true);
	});

	it("登録のカードへ請求が発生する場合だけ、確定のボタンに金額を書く", async () => {
		const labels = () => JSON.stringify(button().map(({ props }) => props.accessibilityLabel ?? props.label ?? null));
		const charged = { feeMinor: 9000, rateBp: 5000, baseMinor: 18000, isCapped: false, currency: "JPY" };
		cancelPreview.mockResolvedValue({ fee: charged, refund: { refundMinor: 0, uncollectedMinor: 9000 }, next: null });
		await open(bookingOf(), { reply: "cancel" });
		expect(has("booking-cancel-basis")).toBe(true);
		expect(labels()).toMatch(/Booking\.cancelPay|9,000/);

		// 支払い済みの分から差し引く場合は、新たに支払う額が無い
		cancelPreview.mockResolvedValue({ fee: charged, refund: { refundMinor: 9000, uncollectedMinor: 0 }, next: null });
		await open(bookingOf(), { reply: "cancel" });
		expect(labels()).not.toMatch(/Booking\.cancelPay|9,000/);
	});

	it("金額が変わったと断られたら、新しい金額を表示するまで確定できない", async () => {
		cancelPreview.mockResolvedValueOnce(quoteOf(3000));
		await open(bookingOf(), { reply: "cancel" });
		let show!: (quote: object) => void;
		cancelPreview.mockReturnValueOnce(new Promise((resolve) => (show = resolve)));
		cancel.mockRejectedValueOnce(Object.assign(new Error("FEE_CHANGED"), { errorCode: "FEE_CHANGED", status: 409 }));

		await press("booking-cancel-confirm");
		expect(cancel).toHaveBeenCalledWith("t", expect.objectContaining({ shownFeeMinor: 3000 }));
		expect(canConfirm()).toBe(false);

		await act(async () => show(quoteOf(6000)));
		expect(fee()).toMatch(/6,000/);
		expect(canConfirm()).toBe(true);
	});
});

describe("キャンセルの後", () => {
	const settled = (settlement: GuestReservation["settlement"]) => bookingOf({ status: "cancelled", settlement });
	const words = () =>
		screen!.root
			.findAllByProps({ testID: "booking-settlement" })[0]
			.findAll((node) => typeof node.props.children === "string")
			.map((node) => node.props.children as string)
			.join("\n");

	it("キャンセル料と返金の額を残す。カードの手続きが無かった予約では出さない", async () => {
		await open(settled({ fee: "paid", feeMinor: 3000, refundMinor: 7000, currency: "JPY" }));
		expect(words()).toMatch(/3,000[\s\S]*7,000/);
		await open(settled({ fee: "due", feeMinor: 2700, refundMinor: 0, currency: "JPY" }));
		expect(words()).toMatch(/2,700/);
		await open(settled(null));
		expect(has("booking-settlement")).toBe(false);
	});
});

describe("予約に付いたクーポン（#2236）", () => {
	const attached = (state: string, reason: string | null = null) => ({
		coupon: {
			id: "c",
			useId: "u",
			title: "ビール1杯無料",
			benefitKind: "item",
			benefitMinor: null,
			percentBp: null,
			minSpendMinor: 3000,
			currency: "JPY",
			audience: "all",
			validFrom: "2026-12-01",
			validUntil: "2027-01-31",
			state,
			reason,
		},
	});

	it.each([
		["ご利用の前", "reserved", null, true],
		["ご利用の後", "used", null, true],
		["来店日が期間の外へ変わったとき", "released", "out_of_period", true],
		["キャンセルした予約", "released", null, false],
		["条件を満たさなかったとき", "not_used", "below_min_spend", false],
	] as const)("%s", async (_name, state, reason, isShown) => {
		coupon.mockResolvedValue(attached(state, reason));
		await open(bookingOf());
		expect(has("booking-coupon")).toBe(isShown);
	});
});

describe("遅刻の連絡", () => {
	const press = (testID: string) =>
		act(async () => {
			const [button] = screen!.root.findAll(
				({ props }) => props.testID === testID && typeof props.onPress === "function",
			);
			button!.props.onPress();
		});
	const today = { startMs: Date.now() + HOUR / 2, endMs: Date.now() + 2 * HOUR, canChange: false, canCancel: false };

	it("時間を選択しただけでは送信しない。選び直した後、ボタンを押すと 1 回だけ送信する", async () => {
		await open(bookingOf(today));
		expect(has("booking-late-send")).toBe(false);
		await press("booking-late-10");
		await press("booking-late-20");
		expect(late).not.toHaveBeenCalled();
		await press("booking-late-send");
		expect(late.mock.calls).toEqual([["t", 20]]);
		expect(has("booking-late-send")).toBe(false);
	});

	it("送信済みの時間を選択しても、同じ連絡を繰り返し送信できない", async () => {
		await open(bookingOf({ ...today, lateMinutes: 10 }));
		await press("booking-late-10");
		expect(has("booking-late-send")).toBe(false);
	});
});
