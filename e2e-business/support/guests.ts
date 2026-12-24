import type { Page } from "@playwright/test";
import type { ChannelEvents, ChannelOverview, PracticeSite } from "@shared/contracts/channels";
import type { GuestCard, GuestDetail, GuestList, GuestVisit, GuestVisits } from "@shared/contracts/guests";
import type { InboxEntry, InboxList, InboxReservation } from "@shared/contracts/inbox";
import type { MessageList, MessageRecord, MessageSettings } from "@shared/contracts/messaging";
import type { InboxKind, LedgerState, Reservation } from "@shared/domain/ledger/types";
import { maskRecipient, messageVars, renderMessage, type MessageKind } from "@shared/domain/messaging";
import type { BusinessPermission } from "@shared/domain/permissions";
import { ledgerOf, openStore, STORE_ID, type FakeStore, type LedgerKind } from "./store";
import { TODAY } from "./test";

/** 顧客・受付箱・文面・連携の画面の相手。`openStore` に口を重ねる。名前と文は、わざと長いものを混ぜておく */
export type GuestKind = Extract<LedgerKind, "empty" | "one" | "many">;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** 試験の時計（18:00）の «いま» */
const NOW = Date.parse(`${TODAY}T18:00:00+09:00`);
const DAY = 86_400_000;
export const GUEST_ID = id(1);
export const LONG_NAME = "Maximiliana von Habsburg-Lothringen";

const card = (n: number, input: Partial<GuestCard> & Pick<GuestCard, "name">): GuestCard => ({
	id: id(n),
	nameKana: null,
	company: null,
	phoneLast4: String(4000 + n),
	visitCount: 0,
	noShowCount: 0,
	lastVisitMs: null,
	allergies: [],
	tags: [],
	autoTags: [],
	isVip: false,
	isBlocked: false,
	...input,
});
const REGULAR = card(1, {
	name: "清水 由美",
	nameKana: "シミズ ユミ",
	visitCount: 12,
	lastVisitMs: NOW - 9 * DAY,
	allergies: ["えび", "かに"],
	tags: ["記念日", "窓側"],
	autoTags: ["regular", "birthday"],
	isVip: true,
});
const CARDS: readonly GuestCard[] = [
	REGULAR,
	card(2, {
		name: LONG_NAME,
		company: "Lothringen International Hospitality Holdings GmbH, Tokyo Branch",
		visitCount: 1,
		lastVisitMs: NOW - 40 * DAY,
		allergies: ["そば"],
	}),
	card(3, {
		name: "佐藤 健一",
		visitCount: 3,
		noShowCount: 2,
		lastVisitMs: NOW - 70 * DAY,
		autoTags: ["no_show"],
		isBlocked: true,
	}),
	card(4, { name: "鈴木 花", phoneLast4: null, autoTags: ["first"] }),
	...Array.from({ length: 24 }, (_, index) =>
		card(10 + index, { name: `見本 ${index + 1}`, visitCount: index % 5, lastVisitMs: NOW - (index + 3) * DAY }),
	),
];
const detailOf = (kind: GuestKind): GuestDetail => ({
	...(kind === "many" ? REGULAR : card(1, { name: "鈴木 花", autoTags: ["first"] })),
	lockNo: 1,
	contact: { phoneLast4: "4001", emailMasked: kind === "many" ? "y***@example.com" : null, isTextable: true },
	birthday: kind === "many" ? "1984-01-08" : null,
	preferences: kind === "many" ? "窓側の席。日本酒は辛口。最初のお茶は冷たいもの" : null,
	note: kind === "many" ? "お会計は席で。領収書はいつも必要。\nお子さま用の椅子を 1 つ用意する" : null,
	blockedReason: null,
	marketingOptIn: false,
	cancelCount: kind === "many" ? 1 : 0,
	firstVisitMs: kind === "many" ? NOW - 700 * DAY : null,
	importedVisitCount: kind === "many" ? 4 : 0,
	spend: kind === "many" ? { amount: 98_400, currency: "JPY", visits: 8 } : null,
	usual:
		kind === "many"
			? { tables: ["A1", "個室"], partySize: 2, courses: ["季節のおまかせコース"] }
			: { tables: [], partySize: null, courses: [] },
	merged:
		kind === "many"
			? [{ id: id(90), name: "清水 ゆみ", phoneLast4: "8812", note: "甘いものが苦手", preferences: null }]
			: [],
	duplicates: kind === "many" ? [{ ...card(91, { name: "シミズ ユミ", visitCount: 2 }), reason: "phone" }] : [],
	isAnonymized: false,
	createdMs: NOW - 700 * DAY,
	hidden: [],
});
const visitOf = (n: number, input: Partial<GuestVisit> = {}): GuestVisit => ({
	reservationId: id(200 + n),
	code: `VST${n}`,
	storeName: null,
	serviceDate: new Date(NOW - n * 23 * DAY).toISOString().slice(0, 10),
	startMs: NOW - n * 23 * DAY,
	partySize: 2,
	status: "left",
	source: "store_page",
	tables: ["A1"],
	courses: [],
	occasion: null,
	allergies: [],
	guestRequest: null,
	staffNote: null,
	bill: { amount: 12_300, currency: "JPY" },
	cancelledBy: null,
	...input,
});
const VISITS: readonly GuestVisit[] = [
	visitOf(0, {
		status: "confirmed",
		courses: ["季節のおまかせコース"],
		allergies: ["えび", "かに"],
		occasion: "誕生日",
		guestRequest: "窓側の席を希望します。デザートのプレートにお祝いのメッセージを入れてください",
		bill: null,
	}),
	visitOf(1),
	visitOf(2, { storeName: "灯り 中目黒店", tables: [], bill: null }),
	visitOf(3, { status: "no_show", bill: null }),
	visitOf(4, { status: "cancelled", bill: null }),
	visitOf(5),
];

