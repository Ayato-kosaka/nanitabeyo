/**
 * #2197 ログインの内側の画面の一覧（正本）。左の移動・画面の中のタブ・権限の判定が、すべてこの表を読む。
 *
 * 【設計】
 * - 画面を足すときは、ここに 1 行 + routes.ts に 1 行 + 画面のファイル 1 つ。
 *   権限をここに書くので、メニューの出し分けと直リンクの «使えません» がずれない。
 * - 左に出すのは 10 個まで。それ以外は、同じ section の画面の上に並ぶタブから行く。
 * - 見る権限だけを書く。画面の中の押すものは、各画面が canPress("...") で出し分ける。
 */
import type { BusinessPermission } from "@shared/domain/permissions";
import { ADS_FEATURE } from "@shared/domain/ads/feature";
import { VOICE_FEATURE } from "@shared/domain/voice/feature";
import { navMessages } from "./messages";

type NavKey = keyof (typeof navMessages)["ja"];

export type SectionKey =
	| "home"
	| "ledger"
	| "inbox"
	| "guests"
	| "shop"
	| "menus"
	| "insights"
	| "promotion"
	| "settings"
	| "org";

/** 左の移動の区分。見出しの文字は navMessages の `group_*` */
export type SectionGroup = "daily" | "shop" | "numbers" | "setup";

/** 左の移動の 1 つ。アイコンは NavIcon.tsx */
export type Section = {
	key: SectionKey;
	label: NavKey;
	/** 左の移動の区分。同じ group が続く間はひとまとまり */
	group: SectionGroup;
	/** スマホの下の移動に出す（最大 4 つ。残りは «その他»） */
	isOnPhoneBar?: boolean;
};

export type Screen = {
	/** /app/:storeId からの道。scope が org なら /app/org から */
	path: string;
	section: SectionKey;
	label: NavKey;
	scope: "store" | "org";
	/** この画面を開くのに要る権限。null なら店に入れる人は全員 */
	permission: BusinessPermission | null;
	/** 許可した利用者・店にだけ開く機能（StoreSummary.features）。無い人には、入口もページも «無い» ものとして扱う */
	feature?: string;
	/** 切断中も動く（台帳のまわりだけ）。false の画面は «オフラインでは利用できません» を出す */
	worksOffline?: boolean;
	/** 店の共用端末（番号で切り替える）でも出す。お金・会社・書き出しは出さない */
	isOnSharedDevice?: boolean;
	/** デモ（共用端末と同じ範囲の画面だけを出す）でも、URL から開ける。左の移動とタブには出さない */
	isOpenInDemo?: boolean;
	/** section の画面の上のタブに出さない（詳細・作成など、ほかの画面から開くもの） */
	isHiddenFromTabs?: boolean;
	/** 画面の外枠（section のタブ）を自分で描く */
	hasOwnFrame?: boolean;
};

export const SECTIONS: readonly Section[] = [
	{ key: "home", label: "home", group: "daily", isOnPhoneBar: true },
	{ key: "ledger", label: "ledger", group: "daily", isOnPhoneBar: true },
	{ key: "inbox", label: "inbox", group: "daily", isOnPhoneBar: true },
	{ key: "guests", label: "guests", group: "daily" },
	{ key: "shop", label: "shop", group: "shop" },
	{ key: "menus", label: "menus", group: "shop" },
	{ key: "promotion", label: "promotion", group: "shop" },
	{ key: "insights", label: "insights", group: "numbers" },
	{ key: "settings", label: "settings", group: "setup" },
	{ key: "org", label: "org", group: "setup" },
];

const daily = { scope: "store", worksOffline: true, isOnSharedDevice: true } as const;
const ledgerView = { ...daily, section: "ledger", permission: "reservation:read", hasOwnFrame: true } as const;
const store = { scope: "store" } as const;
const org = { scope: "org", section: "org" } as const;
const voice = { ...store, feature: VOICE_FEATURE } as const;

