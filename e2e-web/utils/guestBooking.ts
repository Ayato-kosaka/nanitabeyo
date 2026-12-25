import type { Page } from "@playwright/test";
import { NOTIFICATION_CATEGORIES } from "@shared/api/v1/constants/notificationCategories";
import type {
	GetRestaurantByIdResponse,
	GetRestaurantProfileResponse,
	GetUserProfileResponse,
	MarkAllReadResponse,
	QueryMeNotificationPreferencesResponse,
	QueryNotificationsResponse,
	UnreadCountResponse,
} from "@shared/api/v1/res";
import type { MyRewards } from "@shared/contracts/ads";
import type { CouponRestaurants, PublicCoupon } from "@shared/contracts/coupons";
import type { PublicMenus, PublicPhotos } from "@shared/contracts/menus";
import type {
	GuestAlternatives,
	GuestBookingPage,
	GuestBookingSummary,
	GuestCreateResult,
	GuestHold,
	GuestReservation,
	GuestReservationList,
	GuestSlot,
	GuestSlots,
} from "@shared/contracts/guestBooking";
import { RESERVATION_NOTICE, WAITLIST_NOTICE, type GuestNoticeKind } from "@shared/domain/guestNotice";
import { addDays, toInstant } from "@shared/domain/serviceDate";
import { mockRestaurantDetail } from "./restaurantDetail";

/**
 * #2194 店のページから予約するまでの API を、ブラウザの中で差し替える。
 *
 * 【設計】
 * - 返す形は shared の契約の型で組む。契約が変われば、ここの型検査が落ちる
 * - 予約 1 件の状態だけは持つ（変更した日時・キャンセルが、次の読み取りに出る）。空席の計算は持たない。
 *   本物の計算と DB は api の結合テスト（guest-booking-*.int-spec.ts）が見ている
 * - ログインも差し替える。Supabase の匿名ログインの回数の上限を使わないため
 */
export const BOOKING_RESTAURANT_ID = "00000000-0000-4000-8000-0000000000a1";
const STORE_ID = "00000000-0000-4000-8000-0000000000b1";
const COURSE_ID = "00000000-0000-4000-8000-0000000000c1";
const POLICY_ID = "00000000-0000-4000-8000-0000000000d1";
const TOKEN = `nbm_${"e".repeat(43)}`;
const USER_ID = "00000000-0000-4000-8000-0000000000f1";
const RESERVATION_ID = "00000000-0000-4000-8000-0000000000e1";
const ZONE = "Asia/Tokyo";
const HOUR = 3_600_000;
export const STORE_NAME = "見本酒場 本店";
export const LONG_STORE_NAME = "とても長い名前の、海と山の幸を炭火でじっくり焼き上げる見本酒場 駅前中央通り本店 別館";
export const LONG_COURSE_NAME =
	"旬の魚と季節野菜をたっぷり使った、料理長おまかせの特別なお祝いコース（乾杯の飲み物つき）";

/** 会計の条件があるクーポン。条件の中身を画面に書くことを確かめる */
export const COUPON: PublicCoupon = {
	id: "00000000-0000-4000-8000-0000000000aa",
	title: "ビール1杯無料",
	benefitKind: "item",
	benefitMinor: 500,
	percentBp: null,
	currency: "JPY",
	minSpendMinor: 3000,
	perPartyLimit: 1,
	audience: "all",
	reuseDays: 0,
	validFrom: "2020-01-01",
	validUntil: "2099-12-31",
};

const todayInTokyo = () => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(new Date());
/** 3 日後。前日の確認も当日の連絡も出ない、ふつうの予約 */
const BOOKING_DATE = addDays(todayInTokyo(), 3);
const at = (date: string, minute: number) => toInstant(date, minute, ZONE).getTime();
/** その日の 19:00 */
export const BOOKING_START = at(BOOKING_DATE, 1140);
const MINUTES = [1050, 1080, 1110, 1140, 1170, 1200, 1230, 1260];

export type BookingScene = {
	storeName?: string;
	hasPhotos?: boolean;
	isFull?: boolean;
	/** 店が自分のページを持っていない（全体のほとんどの店） */
	isPlain?: boolean;
	hasLongCourse?: boolean;
	/** ネット予約を一時的に止めている店舗 */
	isPaused?: boolean;
	/** クーポンを 1 件公開している店舗 */
	hasCoupon?: boolean;
	/** カードの登録が要る予約 */
	needsCard?: boolean;
	/** すでに 1 件ある予約 */
	existing?: Partial<GuestReservation>;
};

/** 予約の画面が送った内容。書き込みはここで受け止める */
export type BookingCall = { method: string; path: string; body: unknown };

