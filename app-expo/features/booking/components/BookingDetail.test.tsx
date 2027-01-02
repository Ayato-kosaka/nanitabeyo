/**
 * 予約 1 件の画面で、来店の前後に約束することを固定する。
 *
 * - 通知の «来店する» で開いた人の返事は、1 回だけお店へ送る。«キャンセルする» では、金額を見せてから決めてもらう
 * - 予約した直後の人に «来店の予定» を尋ねない
 * - カードの手続きは、アプリでは予約に続けて 1 回だけ開く
 */
import type { GuestReservation } from "@shared/contracts/guestBooking";
import type { ReminderReply } from "@shared/domain/guestNotice";
import { act } from "react";
import { Platform } from "react-native";
import TestRenderer from "react-test-renderer";
import { BookingDetail } from "@/features/booking/components/BookingDetail";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import i18n from "@/lib/i18n";

const mockOpenBrowser = jest.fn(() => Promise.resolve({ type: "dismiss" }));
jest.mock("expo-web-browser", () => ({
	openBrowserAsync: (...input: unknown[]) => mockOpenBrowser(...(input as [])),
	WebBrowserPresentationStyle: { PAGE_SHEET: "pageSheet" },
}));
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/components/SkeletonShimmer", () => ({ SkeletonShimmer: () => null }));
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: jest.fn() }) }));
let mockIsAnonymous = false;
jest.mock("@/contexts/AuthProvider", () => ({
	useAuth: () => ({ user: { id: "u1", is_anonymous: mockIsAnonymous } }),
}));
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
	hasEmail: true,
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
const api = {
	reconfirm,
	coupon: () => Promise.resolve({ coupon: null }),
	cancelPreview: () => new Promise(() => {}),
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
beforeEach(() => jest.clearAllMocks());
afterEach(close);

describe("#2267 お店の確認を待つ予約の案内", () => {
	afterEach(() => {
		mockIsAnonymous = false;
	});
	const texts = () => JSON.stringify(screen!.toJSON());
	const waiting = (hasEmail: boolean) => bookingOf({ status: "requested", hasEmail });

	it.each([
		["ログインしている利用者", false, false, "requestedBodyApp"],
		["ログインしていない利用者", true, true, "requestedBody"],
		["ログインしておらず、メールアドレスも無い利用者", true, false, "requestedBodyNoEmail"],
	])("%sには、実際に送る手段を案内する", async (_, isAnonymous, hasEmail, key) => {
		mockIsAnonymous = isAnonymous;
		await open(waiting(hasEmail));
		expect(texts()).toContain(i18n.t(`Booking.${key}`));
	});
});

describe("来店の予定の確認", () => {
	it("来店が近い予約で尋ねる。開いただけではお店へ送らない", async () => {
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

	it("通知の «来店する» は、1 回だけお店へ送る", async () => {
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
