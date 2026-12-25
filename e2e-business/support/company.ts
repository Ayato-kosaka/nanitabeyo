import type {
	AlertList,
	AlertSettings,
	SupportOrganization,
	SupportThread,
	SupportThreadDetail,
} from "@shared/contracts/alerts";
import type {
	ClosedOrganization,
	ClosingStatus,
	DataExport,
	OrganizationProfile,
	OwnerTransfer,
	OwnershipStatus,
	SsoStatus,
	StoreCopyPreview,
} from "@shared/contracts/company";
import { ruleOf, STORE_ALERT_EVENTS, type AlertEvent } from "@shared/domain/alerts";
import { TODAY } from "./test";

/** 会社の情報・移譲・解約・通知・問い合わせの相手。org.ts の `openOrg` が重ねる */
const NOW = Date.parse(`${TODAY}T18:00:00+09:00`);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ago = (days: number, minutes = 0) => new Date(NOW - days * 86_400_000 - minutes * 60_000).toISOString();
export const THREAD_ID = id(700);
const LONG_STORE = "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店";
const LONG_NAME = "Maximiliana von Habsburg-Lothringen";

type Kind = "many" | "one" | "empty";
type Ids = { orgId: string; storeId: string };

const profileOf = (kind: Kind): OrganizationProfile => ({
	name: "灯り商店",
	kind: "corporation",
	representativeName: kind === "many" ? "宇佐美 千歳" : null,
	postalCode: kind === "many" ? "1540024" : null,
	address: kind === "many" ? "東京都世田谷区三軒茶屋 9-99-99 灯りビルディング イーストタワー 12 階" : null,
	contactEmail: kind === "many" ? "office@example.com" : null,
	contactPhone: kind === "many" ? "03-0000-0000" : null,
	invoiceRegistrationNumber: kind === "many" ? "T1234567890123" : null,
	guestRetentionMonths: kind === "many" ? 36 : null,
	revision: 3,
	agreements: [
		{
			kind: "terms",
			title: "店舗向け利用規約",
			body: Array.from({ length: 14 }, (_, index) => `第${index + 1}条　規約の本文です。`).join("\n"),
			version: "2026-12",
			agreedAt: kind === "many" ? ago(20) : null,
			signerName: kind === "many" ? "宇佐美 千歳" : null,
			isUpdated: false,
		},
		{
			kind: "privacy",
			title: "個人情報の取り扱いの委託",
			body: "委託の本文です。",
			version: "2026-12",
			agreedAt: null,
			signerName: null,
			isUpdated: kind === "many",
		},
	],
});
const transferOf = (orgId: string): OwnerTransfer => ({
	id: id(710),
	organizationId: orgId,
	organizationName: "灯り商店",
	status: "accepted",
	from: { memberId: id(101), name: "宇佐美 千歳" },
	to: { memberId: id(104), name: LONG_NAME },
	keepRole: "admin",
	requestedAt: ago(1),
	expiresAt: ago(-6),
	effectiveAt: ago(-2),
	isByOperator: false,
});
const ownershipOf = (kind: Kind, orgId: string): OwnershipStatus => ({
	owners: [{ memberId: id(101), name: "宇佐美 千歳", lastActiveAt: ago(0) }],
	transfer: kind === "many" ? transferOf(orgId) : null,
	payoutLockedUntil: kind === "one" ? ago(-5) : null,
});
const closingOf = (kind: Kind, storeId: string): ClosingStatus => ({
	stores: [
		{
			id: storeId,
			name: LONG_STORE,
			status: "active",
			upcomingCount: kind === "many" ? 128 : 0,
			lastServiceDate: kind === "many" ? "2027-02-14" : null,
		},
		...(kind === "many"
			? [{ id: id(2), name: "灯り 梅田", status: "paused", upcomingCount: 0, lastServiceDate: null }]
			: []),
	],
	hasPayoutAccount: kind === "many",
});
const closedOf = (kind: Kind): ClosedOrganization[] =>
	kind === "empty"
		? [{ id: id(30), name: "灯り商店（旧）", closedAt: ago(3), purgeAfter: ago(-27), storeCount: 2 }]
		: [];