export async function mockBooking(page: Page, scene: BookingScene = {}): Promise<{ calls: BookingCall[] }> {
	const { storeName = STORE_NAME, isFull = false, isPlain = false } = scene;
	const calls: BookingCall[] = [];
	await mockSignIn(page);
	await mockRestaurantDetail(page, { withDishMedia: scene.hasPhotos, withPhone: true, withOpeningHours: true });

	const slot = (date: string, minute: number): GuestSlot => ({
		startMs: at(date, minute),
		minute,
		isFew: minute === 1140,
		endMs: at(date, minute) + 2 * HOUR,
		isAvailable: !isFull,
		reason: isFull ? "full" : null,
		shortStay: null,
	});
	const alternatives: GuestAlternatives = {
		times: [],
		days: [1, 2].map((days) => {
			const date = addDays(BOOKING_DATE, days);
			return { date, startMs: at(date, 1140), minute: 1140 };
		}),
		seatTypes: [],
		stores: [],
		canWait: true,
	};
	const slotsOf = (date: string): GuestSlots => ({
		date,
		slots: MINUTES.map((minute) => slot(date, minute)),
		dayReason: isFull ? "full" : null,
		alternatives: isFull ? alternatives : null,
	});
	const range = { minParty: 1, maxParty: 8, firstDate: todayInTokyo(), lastDate: addDays(todayInTokyo(), 60) };
	const summary: GuestBookingSummary = {
		state: scene.isPaused ? "paused" : "open",
		storeId: STORE_ID,
		key: "mihon-sakaba",
		timeZone: ZONE,
		pausedUntilMs: null,
		confirmMode: "instant",
		...range,
		next: isFull
			? { date: BOOKING_DATE, partySize: 2, slots: [] }
			: { date: BOOKING_DATE, partySize: 2, slots: MINUTES.map((minute) => slot(BOOKING_DATE, minute)) },
	};
	const bookingPage: GuestBookingPage = {
		storeId: STORE_ID,
		key: "mihon-sakaba",
		restaurantId: BOOKING_RESTAURANT_ID,
		storeName,
		storePhone: "+81300000000",
		timeZone: ZONE,
		isPractice: false,
		state: "open",
		pausedUntilMs: null,
		confirmMode: "instant",
		...range,
		isWaitlistOpen: true,
		courses: [
			{
				id: COURSE_ID,
				name: scene.hasLongCourse ? LONG_COURSE_NAME : "季節のコース",
				description: "前菜・お造り・焼き物・ご飯",
				priceAmount: 5000,
				priceCurrency: "JPY",
				priceUnit: "person",
				durationMinutes: 120,
				minParty: 1,
				maxParty: 8,
				imageUrls: [],
			},
		],
		seatTypes: [],
		questions: [],
		notePrompt: null,
		cancelPolicyText: null,
		changeDeadlineMinutes: 24 * 60,
	};

	let reservation: GuestReservation = {
		id: RESERVATION_ID,
		code: "ABC234",
		status: "confirmed",
		storeId: STORE_ID,
		storeKey: "mihon-sakaba",
		restaurantId: BOOKING_RESTAURANT_ID,
		storeName,
		storePhone: "+81300000000",
		storeAddress: "東京都千代田区丸の内1-1-1",
		timeZone: ZONE,
		isPractice: false,
		serviceDate: BOOKING_DATE,
		startMs: BOOKING_START,
		endMs: at(BOOKING_DATE, 1260),
		partySize: 2,
		childCount: 0,
		guestName: "見本 花子",
		courses: [],
		seatType: null,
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
		changeDeadlineMs: at(BOOKING_DATE, 1140) - 24 * HOUR,
		canChange: true,
		canCancel: true,
		...scene.existing,
	};
	let isMade = scene.existing !== undefined;
	const move = (startMs: number, partySize = reservation.partySize) => {
		reservation = { ...reservation, startMs, endMs: startMs + 2 * HOUR, partySize };
	};
	const holdOf = (): GuestHold => ({
		id: reservation.id,
		token: TOKEN,
		startMs: reservation.startMs,
		endMs: reservation.endMs,
		partySize: reservation.partySize,
		expiresMs: Date.now() + 10 * 60_000,
		confirmMode: "instant",
		terms: scene.needsCard
			? {
					policyId: POLICY_ID,
					kind: "card_guarantee",
					dueNowMinor: 0,
					maxFeeMinor: 10_000,
					currency: "JPY",
					lines: ["前日のキャンセル: 50%", "当日のキャンセル・ご連絡なし: 100%"],
				}
			: null,
	});
	const mine = (): GuestReservationList => ({
		items: isMade ? [{ ...reservation, token: TOKEN }] : [],
	});

	/** 上から順に見て、最初に合ったものを返す */
	const answer = (method: string, path: string, query: URLSearchParams, body: Record<string, unknown>): unknown => {
		const key = `${method} ${path}`;
		if (/^GET .*\/restaurants\/[^/]+\/booking$/.test(key)) return isPlain ? { state: "off" } : summary;
		if (key.endsWith("/booking/page")) return bookingPage;
		if (key.endsWith("/booking/calendar")) {
			const days = [];
			for (let date = query.get("from")!; date <= query.get("to")!; date = addDays(date, 1)) {
				const isOut = date < range.firstDate || date > range.lastDate;
				// `summary.next` と同じ日が、最初に空いている日になるようにする
				days.push({ date, state: isOut ? "not_open" : isFull || date < BOOKING_DATE ? "full" : "available" });
			}
			return { days };
		}
		if (key.startsWith("GET") && key.endsWith("/slots")) return slotsOf(query.get("date")!);
		if (key.endsWith("/coupons")) return { items: scene.hasCoupon ? [COUPON] : [] };
		if (key.endsWith("/coupon")) return { coupon: null };
		if (key.endsWith("/holds") || key.endsWith("/hold")) {
			if (typeof body.id === "string") reservation = { ...reservation, id: body.id };
			if (typeof body.startMs === "number") move(body.startMs, body.partySize as number);
			return holdOf();
		}
		if (key.endsWith("/confirm")) {
			isMade = true;
			const payment = scene.needsCard
				? {
						kind: "card_guarantee" as const,
						amountMinor: 0,
						currency: "JPY",
						payToken: "nbp_sample",
						url: "https://pay.example.invalid/pay/nbp_sample",
						expiresMs: Date.now() + 15 * 60_000,
					}
				: null;
			const status = scene.needsCard ? "hold" : "confirmed";
			reservation = { ...reservation, status, payment, guestName: String(body.name) };
			return { id: reservation.id, code: reservation.code, status, token: TOKEN, payment } satisfies GuestCreateResult;
		}
		if (key.endsWith("/cancel-preview")) {
			return {
				fee: { feeMinor: 0, currency: "JPY", rateBp: 0 },
				refund: { refundMinor: 0 },
				next: null,
			};
		}
		if (key.endsWith("/cancel")) {
			reservation = { ...reservation, status: "cancelled", cancelledBy: "guest", canChange: false, canCancel: false };
		}
		if (key.endsWith("/reconfirm")) reservation = { ...reservation, isGuestConfirmed: true };
		if (method === "PATCH") move((body.startMs as number) ?? reservation.startMs, body.partySize as number);
		if (key.endsWith("/booking/mine")) return mine();
		return reservation;
	};
	const respond = async (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
		const request = route.request();
		const url = new URL(request.url());
		const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
		const method = request.method();
		if (method !== "GET") calls.push({ method, path: url.pathname, body });
		await route.fulfill({ json: { success: true, data: answer(method, url.pathname, url.searchParams, body) } });
	};
	await page.route(/\/v1\/restaurants\/[^/?]+\/(booking|coupons)([/?]|$)/, respond);
	await page.route(/\/v1\/booking\//, respond);

	// 店舗提案の特典の行
	const benefits: CouponRestaurants = {
		items: scene.hasCoupon ? [{ ...COUPON, restaurantId: BOOKING_RESTAURANT_ID }] : [],
	};
	await page.route(/\/v1\/coupons\/restaurants(\?.*)?$/, (route) =>
		route.fulfill({ json: { success: true, data: benefits } }),
	);

	// 店の名前・写真の有無・予約を受けている店かどうか
	await page.route(new RegExp(`/v1/restaurants/${BOOKING_RESTAURANT_ID}(\\?.*)?$`), (route) => {
		const data = {
			restaurant: {
				id: BOOKING_RESTAURANT_ID,
				name: storeName,
				google_place_id: "e2e-booking-place",
				latitude: 35.681236,
				longitude: 139.767125,
				image_url: "",
			},
			meta: { reviewCount: 0, averageRating: 0, totalCents: 0, maxEndDate: null },
		} as unknown as GetRestaurantByIdResponse;
		return route.fulfill({ json: { success: true, data } });
	});
	await page.route(/\/v1\/restaurants\/[^/?]+\/profile(\?.*)?$/, (route) => {
		const data: GetRestaurantProfileResponse = {
			address: "東京都千代田区丸の内1-1-1",
			phone: { e164: "+81300000000", display: "03-0000-0000" },
			links: [],
			mapCenter: { lat: 35.681236, lng: 139.767125 },
			isManagedByStore: !isPlain,
			isClosed: false,
		};
		return route.fulfill({ json: { success: true, data } });
	});
	const menus: PublicMenus = { menus: [], updatedMs: null };
	const photos: PublicPhotos = { cover: null, photos: [] };
	for (const [part, data] of Object.entries({ menus, photos, news: [], videos: [], replies: [] })) {
		await page.route(new RegExp(`/v1/restaurants/[^/?]+/${part}(\\?.*)?$`), (route) =>
			route.fulfill({ json: { success: true, data } }),
		);
	}
	// 店のページで選んだ操作の記録（予約・電話・地図）
	await page.route(/\/v1\/restaurants\/[^/?]+\/actions(\?.*)?$/, (route) =>
		route.fulfill({ status: 201, json: { success: true, data: null } }),
	);
	// 設定の配信。空なら、アプリの既定値で動く
	await page.route(/config\.json(\?.*)?$/, (route) => route.fulfill({ json: { data: [] } }));
	return { calls };
}

/** 予約の通知が並ぶ «お知らせ» と、通知の設定。`mockBooking` の後に呼ぶ（会員としてログインし直す） */
export async function mockNotices(page: Page, storeName = STORE_NAME): Promise<void> {
	await mockSignIn(page, false);
	const kinds: GuestNoticeKind[] = ["reminder", "confirmed", "waitlist_open", "changed", "cancelled", "visit_followup"];
	const notices: QueryNotificationsResponse = {
		data: kinds.map((kind, index) => {
			const time = new Date(Date.now() - (index * 5 + 1) * HOUR).toISOString();
			return {
				notification: {
					id: `00000000-0000-4000-8000-0000000010${index}0`,
					action_type: kind,
					target_table: kind === "waitlist_open" ? WAITLIST_NOTICE : RESERVATION_NOTICE,
					target_id: RESERVATION_ID,
					actor_ids: [],
					idempotency_key: `notice-${index}`,
					created_at: time,
					updated_at: time,
				},
				actors: [],
				booking: {
					startMs: BOOKING_START,
					timeZone: ZONE,
					partySize: 2,
					deadlineMs: Date.now() + HOUR,
					storeName: index === 1 ? LONG_STORE_NAME : storeName,
					restaurantId: BOOKING_RESTAURANT_ID,
				},
			};
		}),
		nextCursor: null,
	};
	const preferences: QueryMeNotificationPreferencesResponse = {
		data: NOTIFICATION_CATEGORIES.map((category) => ({ category, enabled: true })),
	};
	const member: GetUserProfileResponse = {
		id: USER_ID,
		username: "mihon",
		display_name: "見本 花子",
		avatar_path: null,
		bio: null,
		preferred_locale: "ja-JP",
		last_login_at: null,
		deleted_at: null,
		created_at: new Date().toISOString(),
		updated_at: new Date().toISOString(),
		lock_no: 0,
	};
	const unread: UnreadCountResponse = { unread: 2 };
	const read: MarkAllReadResponse = { lastReadAt: new Date().toISOString() };
	const reply = (path: RegExp, data: unknown) =>
		page.route(path, (route) => route.fulfill({ json: { success: true, data } }));
	await reply(/\/v1\/notifications(\?.*)?$/, notices);
	await reply(/\/v1\/notifications\/unread-count/, unread);
	await reply(/\/v1\/notifications\/mark-all-read/, read);
	await reply(/\/v1\/users\/me\/notification-preferences/, preferences);
	await reply(new RegExp(`/v1/users/${USER_ID}$`), member);
	await reply(/\/v1\/users\/me\/rewards$/, { isAvailable: false } satisfies Partial<MyRewards>);
}

/** ログイン済みにする。予約は、会員登録をしていない利用者（匿名）でもできる */
async function mockSignIn(page: Page, isAnonymous = true): Promise<void> {
	const now = Math.floor(Date.now() / 1000);
	const user = {
		id: USER_ID,
		aud: "authenticated",
		role: "authenticated",
		email: isAnonymous ? "" : "guest@example.com",
		is_anonymous: isAnonymous,
		app_metadata: {},
		user_metadata: {},
		identities: [],
		created_at: new Date().toISOString(),
		updated_at: new Date().toISOString(),
	};
	const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const session = {
		access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, exp: now + 36_000 })}.x`,
		token_type: "bearer",
		expires_in: 36_000,
		expires_at: now + 36_000,
		refresh_token: "e2e",
		user,
	};
	await page.route(/\/auth\/v1\//, (route) =>
		route.fulfill({ json: route.request().url().includes("/auth/v1/user") ? user : session }),
	);
	// 行動ログは受け止めて捨てる
	await page.route(/\/v1\/logs\//, (route) => route.fulfill({ json: { success: true, data: null } }));
	// 起動時の疎通確認。実際の API には接続しない
	await page.route(/\/health(\?.*)?$/, (route) => route.fulfill({ json: { success: true, data: { status: "ok" } } }));
}