const rows = Object.values(ledgerOf("many").reservations).filter((row) => row.startMs > NOW && row.guestName);
const toInbox = (row: Reservation): InboxReservation => ({
	...row,
	tables: ["A1"],
	courses: ["季節のおまかせコース"],
});
const entry = (
	n: number,
	kind: InboxKind,
	row: Reservation | null,
	payload: Record<string, unknown> = {},
): InboxEntry => ({
	id: id(500 + n),
	kind,
	status: "open",
	reservationId: row?.id ?? null,
	payload: payload as InboxEntry["payload"],
	createdMs: NOW - n * 7 * 60_000,
	handledBy: null,
	handledName: null,
	handledMs: null,
	assignee: null,
	reservation: row && toInbox(row),
	others: [],
	waiting: [],
});
const NEXT = rows[0]!;
const LONG = { ...rows[1]!, guestName: LONG_NAME };
const ENTRIES: readonly InboxEntry[] = [
	{
		...entry(1, "request", NEXT, { code: "needs_reply" }),
		reservationId: id(499),
		// 明日の予約。端末の台帳には無いので、受付箱の答えだけで出る
		reservation: {
			...toInbox(NEXT),
			id: id(499),
			status: "requested",
			serviceDate: "2026-12-25",
			startMs: NEXT.startMs + DAY,
			requestExpiresMs: NOW + 25 * 60_000,
		},
	},
	entry(2, "delivery_failed", LONG, { code: "call_guest", messageKind: "changed", reason: "address_unknown" }),
	{ ...entry(3, "duplicate", NEXT, { code: "same_phone", reservationIds: [LONG.id] }), others: [toInbox(LONG)] },
	entry(4, "payment", LONG, { code: "fee_decision" }),
	entry(5, "correction", null, { code: "channel_rejected", media: "お試しサイト A", reason: "past_start" }),
	...rows.slice(2, 8).map((row, index) => entry(10 + index, "new", row, { code: "booked" })),
	entry(20, "changed", LONG, { code: "changed", fields: ["startMs", "partySize"] }),
	{
		...entry(21, "cancelled", rows[3]!, { code: "cancelled", by: "guest" }),
		reservationId: id(498),
		// 明日の予約。端末は、明日の台帳をまだ読んでいない
		reservation: { ...toInbox(rows[3]!), id: id(498), serviceDate: "2026-12-25", startMs: rows[3]!.startMs + DAY },
	},
];
const entriesOf = (kind: GuestKind) =>
	kind === "empty" ? [] : kind === "one" ? [entry(10, "new", NEXT, { code: "booked" })] : ENTRIES;
/** 受付箱の操作は端末の台帳で判定してから送る。同じものを台帳にも置く */
const ledgerWithInbox = (kind: GuestKind): LedgerState => ({
	...ledgerOf(kind),
	inbox: Object.fromEntries(entriesOf(kind).map((item) => [item.id, item])),
});
const inboxOf = (kind: GuestKind, params: URLSearchParams): InboxList => {
	const all = entriesOf(kind);
	const kinds = params.get("kind")?.split(",");
	const items = all.filter(
		(item) => item.status === (params.get("status") ?? "open") && (!kinds || kinds.includes(item.kind)),
	);
	const openCounts: Partial<Record<InboxKind, number>> = {};
	for (const item of all) openCounts[item.kind] = (openCounts[item.kind] ?? 0) + 1;
	return { items, nextCursor: null, openCounts };
};

