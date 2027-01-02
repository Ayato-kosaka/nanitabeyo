import type { CampaignDetail, CampaignList, CampaignSummary } from "@shared/contracts/ads";
import type {
	Breakdown,
	DayFacts,
	DayReport,
	DiscoveryCounts,
	DiscoveryDay,
	DiscoveryReport,
	PostReport,
	ReservationReport,
	WeekReport,
} from "@shared/contracts/analytics";
import type { CouponList, CouponUses, CouponUseView, CouponView, ReservationCoupon } from "@shared/contracts/coupons";
import type { ExportHistory, ExportRecord } from "@shared/contracts/exports";
import type { VisitCounts } from "@shared/domain/analytics";
import { addDays, dayOfWeek } from "@shared/domain/serviceDate";
import { TODAY } from "./test";

/**
 * 週間レポート・日報・掲載実績・予約の分析・書き出し・投稿の募集・クーポンの API の代わり。形は本物の API と同じ型で書く。
 * 数は «表示の桁が増える・名前が長い・人が少なくて伏せる» がそろうように決めてある。
 */
const YESTERDAY = addDays(TODAY, -1);
const NOW_MS = Date.parse(`${TODAY}T19:10:00+09:00`);
const HOUR_MS = 3_600_000;
const LONG_NAME = "平日ディナーのご予約で、北海道厚岸産の牡蠣と季節の根菜の土手鍋を 1 組様に 1 つサービス";
const PICTURE =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='3'%3E%3Crect width='4' height='3' fill='%23b98a5a'/%3E%3C/svg%3E";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const range = (count: number) => Array.from({ length: count }, (_, index) => index);

/** 来店の人数から、組数・予約数・会計額などを決まった割合で作る。合計は画面が日別の値から計算する */
const visits = (people: number, extra: Partial<VisitCounts> = {}): VisitCounts => {
	const groups = Math.ceil(people / 3);
	return {
		people,
		groups,
		requested: Math.round(groups * 0.9),
		cancelled: Math.floor(groups / 12),
		noShow: Math.floor(groups / 30),
		noShowBase: Math.round(groups * 0.8),
		sales: people * 4920,
		billedPeople: people,
		...extra,
	};
};
const factsOf = (date: string, people: number, isClosed = false): DayFacts => ({
	...visits(people),
	date,
	isClosed,
	declined: Math.floor(people / 60),
	usedSeatMinutes: people * 104,
	openSeatMinutes: isClosed ? 0 : 28_800,
});
const breakdownOf = (key: string, people: number, previous: number | null): Breakdown => ({
	key,
	current: visits(people),
	previous: previous === null ? null : visits(previous),
});
/** many は比べる期間の記録もある店、one は昨日の 1 組だけの店 */
const channelsOf = (kind: string): Breakdown[] =>
	kind === "many"
		? [
				breakdownOf("store_page", 640, 598),
				breakdownOf("phone", 602, 655),
				breakdownOf("store_site", 306, 270),
				breakdownOf("walk_in", 296, 267),
			]
		: kind === "one"
			? [breakdownOf("phone", 2, null)]
			: [];
const guestsOf = (kind: string): Breakdown[] =>
	kind === "many"
		? [breakdownOf("first", 910, 870), breakdownOf("repeat", 354, 341), breakdownOf("unknown", 366, 380)]
		: kind === "one"
			? [breakdownOf("first", 2, null)]
			: [];
const daysOf = (kind: string, from: string, count: number): DayFacts[] =>
	range(count).map((n) => {
		const date = addDays(from, n);
		const people = kind === "many" ? 38 + ((n * 37) % 90) : kind === "one" && date === YESTERDAY ? 2 : 0;
		return factsOf(date, people, kind === "many" && dayOfWeek(date) === 3 && n > 7);
	});

