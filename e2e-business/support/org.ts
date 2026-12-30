import type { Page } from "@playwright/test";
import type { AuditLogEntry } from "@shared/contracts/audit";
import type {
	CreateInvitationInput,
	DeviceSummary,
	InvitationPreview,
	InvitationSent,
	InvitationSummary,
	LoginSession,
	Me,
	MemberSummary,
	OrganizationSecurity,
	RoleAssignment,
	RoleSummary,
	SecondFactorStatus,
	StaffSummary,
	StoreGroupSummary,
	StoreSummary,
	StoreToday,
} from "@shared/contracts/identity";
import { BUSINESS_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS, type BusinessPermission } from "@shared/domain/permissions";
import { COMPANY_PATH, companyAnswers, supportAdminAnswers } from "./company";
import { openStore, STORE_ID } from "./store";
import { TODAY } from "./test";

/**
 * 人と会社の画面の相手。`openStore` のあとに重ねて、会社・店が 3 つ・人・端末・履歴のある会社にする。
 * 答えは shared/contracts の型で書くので、API の形が変わればここが型で落ちる。
 */
export const ORG_ID = "9d3c1c1e-51a4-4f56-a1c1-6f1a0c6a3b77";
export const INVITE_TOKEN = "practice-invitation-token";
const NOW = Date.parse(`${TODAY}T18:00:00+09:00`);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ago = (days: number, minutes = 0) => new Date(NOW - days * 86_400_000 - minutes * 60_000).toISOString();
const SECOND = id(2);
const THIRD = id(3);
const GROUP = id(20);

export type OrgKind = "many" | "one" | "empty";
type Options = {
	/** 招待メールの送信の結果 */
	delivery?: InvitationSent["delivery"];
	kind?: OrgKind;
	permissions?: readonly BusinessPermission[];
	/** 人と会社の口がずっと 500 を返す（自分のことは読める） */
	isBroken?: boolean;
	theme?: "light" | "dark";
	/** 店の画面を開くとき。kind が empty でも、店そのものは 1 つある */
	hasStore?: boolean;
	/** 運営の画面を開く */
	isOperator?: boolean;
};
/** 画面が送ってきた書き込み */
export type Sent = { method: string; path: string; body: unknown };

const storesOf = (kind: OrgKind, permissions: readonly BusinessPermission[]): StoreSummary[] => {
	const base = {
		organizationId: ORG_ID,
		organizationName: "灯り商店",
		role: "owner",
		permissions,
		features: [],
		timeZone: "Asia/Tokyo",
		dayEndHour: 29,
		openInboxCount: 0,
	} as const;
	const all: StoreSummary[] = [
		{ ...base, id: STORE_ID, name: "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店", status: "active" },
		{ ...base, id: SECOND, name: "灯り 梅田", status: "active" },
		{ ...base, id: THIRD, name: "Akari Omotesando International Wine & Charcoal Grill", status: "unverified" },
	];
	return kind === "many" ? all : kind === "one" ? all.slice(0, 1) : [];
};
const today = (kind: OrgKind): StoreToday[] =>
	storesOf(kind, []).map((store, index) => ({
		storeId: store.id,
		serviceDate: TODAY,
		groupCount: [28, 0, 312][index]!,
		coverCount: [84, 0, 1048][index]!,
		upcomingCount: [12, 0, 140][index]!,
		openInboxCount: [3, 0, 14][index]!,
		webReception: (["on", "off", "paused"] as const)[index]!,
		webPausedUntil: index === 2 ? new Date(NOW + 90 * 60_000).toISOString() : null,
		unsentDeviceCount: index === 2 ? 1 : 0,
	}));