const ssoOf = (kind: Kind): SsoStatus => ({
	connection:
		kind === "one" ? { domains: ["example.co.jp", "example.com"], status: "active", trustsIdpMfa: false } : null,
	request: kind === "many" ? { threadId: THREAD_ID, code: "S-7K2M9Q", requestedAt: ago(1) } : null,
});
const copyPreview: StoreCopyPreview = {
	revision: "r1",
	changes: [
		{ part: "reception", label: "1組の人数", kind: "replace", before: "1〜8名", after: "1〜12名" },
		{ part: "reception", label: "ネット予約の締切", kind: "same", before: null, after: null },
		{
			part: "hours",
			label: "営業時間",
			kind: "replace",
			before: "ディナー 月火水木金 17:00〜21:00",
			after: "ランチ 土日 11:30〜14:00\nディナー 月火水木金土日 17:00〜22:00",
		},
		{
			part: "courses",
			label: "土鍋ごはんと炭火焼鳥の季節のおまかせコース（全 12 品）",
			kind: "add",
			before: null,
			after: null,
		},
		{ part: "menus", label: "ドリンク", kind: "skip", before: null, after: null },
	],
};
/** 開いたままの画面より API の方が新しい場合に返る、画面に文言が無い通知の種類 */
export const NEWER_EVENT = "future.event" as AlertEvent;
const alertSettingsOf = (kind: Kind): AlertSettings => ({
	isPractice: true,
	rules: [
		...STORE_ALERT_EVENTS.map((event) => {
			const rule = ruleOf(event);
			return {
				event,
				group: rule.group,
				isFixed: rule.email === "always",
				sendsEmail: rule.email !== "off",
				isTimed: rule.isTimed === true,
				sendAtMinute: null,
			};
		}),
		{
			event: NEWER_EVENT,
			group: "operation",
			isFixed: false,
			sendsEmail: true,
			isTimed: false,
			sendAtMinute: null,
		},
	],
	recipients:
		kind === "empty"
			? []
			: [
					{
						id: id(720),
						email: "owner@example.com",
						memberName: "宇佐美 千歳",
						events: [],
						isVerified: true,
						isStopped: false,
						isCompanyWide: true,
					},
					{
						id: id(721),
						email: "maximiliana.von.habsburg-lothringen.kitchen@example.com",
						memberName: null,
						events: ["reservation.request", "reservation.new_today"],
						isVerified: true,
						isStopped: false,
						isCompanyWide: false,
					},
					{
						id: id(722),
						email: "hall@example.com",
						memberName: null,
						events: [],
						isVerified: false,
						isStopped: false,
						isCompanyWide: false,
					},
					{
						id: id(723),
						email: "old-address@example.com",
						memberName: null,
						events: ["reservation.request", NEWER_EVENT],
						isVerified: true,
						isStopped: true,
						isCompanyWide: false,
					},
				],
	defaultDailyMinute: 14 * 60,
	unreachable: kind === "empty" ? ["reservation.request", "device.offline", "payment.attention"] : [],
});
const alertsOf = (kind: Kind, { orgId, storeId }: Ids): AlertList => {
	const row = (n: number, title: string, body: string, isRead: boolean): AlertList["items"][number] => ({
		id: id(730 + n),
		event: "member.changed",
		organizationId: orgId,
		organizationName: "灯り商店",
		storeId: n === 1 ? storeId : null,
		storeName: n === 1 ? LONG_STORE : null,
		title,
		body,
		path: "/app/org/members",
		createdAt: ago(n, n * 47),
		isRead,
	});
	const items = [
		row(
			0,
			"これまでに使用したことのない端末からログインがありました",
			"iPhone の Safari。お心当たりがない場合は、すべての端末からログアウトしてください。",
			false,
		),
		row(1, "店舗の確認が完了しました", `${LONG_STORE}のネット予約の受付を開始できます。`, false),
		row(2, `${LONG_NAME}さんの役割が変更されました`, "宇佐美 千歳さんが変更しました。", true),
	];
	return kind === "empty"
		? { items: [], nextCursor: null, unreadCount: 0 }
		: { items: kind === "one" ? items.slice(0, 1) : items, nextCursor: null, unreadCount: kind === "one" ? 1 : 2 };
};
const threadOf = (orgId: string): SupportThread => ({
	id: THREAD_ID,
	code: "S-7K2M9Q",
	organizationId: orgId,
	organizationName: "灯り商店",
	storeName: LONG_STORE,
	subject: "日報の印刷で、2 枚目の右端が切れて印刷されます",
	status: "waiting",
	createdByName: "宇佐美 千歳",
	createdAt: ago(1),
	lastMessageAt: ago(0, 30),
});
const threadDetailOf = (orgId: string): SupportThreadDetail => ({
	...threadOf(orgId),
	screen: "/app/:id/insights/day",
	appVersion: "1.0.0",
	messages: [
		{
			id: id(740),
			authorKind: "member",
			authorName: "宇佐美 千歳",
			body: "日報を印刷すると、2 枚目の右端が切れます。\nA4 の横向きです。",
			createdAt: ago(1),
		},
		{
			id: id(741),
			authorKind: "operator",
			authorName: "なに食べよ サポート",
			body: "ご連絡ありがとうございます。ご利用のプリンターの機種名をお知らせください。",
			createdAt: ago(0, 30),
		},
	],
});
const supportOrganization = (orgId: string): SupportOrganization => ({
	id: orgId,
	name: "灯り商店",
	status: "active",
	members: [
		{ id: id(101), name: "宇佐美 千歳", isOwner: true, status: "active", lastActiveAt: ago(200) },
		{ id: id(104), name: LONG_NAME, isOwner: false, status: "active", lastActiveAt: ago(0) },
	],
	canRecover: true,
	recovery: null,
});
const exported: DataExport = {
	exportedAt: new Date(NOW).toISOString(),
	organizationName: "灯り商店",
	files: [
		{ name: "stores", rowCount: 2, csv: "店舗名,状態\r\n灯り 梅田,営業中\r\n" },
		{ name: "guests", rowCount: 1, csv: "お名前\r\n山田 花子\r\n" },
	],
};