function week(kind: string): WeekReport {
	const from = addDays(YESTERDAY, -6);
	const isMany = kind === "many";
	const people = isMany ? [42, 31, 38, 57, 118, 126, 74] : range(7).map((n) => (kind === "one" && n === 6 ? 2 : 0));
	const before = [40, 44, 36, 52, 109, 131, 60];
	const usual = [44, 48, 52, 60, 118, 121, 66];
	const booked = [41, 47, 12, 58, 109, 131, 0];
	return {
		from,
		to: YESTERDAY,
		today: TODAY,
		isLatest: true,
		recordedFrom: kind === "empty" ? null : isMany ? addDays(TODAY, -400) : YESTERDAY,
		comparableFrom: isMany || kind === "empty" ? null : addDays(TODAY, 14),
		currency: "JPY",
		days: people.map((count, n) => factsOf(addDays(from, n), count)),
		compare: { from: addDays(from, -7), to: addDays(from, -1) },
		previous: isMany ? before.map((count, n) => factsOf(addDays(from, n - 7), count)) : null,
		channels: channelsOf(kind),
		upcoming: range(7).map((n) => ({
			date: addDays(TODAY, n),
			people: isMany ? booked[n]! : 0,
			groups: isMany ? Math.ceil(booked[n]! / 3) : 0,
			isClosed: n === 6,
			usualPeople: isMany ? usual[n]! : null,
		})),
		dishes:
			kind === "empty"
				? null
				: range(isMany ? 5 : 1).map((n) => ({
						dishMediaId: id(n + 1),
						dishName: n === 0 ? "牡蠣と季節の根菜の土手鍋（自家製の白味噌と柚子胡椒を添えて）" : `季節の一品 ${n}`,
						mediaType: n % 2 === 0 ? "video" : "image",
						thumbnailUrl: n === 2 ? null : PICTURE,
						impressions: isMany ? 4120 - n * 700 : null,
						reservations: isMany ? 9 - n : 0,
					})),
		actions: isMany
			? [
					{ kind: "add_seats", groups: 14, dayOfWeek: 6, hour: 19, peakGroups: 6 },
					{ kind: "fill_day", date: addDays(TODAY, 2), people: 12, usualPeople: 52, hasCoupon: false },
				]
			: [{ kind: "publish_menu" }],
		generatedMs: NOW_MS,
		hidden: [],
	};
}

const COUNTS: DiscoveryCounts = {
	impressions: 48210,
	viewers: 21904,
	completes: 6120,
	saves: 1184,
	pageViews: 3310,
	mapOpens: 612,
	phoneCalls: 187,
	siteOpens: 94,
	reservations: 73,
	visits: 58,
};
function discovery(kind: string): DiscoveryReport {
	if (kind === "empty") return { state: "not_linked" };
	const span = 28;
	const from = addDays(YESTERDAY, 1 - span);
	const postOf = (index: number): PostReport => ({
		dishMediaId: id(index + 1),
		dishName:
			index === 1
				? null
				: index === 0
					? "牡蠣と季節の根菜の土手鍋（自家製の白味噌と柚子胡椒を添えて）"
					: `季節の一品 ${index}`,
		mediaType: index % 2 === 0 ? "video" : "image",
		thumbnailUrl: index === 2 ? null : PICTURE,
		postedMs: NOW_MS - index * 9 * 24 * HOUR_MS,
		counts:
			index === 3
				? null
				: {
						impressions: 12400 - index * 1800,
						viewers: 6100 - index * 900,
						completes: 1900 - index * 280,
						saves: 402 - index * 60,
						pageViews: 880 - index * 120,
						mapOpens: 140 - index * 20,
						phoneCalls: 44 - index * 6,
						siteOpens: 21 - index * 3,
					},
		reservations: Math.max(0, 19 - index * 4),
		visits: Math.max(0, 15 - index * 4),
	});
	const isMany = kind === "many";
	const posts = isMany ? range(6).map(postOf) : [postOf(1)];
	const dayOf = (date: string, n: number, scale: number): DiscoveryDay => {
		const share = ((900 + ((n * 397) % 1600)) / 48_210) * scale;
		const counts = Object.entries(
			isMany ? COUNTS : { ...COUNTS, impressions: 9, viewers: 6, reservations: 1, visits: 0 },
		);
		return {
			date,
			...(Object.fromEntries(counts.map(([key, value]) => [key, Math.round(value * share)])) as DiscoveryCounts),
		};
	};
	return {
		state: "ready",
		from,
		to: YESTERDAY,
		updatedMs: NOW_MS - 20 * 60_000,
		days: range(span).map((n) => dayOf(addDays(from, n), n, 1)),
		compare: { from: addDays(from, -span), to: addDays(from, -1) },
		previous: isMany ? range(span).map((n) => dayOf(addDays(from, n - span), n, 0.82)) : null,
		hours: range(24).map((hour) => (hour < 6 ? 120 : hour < 11 ? 640 : hour < 16 ? 2100 : hour < 22 ? 4300 : 1500)),
		posts,
		postCount: posts.length,
	};
}