const member = (n: number, input: Partial<MemberSummary> & Pick<MemberSummary, "name" | "roles">): MemberSummary => ({
	id: id(100 + n),
	email: `member-${n}@example.com`,
	status: "active",
	lastActiveAt: ago(n % 6, n * 7),
	isMe: false,
	hasSecondFactor: n % 3 !== 0,
	connectionKeyCount: n === 5 ? 2 : 0,
	canEdit: true,
	...input,
});
const everywhere = { storeId: null, groupId: null };
const membersOf = (kind: OrgKind): MemberSummary[] => {
	const me = member(1, {
		name: "宇佐美 千歳",
		email: "owner@example.com",
		roles: [{ role: "owner", ...everywhere }],
		isMe: true,
		canEdit: false,
	});
	if (kind !== "many") return [me];
	return [
		me,
		member(2, { name: "神代 蒼介", roles: [{ role: "admin", ...everywhere }] }),
		member(3, { name: "早乙女 京香", roles: [{ role: "manager", storeId: null, groupId: GROUP }] }),
		member(4, {
			name: "Maximiliana von Habsburg-Lothringen",
			email: "maximiliana.von.habsburg-lothringen.kitchen@example.com",
			roles: [
				{ role: "manager", storeId: STORE_ID, groupId: null },
				{ role: "staff", storeId: SECOND, groupId: null },
			],
		}),
		member(5, {
			name: "鳴海 遥斗",
			roles: [{ role: "staff", storeId: STORE_ID, groupId: null }],
			lastActiveAt: ago(131),
		}),
		member(6, {
			name: "橘 莉子",
			roles: [{ role: "staff", storeId: SECOND, groupId: null }],
			status: "suspended",
		}),
		...Array.from({ length: 34 }, (_, index) =>
			member(10 + index, {
				name: `${["藤堂", "朝比奈", "水瀬", "桐生"][index % 4]} ${["結", "湊", "澪", "樹", "栞"][index % 5]}`,
				roles: [
					{ role: index % 5 === 0 ? "viewer" : "staff", storeId: [STORE_ID, SECOND, THIRD][index % 3]!, groupId: null },
				],
				lastActiveAt: index === 0 ? null : ago(index % 30, index),
			}),
		),
	];
};
const invitationsOf = (kind: OrgKind): InvitationSummary[] =>
	kind !== "many"
		? []
		: [
				{
					id: id(300),
					name: "朝倉 すみれ",
					email: "sumire@example.com",
					roles: [{ role: "staff", storeId: SECOND, groupId: null }],
					status: "pending",
					expiresAt: ago(-5),
					sentCount: 1,
					lastSentAt: ago(2),
					invitedByName: "宇佐美 千歳",
					canEdit: true,
				},
				{
					id: id(301),
					name: "Bartholomew Featherstonehaugh",
					email: "bartholomew.featherstonehaugh.part-time@example.com",
					roles: [{ role: "manager", storeId: null, groupId: GROUP }],
					status: "expired",
					expiresAt: ago(1),
					sentCount: 3,
					lastSentAt: ago(8),
					invitedByName: null,
					canEdit: true,
				},
			];
const groupsOf = (kind: OrgKind): StoreGroupSummary[] =>
	kind === "many"
		? [
				{ id: GROUP, name: "関西", sharesAvailability: true, storeIds: [SECOND], memberCount: 1 },
				{
					id: id(21),
					name: "焼鳥と土鍋の店",
					sharesAvailability: false,
					storeIds: [STORE_ID, SECOND, THIRD],
					memberCount: 0,
				},
			]
		: [];
const rolesOf = (kind: OrgKind): RoleSummary[] =>
	(["owner", "admin", "manager", "staff", "viewer"] as const).map((role, index) => ({
		role,
		permissions: DEFAULT_ROLE_PERMISSIONS[role],
		overrides: [],
		isCustomizable: index > 1,
		memberCount: kind === "many" ? [1, 1, 2, 28, 7][index]! : index === 0 ? 1 : 0,
		staffCount: kind === "many" ? [0, 0, 3, 24, 1][index]! : 0,
	}));