export const companyAnswers = (kind: Kind, ids: Ids): Record<string, () => unknown> => {
	const org = `/v1/business/organizations/${ids.orgId}`;
	const store = `/v1/business/stores/${ids.storeId}`;
	const me = "/v1/business/me";
	return {
		[`GET ${org}/profile`]: () => profileOf(kind),
		[`GET ${org}/ownership`]: () => ownershipOf(kind, ids.orgId),
		[`GET ${org}/closing`]: () => closingOf(kind, ids.storeId),
		[`GET ${org}/sso`]: () => ssoOf(kind),
		[`POST ${org}/store-copies/preview`]: () => copyPreview,
		[`POST ${org}/exports`]: () => exported,
		[`GET ${me}/owner-transfers`]: () =>
			kind === "one" ? [{ ...transferOf(ids.orgId), status: "requested", effectiveAt: null }] : [],
		[`GET ${me}/closed-organizations`]: () => closedOf(kind),
		[`GET ${me}/alerts`]: () => alertsOf(kind, ids),
		[`GET ${me}/support-threads`]: () => (kind === "empty" ? [] : [threadOf(ids.orgId)]),
		[`GET ${me}/support-threads/${THREAD_ID}`]: () => threadDetailOf(ids.orgId),
		[`POST ${me}/support-threads`]: () => threadDetailOf(ids.orgId),
		[`GET ${store}/alert-settings`]: () => alertSettingsOf(kind),
		[`POST ${store}/alert-settings/recipients`]: () => ({
			recipient: { ...alertSettingsOf("many").recipients[2]!, email: "kitchen@example.com" },
			mockCode: "481592",
		}),
	};
};
/** `/v1/admin` の相手。運営の画面 */
export const supportAdminAnswers = (kind: Kind, orgId: string): Record<string, () => unknown> => ({
	"GET /v1/admin/support-threads": () => ({
		items: kind === "empty" ? [] : [{ ...threadOf(orgId), status: "open" }],
		nextCursor: null,
	}),
	[`GET /v1/admin/support-threads/${THREAD_ID}`]: () => threadDetailOf(orgId),
	[`GET /v1/admin/organizations/${orgId}`]: () => supportOrganization(orgId),
});
export const COMPANY_PATH =
	/\/(profile|ownership|owner-transfers|closing|close|sso|store-copies|exports|guest-retention|agreements|closed-organizations|alerts|alert-settings|support-threads)(\/|$)/;