function reservations(kind: string): ReservationReport {
	const span = 28;
	const from = addDays(YESTERDAY, 1 - span);
	const isMany = kind === "many";
	const seatingDays = range(span).map((n) => ({
		date: addDays(from, n),
		declined: isMany ? [1, 0, 2, 3, 1, 4, 0][n % 7]! + (n < 3 ? 1 : 0) : 0,
		moved: isMany ? [0, 1, 1, 2, 0, 1, 1][n % 7]! : 0,
	}));
	const declinedGroups = seatingDays.reduce((total, day) => total + day.declined, 0);
	const hours = [17, 18, 19, 20, 21, 25];
	const cells = (scale: number) =>
		range(7).flatMap((day) =>
			hours.map((hour) => {
				const groups = Math.round(((day >= 5 ? 9 : 4) - Math.abs(hour - 19) * 1.4) * scale);
				return { dayOfWeek: day, hour, groups: Math.max(0, groups), people: Math.max(0, groups * 3) };
			}),
		);
	const split = (values: readonly (readonly [string | number, number])[], single: string): Breakdown[] =>
		isMany
			? values.map(([key, people]) => breakdownOf(String(key), people, Math.round(people * 0.94)))
			: kind === "one"
				? [breakdownOf(single, 2, null)]
				: [];
	return {
		from,
		to: YESTERDAY,
		recordedFrom: kind === "empty" ? null : addDays(TODAY, isMany ? -400 : -1),
		currency: "JPY",
		days: daysOf(kind, from, span),
		compare: { from: addDays(from, -span), to: addDays(from, -1) },
		previous: isMany ? daysOf(kind, addDays(from, -span), span) : null,
		breakdowns: {
			source: channelsOf(kind),
			day_of_week: split(
				range(7).map((day) => [day, 180 + day * 22] as const),
				String(dayOfWeek(YESTERDAY)),
			),
			hour: split(
				hours.map((hour, n) => [hour, 420 - n * 60] as const),
				"19",
			),
			party_size: split(
				[18, 482, 288, 616, 205, 198, 63, 180].map((people, n) => [n + 1, people] as const),
				"2",
			),
			lead_time: split(
				[
					["same_day", 480],
					["one_to_three", 423],
					["four_to_seven", 294],
					["eight_to_thirty", 231],
					["over_thirty", 45],
				],
				"same_day",
			),
			guest: guestsOf(kind),
		},
		slots: isMany
			? cells(3)
			: kind === "one"
				? [{ dayOfWeek: dayOfWeek(YESTERDAY), hour: 19, groups: 1, people: 2 }]
				: [],
		openDays: range(7).map(() => (kind === "empty" ? 0 : 4)),
		openHours: range(7).map(() => (kind === "empty" ? [] : [17, 18, 19, 20, 21, 22, 23, 24, 25])),
		periods: [
			{ id: id(601), name: "ランチ", startMinute: 11 * 60, endMinute: 15 * 60 },
			{ id: id(602), name: "ディナー", startMinute: 17 * 60, endMinute: 26 * 60 },
		],
		stay: isMany ? { averageMinutes: 104, groups: 498 } : null,
		declined: isMany
			? {
					groups: declinedGroups,
					people: declinedGroups * 3 + 25,
					recovered: 12,
					reasons: [
						{ reason: "full", groups: declinedGroups - 8, previousGroups: 29 },
						{ reason: "no_table_for_party", groups: 8, previousGroups: 9 },
					],
					slots: cells(0.6),
					previousGroups: 38,
				}
			: { groups: 0, people: 0, recovered: 0, reasons: [], slots: [], previousGroups: null },
		moved: isMany
			? { groups: 24, people: 83, confirmed: 7, previousGroups: 19 }
			: { groups: 0, people: 0, confirmed: 0, previousGroups: null },
		seatingDays,
		generatedMs: NOW_MS,
		hidden: [],
	};
}