export const SCREENS: readonly Screen[] = [
	// 毎日
	{ ...daily, path: "", section: "home", label: "home", permission: "reservation:read" },
	{ ...ledgerView, path: "ledger", label: "timeline" },
	{ ...ledgerView, path: "ledger/list", label: "ledgerList" },
	{ ...ledgerView, path: "ledger/floor", label: "floor" },
	{ ...ledgerView, path: "ledger/calendar", label: "calendar" },
	{
		...daily,
		path: "reservations/new",
		section: "ledger",
		label: "newReservation",
		permission: "reservation:write",
		isHiddenFromTabs: true,
	},
	{
		...daily,
		path: "reservations/:reservationId",
		section: "ledger",
		label: "reservation",
		permission: "reservation:read",
		isHiddenFromTabs: true,
	},
	{
		...daily,
		path: "seating",
		section: "ledger",
		label: "seating",
		permission: "reservation:read",
		isHiddenFromTabs: true,
	},
	{
		...daily,
		path: "availability",
		section: "ledger",
		label: "availability",
		permission: "reservation:read",
		isHiddenFromTabs: true,
	},
	{
		...daily,
		path: "waitlist",
		section: "ledger",
		label: "waitlist",
		permission: "reservation:write",
		isHiddenFromTabs: true,
	},
	{
		...daily,
		path: "notes",
		section: "ledger",
		label: "notes",
		permission: "reservation:read",
		isHiddenFromTabs: true,
	},
	{
		...daily,
		path: "print",
		section: "ledger",
		label: "print",
		permission: "reservation:read",
		isHiddenFromTabs: true,
	},
	{ ...daily, path: "inbox", section: "inbox", label: "inbox", permission: "reservation:read" },
	{ ...voice, path: "calls", section: "inbox", label: "calls", permission: "voice:read" },
	{ ...voice, path: "calls/try", section: "inbox", label: "tryCall", permission: "voice:read", isHiddenFromTabs: true },
	{
		...voice,
		path: "calls/:callId",
		section: "inbox",
		label: "call",
		permission: "voice:read",
		isHiddenFromTabs: true,
	},
	{ ...store, path: "guests", section: "guests", label: "guests", permission: "guest:read", isOnSharedDevice: true },
	{
		...store,
		path: "guests/:guestId",
		section: "guests",
		label: "guest",
		permission: "guest:read",
		isOnSharedDevice: true,
		isHiddenFromTabs: true,
	},

	// お店づくり
	{ ...store, path: "page", section: "shop", label: "page", permission: "store_profile:write" },
	{ ...store, path: "page/basic", section: "shop", label: "pageBasic", permission: "store_profile:write" },
	{ ...store, path: "page/hours", section: "shop", label: "hours", permission: "store_profile:write" },
	{ ...store, path: "page/calendar", section: "shop", label: "holidays", permission: "store_profile:write" },
	{ ...store, path: "photos", section: "shop", label: "photos", permission: "store_profile:write" },
	{ ...store, path: "videos", section: "shop", label: "videos", permission: "menu:write" },
	{ ...store, path: "news", section: "shop", label: "news", permission: "store_profile:write" },
	{ ...store, path: "voices", section: "shop", label: "voices", permission: "store_profile:write" },
	{ ...store, path: "links", section: "shop", label: "links", permission: "booking_settings:write" },
	{ ...store, path: "verify", section: "shop", label: "verify", permission: "store:verify", isHiddenFromTabs: true },
	// 売り切れの切り替えは、ホールと厨房の共用端末でも行う。編集は本人のログインに限る（features/menus/api.ts）
	{
		...store,
		path: "menus",
		section: "menus",
		label: "dishes",
		permission: "menu:sold_out",
		isOnSharedDevice: true,
	},
	{ ...store, path: "courses", section: "menus", label: "courses", permission: "menu:write" },
	{
		...store,
		path: "menus/import",
		section: "menus",
		label: "dishImport",
		permission: "menu:write",
		isHiddenFromTabs: true,
	},
	{ ...store, path: "menus/new", section: "menus", label: "newDish", permission: "menu:write", isHiddenFromTabs: true },
	{
		...store,
		path: "menus/:itemId",
		section: "menus",
		label: "dish",
		permission: "menu:write",
		isHiddenFromTabs: true,
	},

	// 数字
	{ ...store, path: "analytics", section: "insights", label: "analytics", permission: "analytics:read" },
	{
		...store,
		path: "analytics/reservations",
		section: "insights",
		label: "reservationStats",
		permission: "analytics:read",
	},
	{ ...store, path: "analytics/discovery", section: "insights", label: "discovery", permission: "analytics:read" },
	{ ...store, path: "reports/day", section: "insights", label: "dayReport", permission: "analytics:read" },
	// 予約の分析・掲載実績の «ダウンロードする» から開く
	{
		...store,
		path: "exports",
		section: "insights",
		label: "exports",
		permission: "analytics:read",
		isHiddenFromTabs: true,
	},
	{ ...store, path: "ads", section: "promotion", label: "ads", permission: "ads:write", feature: ADS_FEATURE },
	{ ...store, path: "coupons", section: "promotion", label: "coupons", permission: "coupon:write" },
	{
		...store,
		path: "ads/new",
		section: "promotion",
		label: "newAd",
		permission: "ads:write",
		isHiddenFromTabs: true,
		feature: ADS_FEATURE,
	},
	{
		...store,
		path: "ads/:adId",
		section: "promotion",
		label: "ad",
		permission: "ads:write",
		isHiddenFromTabs: true,
		feature: ADS_FEATURE,
	},

	// 店の設定
	{ ...store, path: "settings", section: "settings", label: "settingsTop", permission: null },
	{
		...store,
		path: "settings/reception",
		section: "settings",
		label: "reception",
		permission: "booking_settings:write",
	},
	{ ...store, path: "settings/floor", section: "settings", label: "floorEdit", permission: "floor:write" },
	{
		...store,
		path: "settings/messages",
		section: "settings",
		label: "messages",
		permission: "message_template:write",
		isOpenInDemo: true,
	},
	{
		...store,
		path: "settings/notifications",
		section: "settings",
		label: "notifications",
		permission: "booking_settings:write",
	},
	{ ...store, path: "settings/staff", section: "settings", label: "staff", permission: "staff:write" },
	{
		...store,
		path: "settings/payments",
		section: "settings",
		label: "paymentPolicy",
		permission: "payment_policy:write",
	},
	{
		...store,
		path: "settings/integrations",
		section: "settings",
		label: "integrations",
		// 予約の不一致を確かめて修正するのは店長。連携の開始・停止・対応表は、画面の中で integration:write を見る
		permission: "booking_settings:write",
	},
	{ ...store, path: "settings/pos", section: "settings", label: "pos", permission: "integration:write" },
	// 接続の追加には ai_connection:create が必要。役割が下がった後も、自分の接続を確認して解除できるようにする
	{ ...store, path: "settings/ai", section: "settings", label: "aiAccess", permission: "reservation:read" },
	{ ...voice, path: "settings/voice", section: "settings", label: "voiceSettings", permission: "voice:settings" },
	{ ...store, path: "settings/import", section: "settings", label: "dataImport", permission: "data:import" },

	// 会社
	{ ...org, path: "", label: "stores", permission: "store:create" },
	{ ...org, path: "members", label: "members", permission: "member:read" },
	{ ...org, path: "roles", label: "roles", permission: "member:write" },
	{ ...org, path: "groups", label: "groups", permission: "store:create" },
	{ ...org, path: "billing", label: "billing", permission: "billing:read" },
	{ ...org, path: "payouts", label: "payouts", permission: "payout:read" },
	{ ...org, path: "profile", label: "orgProfile", permission: "billing:read" },
	{ ...org, path: "security", label: "security", permission: "member:write" },
	{ ...org, path: "audit", label: "audit", permission: "audit:read" },
	{ ...org, path: "leave", label: "leave", permission: "store:close", isHiddenFromTabs: true },
];