const securityOf = (kind: OrgKind): OrganizationSecurity => ({
	requireSecondFactor: false,
	membersWithoutSecondFactor: membersOf(kind)
		.filter((row) => !row.hasSecondFactor)
		.slice(0, 8)
		.map(({ id: memberId, name }) => ({ id: memberId, name })),
	stores: storesOf(kind, []).map((store, index) => ({
		storeId: store.id,
		name: store.name,
		pinIdleMinutes: index === 1 ? 15 : 5,
		pinScope: index === 1 ? "manager_only" : "every_write",
	})),
});
const staffOf = (kind: OrgKind): StaffSummary[] => {
	const row = (n: number, input: Partial<StaffSummary> & { name: string }): StaffSummary => ({
		id: id(400 + n),
		role: "staff",
		isActive: true,
		hasPin: true,
		isPinBlocked: false,
		sortOrder: n,
		memberId: null,
		leftOn: null,
		...input,
	});
	if (kind === "empty") return [];
	const first = row(1, { name: "早乙女", role: "manager", memberId: id(103) });
	if (kind === "one") return [first];
	return [
		first,
		row(2, { name: "鳴海" }),
		row(3, { name: "Maximiliana Habsburg-Lothringen（ホール・週末だけ）", isPinBlocked: true }),
		row(4, { name: "橘", hasPin: false }),
		row(5, { name: "厨房の表示", role: "viewer" }),
		...Array.from({ length: 12 }, (_, index) => row(6 + index, { name: `アルバイト ${index + 1}` })),
		row(30, { name: "水瀬", isActive: false, hasPin: false, leftOn: "2026-10-31" }),
	];
};
const devicesOf = (kind: OrgKind): DeviceSummary[] => {
	const row = (n: number, input: Partial<DeviceSummary> & { name: string }): DeviceSummary => ({
		id: id(500 + n),
		status: "active",
		maxRole: "manager",
		lastSeenAt: ago(0, 1),
		appVersion: null,
		pendingCount: 0,
		createdAt: ago(40),
		...input,
	});
	if (kind === "empty") return [];
	const first = row(1, { name: "レジ横の iPad" });
	if (kind === "one") return [first];
	return [
		first,
		row(2, {
			name: "2 階のいちばん奥の個室の前に置いてある、お花見の席の案内用の端末",
			maxRole: "staff",
			lastSeenAt: ago(0, 260),
			pendingCount: 4,
		}),
		row(3, { name: "厨房", maxRole: "viewer", lastSeenAt: null }),
	];
};
const auditOf = (kind: OrgKind): AuditLogEntry[] => {
	const row = (n: number, input: Partial<AuditLogEntry> & { action: string }): AuditLogEntry => ({
		id: String(1000 - n),
		at: ago(Math.floor(n / 7), n * 13),
		actorKind: "member",
		actorName: "宇佐美 千歳",
		deviceName: null,
		approvedBy: null,
		result: "ok",
		targetName: null,
		storeId: null,
		storeName: null,
		detail: {},
		...input,
	});
	if (kind === "empty") return [];
	const at = { storeId: STORE_ID, storeName: "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店" };
	const rows = [
		row(0, {
			action: "member.role_changed",
			targetName: "神代 蒼介",
			detail: { rolesBefore: ["manager"], rolesAfter: ["admin"] },
		}),
		row(1, { action: "permission.denied", result: "denied", actorName: "鳴海 遥斗", targetName: "menu:write", ...at }),
		row(2, { action: "device.revoked", targetName: "ホールの iPad", detail: { reason: "lost" }, ...at }),
		row(3, {
			action: "step_up.approved",
			actorKind: "staff",
			actorName: "鳴海",
			deviceName: "レジ横の iPad",
			approvedBy: "早乙女",
			...at,
		}),
		row(4, { action: "settings.updated", actorKind: "system", actorName: null, ...at }),
		row(5, { action: "invitation.created", targetName: "Bartholomew Featherstonehaugh" }),
		row(8, { action: "store.created", targetName: "Akari Omotesando International Wine & Charcoal Grill" }),
	];
	return kind === "one" ? rows.slice(0, 1) : rows;
};
const sessions: LoginSession[] = [
	{
		id: id(600),
		startedAt: ago(12),
		lastSeenAt: ago(0),
		userAgent: "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15",
		isCurrent: true,
	},
	{
		id: id(601),
		startedAt: ago(20),
		lastSeenAt: ago(3, 200),
		userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36",
		isCurrent: false,
	},
	{ id: id(602), startedAt: ago(9), lastSeenAt: ago(9), userAgent: null, isCurrent: false },
];
const preview: InvitationPreview = {
	organizationName: "灯り商店",
	inviterName: "宇佐美 千歳",
	emailHint: "o•••@example.com",
	roles: [
		{ role: "manager", scopeName: "関西" },
		{ role: "staff", scopeName: "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店" },
	],
	expiresAt: ago(-6),
};