const couponOf = (n: number, extra: Partial<CouponView> = {}): CouponView => ({
	id: id(800 + n),
	title: "平日のお会計割引",
	benefitKind: "percent_off",
	benefitMinor: null,
	percentBp: 1000,
	currency: "JPY",
	minSpendMinor: 4000,
	perPartyLimit: 1,
	audience: "all",
	reuseDays: 30,
	validFrom: addDays(TODAY, -10),
	validUntil: addDays(TODAY, 50),
	state: "active",
	reservedCount: 0,
	usedCount: 0,
	isLocked: false,
	createdMs: NOW_MS - 240 * HOUR_MS,
	lockNo: 0,
	...extra,
});
const couponsOf = (kind: string): CouponList => ({
	coupons:
		kind === "empty"
			? []
			: kind === "one"
				? [couponOf(1)]
				: [
						couponOf(1, {
							title: LONG_NAME,
							benefitKind: "item",
							percentBp: null,
							benefitMinor: 800,
							reservedCount: 24,
							usedCount: 1310,
							isLocked: true,
						}),
						couponOf(2, { state: "scheduled", audience: "first_visit", validFrom: addDays(TODAY, 8) }),
						couponOf(3, {
							title: "お会計の割引",
							benefitKind: "amount_off",
							percentBp: null,
							benefitMinor: 1000,
							state: "stopped",
						}),
						couponOf(4, {
							title: "忘年会のご予約に",
							state: "ended",
							validUntil: addDays(TODAY, -2),
							usedCount: 38,
							isLocked: true,
						}),
					],
	currency: "JPY",
	today: TODAY,
	isShownToGuests: kind !== "one",
	isWebOpen: true,
});
const useOf = (n: number, extra: Partial<CouponUseView>): CouponUseView => ({
	id: id(900 + n),
	couponId: id(801),
	title: "平日のお会計割引",
	state: "used",
	reason: null,
	reservationId: id(950 + n),
	reservationCode: `K7QX2${n}`,
	reservationStatus: "left",
	guestName: "佐々木 誠",
	partySize: 4,
	startMs: NOW_MS - n * 26 * HOUR_MS,
	billMinor: 18200,
	currency: "JPY",
	minSpendMinor: 4000,
	...extra,
});
function usesOf(kind: string): CouponUses {
	// one は «クーポンが 1 件あり、利用はまだ無い» 状態。クーポンが 0 件のときは、利用状況の一覧自体を出さない
	const items =
		kind === "empty" || kind === "one"
			? []
			: [
					useOf(0, {
						state: "reserved",
						reservationStatus: "confirmed",
						billMinor: null,
						startMs: NOW_MS + 30 * HOUR_MS,
					}),
					useOf(1, {
						title: LONG_NAME,
						state: "check",
						reason: "bill_unknown",
						billMinor: null,
						guestName: "清水 由美（株式会社あかり商店 人事部 ご一行様）",
					}),
					useOf(2, {}),
					useOf(3, { state: "not_used", reason: "below_min_spend", billMinor: 3200, guestName: null }),
					useOf(4, { state: "not_used", reason: "not_visited", reservationStatus: "no_show", billMinor: null }),
				];
	return { items, nextCursor: null, checkCount: kind === "many" ? 1 : 0 };
}