const toPattern = (path: string) => new RegExp(`^${path.replace(/:[^/]+/g, "[^/]+")}$`);
const PATTERNS = SCREENS.map((screen) => ({
	screen,
	pattern: toPattern(screen.path),
	isDynamic: screen.path.includes(":"),
}));

/** `/app/<店>/guests/123` や `/app/org/members` から画面を引く。決まった道を、ID の入る道より先に当てる */
/** 店舗にも会社にも属さない画面（個人設定・通知・ヘルプ・利用開始）。店舗の id と取り違えない */
const PERSONAL = new Set(["me", "help", "notifications", "start"]);

export function findScreen(pathname: string): Screen | null {
	const [, app, head, ...rest] = pathname.replace(/\/+$/, "").split("/");
	if (app !== "app" || !head || PERSONAL.has(head)) return null;
	const scope = head === "org" ? "org" : "store";
	const path = rest.join("/");
	const matches = PATTERNS.filter(({ screen, pattern }) => screen.scope === scope && pattern.test(path));
	return (matches.find((match) => !match.isDynamic) ?? matches[0])?.screen ?? null;
}

export const screenPath = (screen: Screen, storeId: string) =>
	`/app/${screen.scope === "org" ? "org" : storeId}${screen.path ? `/${screen.path}` : ""}`;

export type Access = {
	can: (permission: BusinessPermission) => boolean;
	isSharedDevice: boolean;
	/** お試し。会社の画面は出さない（中身が架空の 1 店しかない） */
	isDemo: boolean;
	/** この人・この店に開いている機能 */
	features?: readonly string[];
};

/** 許可していない機能の画面か。直リンクで開いても «ページが見つかりません» にする */
export const isClosedFeature = (screen: Screen, { features }: Pick<Access, "features">) =>
	screen.feature !== undefined && !features?.includes(screen.feature);

/** この端末では開けない画面か。直リンクで開いたときの判定に使う */
export const isClosedOnDevice = (screen: Screen, { isSharedDevice, isDemo }: Access) =>
	isSharedDevice && !screen.isOnSharedDevice && !(isDemo && screen.isOpenInDemo);

export function isVisible(screen: Screen, access: Access): boolean {
	if (access.isSharedDevice && !screen.isOnSharedDevice) return false;
	if (access.isDemo && screen.scope === "org") return false;
	if (isClosedFeature(screen, access)) return false;
	return screen.permission === null || access.can(screen.permission);
}

/** 画面の上に並べるタブ */
export const tabsOf = (section: SectionKey, access: Access) =>
	SCREENS.filter((screen) => screen.section === section && !screen.isHiddenFromTabs && isVisible(screen, access));

/** 左の移動。中に開ける画面が 1 つも無い項目は出さない。押すと、開ける最初の画面へ行く */
export function visibleSections(access: Access): { section: Section; screen: Screen }[] {
	return SECTIONS.flatMap((section) => {
		const [screen] = tabsOf(section.key, access);
		return screen ? [{ section, screen }] : [];
	});
}