/** 会社の画面を開く用意をして、送られてきた書き込みの控えを返す */
export async function openOrg(
	page: Page,
	options: Options = {},
): Promise<{ sent: Sent[]; root: string; claimDevice: () => void }> {
	const { kind = "many", permissions = BUSINESS_PERMISSIONS, isBroken, theme, hasStore, isOperator } = options;
	const store = await openStore(page, { ledger: "empty", permissions, theme });
	const sent: Sent[] = [];
	const stores = storesOf(hasStore && kind === "empty" ? "one" : kind, permissions);
	const me: Me = {
		user: { id: id(1), email: "owner@example.com", name: "宇佐美 千歳" },
		secondFactor: { isEnrolled: true, isRequired: false, verifiedAt: null },
		organizations: [{ id: ORG_ID, name: "灯り商店", permissions }],
		stores,
		isOperator: isOperator ?? false,
	};
	const org = `/v1/business/organizations/${ORG_ID}`;
	const base = `/v1/business/stores/${STORE_ID}`;
	const factor: SecondFactorStatus = { isEnrolled: true, enrolledAt: ago(60), recoveryCodesLeft: 2 };
	const invited: InvitationSent = {
		id: id(310),
		token: INVITE_TOKEN,
		expiresAt: ago(-7),
		delivery: options.delivery ?? "practice",
	};
	/** この画面から招待した人。次の読み直しで一覧に増える */
	const invitations: InvitationSummary[] = [];
	const invite = () => {
		const { name, email, roles } = sent.at(-1)!.body as CreateInvitationInput;
		const times = { expiresAt: invited.expiresAt, lastSentAt: ago(0) };
		const state = { status: "pending", sentCount: 1, invitedByName: "宇佐美 千歳", canEdit: true } as const;
		invitations.unshift({ id: invited.id, name, email, roles: roles as RoleAssignment[], ...times, ...state });
		return invited;
	};
	let devices = devicesOf(kind);
	let issuedName = "";
	const answers: Record<string, () => unknown> = {
		"GET /v1/business/me/stores-today": () => today(kind),
		"GET /v1/business/me/sessions": () => sessions,
		"GET /v1/business/me/second-factor": () => factor,
		"POST /v1/business/me/second-factor/recovery-codes": () => ({
			recoveryCodes: Array.from({ length: 10 }, (_, index) => `ABCD-${1000 + index}`),
		}),
		[`GET ${org}/members`]: () => membersOf(kind),
		[`GET ${org}/invitations`]: () => [...invitations, ...invitationsOf(kind)],
		[`POST ${org}/invitations`]: invite,
		[`GET ${org}/store-groups`]: () => groupsOf(kind),
		[`GET ${org}/roles`]: () => rolesOf(kind),
		[`GET ${org}/security`]: () => securityOf(kind),
		[`GET ${org}/audit-logs`]: () => ({ items: auditOf(kind), nextCursor: null }),
		[`POST ${org}/audit-logs/export`]: () => ({ fileName: "audit_20261224.csv", csv: "日時,操作\r\n", rowCount: 1 }),
		[`GET ${base}/staff`]: () => staffOf(kind),
		[`GET ${base}/devices`]: () => devices,
		[`POST ${base}/device-codes`]: () => {
			issuedName = (sent.at(-1)!.body as { name: string }).name;
			return { code: "K7QM-4XPT", expiresAt: new Date(NOW + 15 * 60_000).toISOString() };
		},
		[`GET ${base}/members`]: () => membersOf(kind).slice(0, 5),
		[`GET ${base}/invitations`]: () => invitationsOf(kind).slice(0, 1),
		[`POST ${base}/invitations`]: () => invited,
		[`GET ${base}/audit-logs`]: () => ({ items: auditOf(kind), nextCursor: null }),
		...companyAnswers(kind, { orgId: ORG_ID, storeId: STORE_ID }),
		...supportAdminAnswers(kind, ORG_ID),
	};
	await page.route(/\/v1\/(business|admin)\//, async (route) => {
		const request = route.request();
		const { pathname, search } = new URL(request.url());
		const path = decodeURIComponent(pathname);
		const method = request.method();
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		if (path === "/v1/business/me") return ok(me);
		if (path === `/v1/business/invitations/${INVITE_TOKEN}`) return ok(preview);
		const isPeople =
			/\/(members|invitations|store-groups|roles|security|audit-logs|staff|devices|device-codes|staff-order|pin-policy|stores-today|sessions|second-factor)(\/|$)/.test(
				path,
			);
		const isMine = isPeople || COMPANY_PATH.test(path) || path.startsWith("/v1/admin/organizations/");
		if (!isMine || path.endsWith("/second-factor/verify")) return route.fallback();
		if (isBroken) {
			return route.fulfill({
				status: 500,
				json: { success: false, data: null, code: "INTERNAL", errorCode: "INTERNAL" },
			});
		}
		if (method !== "GET") sent.push({ method, path: path + search, body: request.postDataJSON() });
		const answer = answers[`${method} ${path}`];
		return method === "GET" && !answer ? route.fallback() : ok(answer?.() ?? null);
	});
	/** 端末の側で登録コードを入れた。次の読み直しで一覧に増える */
	const claimDevice = () => {
		devices = [...devices, { ...devicesOf("one")[0]!, id: id(590), name: issuedName }];
	};
	return { sent, root: store.root, claimDevice };
}