function dayReport(kind: string): DayReport {
	const isMany = kind === "many";
	const people = isMany ? 1630 : kind === "one" ? 2 : 0;
	const nextHours = isMany ? [17, 18, 19, 20].map((hour, n) => ({ hour, groups: 5 + n * 2, people: 18 + n * 5 })) : [];
	return {
		date: TODAY,
		today: TODAY,
		isOver: kind === "one",
		facts: factsOf(TODAY, people),
		compareDate: addDays(TODAY, -7),
		previous: isMany ? factsOf(addDays(TODAY, -7), 1571) : null,
		currency: "JPY",
		previousOpenDate: YESTERDAY,
		nextOpenDate: null,
		hours: isMany
			? [11, 12, 13, 17, 18, 19, 20, 21, 25].map((hour, n) => breakdownOf(String(hour), 38 + n * 13, 41 + n * 11))
			: kind === "one"
				? [breakdownOf("19", 2, null)]
				: [],
		channels: channelsOf(kind),
		guests: guestsOf(kind),
		stay: isMany ? { averageMinutes: 104, groups: 498 } : null,
		courses: isMany
			? [
					{
						name: "北海道厚岸産の牡蠣と季節の根菜の土手鍋コース（全 9 品・飲み放題 120 分付き）",
						quantity: 86,
						groups: 22,
					},
					{ name: "おまかせコース", quantity: 41, groups: 14 },
				]
			: [],
		// お断りの組数は、FakeStore が持つ 1 件ずつの記録から数える（store.ts の dayReport）
		declined: { groups: 0, people: 0, recovered: 0, others: 0 },
		moved: isMany ? { groups: 4, people: 13, confirmed: 1 } : { groups: 0, people: 0, confirmed: 0 },
		// 来店の記録がない予約の案内は、営業が終わった日だけに出る（many は営業中）
		unsettled: kind === "one" ? { groups: 1, people: 2 } : { groups: 0, people: 0 },
		next: {
			date: addDays(TODAY, 1),
			groups: nextHours.reduce((sum, { groups }) => sum + groups, 0),
			people: nextHours.reduce((sum, hour) => sum + hour.people, 0),
			largeGroups: isMany ? 4 : 0,
			newGuestGroups: isMany ? 11 : 0,
			firstMinute: isMany ? 17 * 60 : null,
			hours: nextHours,
		},
		notes: isMany
			? [
					{
						id: id(700),
						body: "冷蔵庫の温度が上がりやすいため、営業後に点検してください。",
						authorName: "佐藤 健",
						createdMs: NOW_MS - HOUR_MS,
					},
				]
			: [],
		generatedMs: NOW_MS,
		hidden: [],
	};
}

const exportOf = (n: number, extra: Partial<ExportRecord> = {}): ExportRecord => ({
	id: id(720 + n),
	kind: "reservations",
	from: addDays(TODAY, -30),
	to: YESTERDAY,
	reason: "月次の集計のため",
	rowCount: 612,
	memberName: "佐藤 健",
	createdMs: NOW_MS - n * 26 * HOUR_MS,
	...extra,
});
const exportsOf = (kind: string): ExportHistory => ({
	items:
		kind === "empty"
			? []
			: kind === "one"
				? [exportOf(0)]
				: [
						exportOf(0),
						exportOf(1, {
							kind: "guests",
							from: null,
							to: null,
							rowCount: 12_480,
							reason:
								"年末のご挨拶状を送付するため。宛名の印刷を外部の印刷会社に委託し、作業の完了後にファイルを削除する。",
						}),
						exportOf(2, { kind: "menus", from: null, to: null, rowCount: 86, memberName: null }),
					],
	nextCursor: null,
});