const STORE = {
	name: "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店",
	phone: "03-0000-0000",
	address: "東京都見本区見本町 1-2-3",
};
const settingsOf = (kind: GuestKind): MessageSettings => ({
	templates:
		kind === "many"
			? [
					{
						kind: "confirmed",
						channel: "email",
						language: "ja",
						subject: "【{店名}】ご予約ありがとうございます",
						body: "{お名前} 様\n\nご予約ありがとうございます。\n\n{予約の内容}\n\n{確認ページ}",
						updatedMs: NOW,
					},
				]
			: [],
	remindEnabled: true,
	remindHoursBefore: 24,
	replyToEmail: kind === "many" ? "info@example.com" : null,
	store: STORE,
	isPractice: true,
});
const record = (n: number, row: Reservation, input: Partial<MessageRecord> & { kind: MessageKind }): MessageRecord => {
	const { kind } = input;
	const vars = messageVars(
		{
			guestName: row.guestName,
			storeName: STORE.name,
			storePhone: STORE.phone,
			storeAddress: STORE.address,
			timeZone: "Asia/Tokyo",
			startMs: row.startMs,
			partySize: row.partySize,
			courseNames: [],
			code: row.code,
			url: "https://example.com/m/…",
		},
		"ja",
	);
	return {
		id: id(700 + n),
		channel: "email",
		language: "ja",
		recipient: maskRecipient("email", "hanako@example.com"),
		status: "sent",
		error: null,
		...renderMessage({ kind, channel: "email", language: "ja" }, vars),
		createdMs: NOW - n * 3_600_000,
		sentMs: NOW - n * 3_600_000,
		reservation: {
			id: row.id,
			code: row.code,
			guestName: row.guestName,
			startMs: row.startMs,
			serviceDate: row.serviceDate,
		},
		...input,
	};
};
const LOG: readonly MessageRecord[] = [
	record(1, NEXT, { kind: "confirmed" }),
	record(2, LONG, { kind: "changed", status: "failed", error: "address_unknown", sentMs: null }),
	record(3, LONG, { kind: "reminder", status: "skipped", error: "no_contact", recipient: null, sentMs: null }),
	...rows.slice(2, 10).map((row, index) => record(4 + index, row, { kind: "confirmed", status: "delivered" })),
];

const overviewOf = (kind: GuestKind): ChannelOverview => ({
	siteController:
		kind === "empty"
			? null
			: {
					id: id(800),
					adapter: "practice",
					adapterName: "お試しのグルメサイト",
					mode: "mock",
					status: kind === "many" ? "error" : "active",
					createdMs: NOW - 10 * DAY,
					lastSuccessMs: kind === "many" ? NOW - 3_600_000 : null,
					lastErrorMs: kind === "many" ? NOW : null,
					lastError: null,
					waitingInbound: 0,
					waitingOutbound: kind === "many" ? 3 : 0,
					unmapped: 0,
				},
	adapters: [{ code: "practice", name: "お試しのグルメサイト", mode: "mock" }],
});
const siteOf = (kind: GuestKind): PracticeSite => ({
	isDown: kind === "many",
	bookings:
		kind === "many"
			? [NEXT, LONG].map((row, index) => ({
					externalId: `P-${index}`,
					revision: 1,
					status: "booked",
					media: "お試しサイト A",
					startMs: row.startMs,
					partySize: row.partySize,
					childCount: 0,
					durationMinutes: null,
					seatTypeCode: null,
					courses: [],
					guest: { name: row.guestName, phoneE164: null, email: null, language: "ja" },
					request: null,
					reservationId: row.id,
					storeStatus: null,
				}))
			: [],
	inventory:
		kind === "many"
			? [0, 1, 2].map((n) => ({
					serviceDate: new Date(NOW + n * DAY).toISOString().slice(0, 10),
					seq: 10,
					isClosed: n === 2,
					seatTypes: [
						{
							seatTypeId: id(900),
							externalId: "seat-1",
							slots: [17, 18, 21].map((hour) => ({
								startMs: Date.parse(`${TODAY}T${hour}:00:00+09:00`) + n * DAY,
								remaining: n === 0 ? 2 : 0,
								minParty: 1,
								maxParty: 4,
							})),
						},
					],
					receivedMs: NOW - 60_000,
				}))
			: [],
	seatTypes: [{ code: "seat-1", name: "テーブル" }],
	courses: [{ code: "plan-1", name: "季節のおまかせコース" }],
});
const eventsOf = (kind: GuestKind): ChannelEvents => ({
	items:
		kind === "many"
			? (
					[
						["processed", null],
						["ignored", "duplicate"],
						["failed", "rejected_by_ledger"],
					] as const
				).map(([result, reason], n) => ({
					id: id(850 + n),
					eventId: `e-${n}`,
					receivedMs: NOW - n * 60_000,
					result,
					reason,
					externalId: `P-${n}`,
					revision: 1,
					status: "booked",
					isChange: n === 1,
					media: "お試しサイト A",
					startMs: NEXT.startMs,
					partySize: 2,
					reservationId: result === "failed" ? null : NEXT.id,
				}))
			: [],
	nextCursor: null,
});