const campaignOf = (n: number, extra: Partial<CampaignSummary> = {}): CampaignSummary => ({
	id: id(740 + n),
	title: "冬の鍋を紹介してください",
	status: "active",
	startsOn: addDays(TODAY, -8),
	endsOn: addDays(TODAY, 21),
	budgetMinor: 30_000,
	chargeMinor: 33_000,
	currency: "JPY",
	posts: 14,
	lockNo: 3,
	...extra,
});
const CAMPAIGN_RULE: CampaignDetail["rule"] = {
	version: 1,
	creatorRateBp: 7000,
	capPerCreatorBp: 5000,
	surchargeBp: 1000,
	minBudgetMinor: 1000,
	attributionDays: 30,
	kinds: ["map_open", "reservation", "visit"],
};
const campaignsOf = (kind: string): CampaignList => ({
	items:
		kind === "empty"
			? []
			: kind === "one"
				? [campaignOf(1, { status: "draft", posts: 0, startsOn: addDays(TODAY, 5), endsOn: addDays(TODAY, 34) })]
				: [
						campaignOf(1),
						campaignOf(2, {
							title: "年末年始の宴会コースと、北海道厚岸産の牡蠣の土手鍋を紹介する投稿を募集します",
							status: "awaiting_payment",
							posts: 0,
						}),
						campaignOf(3, { title: "秋の新メニュー", status: "settled", posts: 9 }),
					],
	rule: CAMPAIGN_RULE,
	money: "fake",
	isVerified: true,
	market: kind === "many" ? { medianMinor: 20_000, stores: 12 } : null,
	menuItems: range(kind === "empty" ? 0 : 9).map((n) => ({
		id: id(760 + n),
		name: n === 1 ? "牡蠣と季節の根菜の土手鍋（自家製の白味噌と柚子胡椒を添えて）" : `季節の一品 ${n + 1}`,
		sectionName: "冬の限定",
	})),
	today: TODAY,
	currency: "JPY",
});
/** empty は下書き、one は募集を始めた直後、many は成果のある募集 */
function campaignDetail(kind: string): CampaignDetail {
	const isMany = kind === "many";
	const isDraft = kind === "empty";
	return {
		...campaignOf(1, isMany ? {} : isDraft ? { status: "draft", posts: 0 } : { posts: 0 }),
		message: isDraft ? null : "店舗で食べた料理の写真か動画を投稿してください。",
		focusItems: isMany ? [{ id: id(761), name: "牡蠣と季節の根菜の土手鍋（自家製の白味噌と柚子胡椒を添えて）" }] : [],
		rule: CAMPAIGN_RULE,
		money: "fake",
		poolMinor: 21_000,
		reviewNote: null,
		demands: [],
		figures: isDraft
			? null
			: isMany
				? { posts: 14, impressions: 48_210, viewers: 21_904, saves: 1184, map_open: 612, reservation: 73, visit: 58 }
				: { posts: 0, impressions: null, viewers: null, saves: 0, map_open: 0, reservation: 0, visit: 0 },
		postList: isMany
			? range(4).map((n) => ({
					dishMediaId: id(780 + n),
					dishName: n === 0 ? "牡蠣と季節の根菜の土手鍋（自家製の白味噌と柚子胡椒を添えて）" : `季節の一品 ${n + 1}`,
					createdMs: NOW_MS - (n + 1) * 40 * HOUR_MS,
					thumbnailUrl: null,
					map_open: 220 - n * 40,
					reservation: 31 - n * 7,
					visit: 26 - n * 6,
				}))
			: [],
		settlement: null,
		settlesOn: addDays(TODAY, 52),
		today: TODAY,
	};
}

export function insightsData(kind: string, path: string): unknown {
	switch (path) {
		case "/analytics/week":
			return week(kind);
		case "/analytics/day":
			return dayReport(kind);
		case "/exports":
			return exportsOf(kind);
		case "/ads":
			return campaignsOf(kind);
		case "/analytics/discovery":
			return discovery(kind);
		case "/analytics/reservations":
			return reservations(kind);
		case "/coupons":
			return couponsOf(kind);
		case "/coupon-uses":
			return usesOf(kind);
	}
	if (/^\/ads\/[^/]+$/.test(path)) return campaignDetail(kind);
	if (/^\/reservations\/[^/]+\/coupon$/.test(path)) return { coupon: null } satisfies ReservationCoupon;
	return undefined;
}