export type Sent = { method: string; path: string; body: unknown };
/** 口を重ねて開く。書き込みは記録だけして、画面へは «いまの見本» を返す */
export async function openGuests(
	page: Page,
	options: {
		kind: GuestKind;
		permissions?: readonly BusinessPermission[];
		isBroken?: boolean;
		theme?: "light" | "dark";
		/** 口ごとの答えを差し替える（書き込みの断られ方など） */
		answer?: (sent: Sent) => { status?: number; code?: string; data?: unknown } | undefined;
	},
): Promise<{ store: FakeStore; sent: Sent[] }> {
	const { kind, isBroken, answer } = options;
	const store = await openStore(page, {
		ledger: ledgerWithInbox(kind),
		permissions: options.permissions,
		theme: options.theme,
		isBroken,
	});
	const sent: Sent[] = [];
	const base = `/v1/business/stores/${STORE_ID}`;
	await page.route(new RegExp(`${base}/(guests|inbox|messages|channels)`), async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const path = url.pathname.slice(base.length);
		const method = request.method();
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		const fail = (status: number, code: string) =>
			route.fulfill({ status, json: { success: false, data: null, code, errorCode: code, details: {} } });
		if (path === "/guests/lookup") return route.fallback();
		if (isBroken) return fail(500, "INTERNAL");
		const press: Sent = { method, path, body: method === "GET" ? null : request.postDataJSON() };
		if (method !== "GET") sent.push(press);
		const special = answer?.(press);
		if (special) return special.code ? fail(special.status ?? 422, special.code) : ok(special.data);
		const cards = kind === "empty" ? [] : kind === "one" ? [card(1, { name: "鈴木 花", autoTags: ["first"] })] : CARDS;
		if (path === "/guests") {
			const q = url.searchParams.get("q") ?? "";
			const items = cards.filter((row) => row.name.includes(q));
			return ok({
				items,
				nextCursor: null,
				total: items.length,
				hidden: [],
				tags: kind === "many" ? ["記念日", "窓側", "法人"] : [],
			} satisfies GuestList);
		}
		if (path.endsWith("/visits")) {
			return ok({ items: kind === "many" ? VISITS : [], nextCursor: null } satisfies GuestVisits);
		}
		if (path.endsWith("/contact")) return ok({ phoneE164: "+819000004001", email: "yumi@example.com", others: [] });
		if (path.startsWith("/guests/")) return kind === "empty" ? fail(404, "GUEST_NOT_FOUND") : ok(detailOf(kind));
		if (path === "/inbox") return ok(inboxOf(kind, url.searchParams));
		if (path === "/messages/templates" || path === "/messages/settings") return ok(settingsOf(kind));
		if (path === "/messages/test") return ok({ to: "owner@example.com" });
		if (path === "/messages") {
			const status = url.searchParams.get("status")?.split(",");
			const all = kind === "empty" ? [] : kind === "one" ? LOG.slice(0, 1) : LOG;
			return ok({
				items: all.filter((row) => !status || status.includes(row.status)),
				nextCursor: null,
			} satisfies MessageList);
		}
		if (path === "/channels" || path.startsWith("/channels/site-controller/status")) return ok(overviewOf(kind));
		if (path === "/channels/practice-site") return ok(siteOf(kind));
		if (path === "/channels/site-controller/events") return ok(eventsOf(kind));
		return ok(null);
	});
	return { store, sent };
}
