import type { Page } from "@playwright/test";
import type { Me, StaffMember, StepUpResult, StoreSummary } from "@shared/contracts/identity";
import type { ReservationDetail, ReservationHistory } from "@shared/contracts/booking";
import type { StoreHome } from "@shared/contracts/home";
import type { InboxList } from "@shared/contracts/inbox";
import type { ChangesPage, LedgerCalendar, Mutation, MutationOutcome, Snapshot } from "@shared/contracts/ledger";
import type { SupportGrantState } from "@shared/contracts/ops";
import { createDemoLedger, DEMO_STAFF, emptyDemoStore } from "@shared/domain/ledger/demo";
import { applyChange } from "@shared/domain/ledger/patch";
import { reconcile } from "@shared/domain/ledger/merge";
import { calendarDayOf } from "@shared/domain/ledger/calendar";
import { addDays } from "@shared/domain/serviceDate";
import type { LedgerEvent, LedgerState, PatchOp } from "@shared/domain/ledger/types";
import { permissionFor } from "@shared/domain/ledger/commands";
import { BUSINESS_PERMISSIONS, PERMISSION_RULES, type BusinessPermission } from "@shared/domain/permissions";
import { DailyData } from "./daily";
import { insightsData } from "./insights";
import { shopData } from "./shop";
import { TODAY } from "./test";
import { voiceData } from "./voice";

/**
 * «本物の店» を、API の口だけ差し替えて開く。お試しの店では作れない状態（まだ 1 件も無い・サーバーが落ちた・
 * 権限が無い・共用端末）を、手元でも CI でも同じに見るため。
 *
 *   const store = await openStore(page, { ledger: "empty" });
 *   await page.goto(`${store.root}/ledger`);
 *
 * 裁定は shared の台帳の規則を通す。口の形は shared/contracts の型で書くので、API の形が変わればここが型で落ちる。
 */
export const STORE_ID = "5f0e2a51-7c1d-4a58-9d1f-3f6f4f1f2a10";
const USER_ID = "0b6f7c3e-2f0a-4c58-8f0e-8b2e5a1c9d20";
/** 画面が崩れるのは長い名前のとき。見本の店名は、わざと長くしておく */
const STORE_NAME = "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店";
const NOW_MS = Date.parse(`${TODAY}T19:10:00+09:00`);

export type LedgerKind = "empty" | "one" | "many" | "no_tables";
export function ledgerOf(kind: LedgerKind): LedgerState {
	const empty = emptyDemoStore({ serviceDate: TODAY });
	if (kind === "empty") return empty;
	if (kind === "no_tables") return { ...empty, tables: {}, groups: [] };
	const many = createDemoLedger({ serviceDate: TODAY, nowMs: NOW_MS });
	if (kind === "many") return many;
	const row = Object.values(many.reservations).find((item) => item.status === "confirmed" && item.startMs > NOW_MS)!;
	return {
		...empty,
		reservations: { [row.id]: row },
		seats: { [row.id]: many.seats[row.id] ?? [] },
		courseLines: { [row.id]: many.courseLines[row.id] ?? [] },
	};
}

type Options = {
	ledger?: LedgerKind | LedgerState;
	/** 省くと全部。空の配列なら «店には入れるが何もできない人» */
	permissions?: readonly BusinessPermission[];
	/** 台帳の口がずっと 500 を返す */
	isBroken?: boolean;
	/** 店に置く共用の端末で開く。押す人は番号で切り替わる */
	isSharedDevice?: boolean;
	theme?: "light" | "dark";
	/** 許可した利用者にだけ開く機能 */
	features?: readonly string[];
};
export const ROSTER: readonly StaffMember[] = DEMO_STAFF.map((member, index) =>
	index === 0
		? { ...member, role: "manager", pinLength: 6 }
		: { ...member, role: index === 1 ? "staff" : "viewer", pinLength: 4 },
);
export const SECOND_FACTOR_CODE = "246813";
export const pinOf = (member: StaffMember) => "7".repeat(member.pinLength);

const readData = (kind: string, path: string) =>
	shopData(kind, path) ?? voiceData(kind, path) ?? insightsData(kind, path);

export class FakeStore {
	readonly root = `/app/${STORE_ID}`;
	state: LedgerState;
	readonly received: Mutation[] = [];
	private readonly log: { seq: number; patch: readonly PatchOp[] }[] = [];
	private readonly events: LedgerEvent[] = [];
	private seq = 1;
	private readonly openedAt = performance.now();
	/** 操作が届いた瞬間に割り込む。«ほかの端末が先に触った» を作るのに使う */
	before: ((mutation: Mutation) => void) | null = null;
	/** 店の回線が切れた。台帳の口がどれも届かなくなる */
	isCut = false;
	/** 会社の管理者がこの人のログインを止めた */
	isRevoked = false;
	/** この店の担当から外れた。ログインは残り、店の一覧から消える */
	isLost = false;
	/** true の間、書き込みは 6 桁を通すまで断る */
	needsSecondFactor = false;
	/** 店長が許した要求。鍵 → 許した中身 */
	private readonly approvals = new Map<string, string>();
	readonly options: Options;
	readonly daily: DailyData;

	constructor(options: Options) {
		this.options = options;
		const { ledger = "many" } = options;
		this.daily = new DailyData(typeof ledger === "string" ? ledger : "many", this.nowMs);
		this.state = { ...(typeof ledger === "string" ? ledgerOf(ledger) : ledger), storeId: STORE_ID, seq: this.seq };
	}
	/** 店の時計。19:10 から、本物と同じ速さで進む。端末の時計（18:00）とはわざとずらしてある */
	nowMs = () => NOW_MS + performance.now() - this.openedAt + this.elapsedMs;
	private elapsedMs = 0;
	/** 店舗の時計を進める。30 秒を過ぎた操作は「後から届いた」扱いになるため、切断の長さを試験で決める */
	elapse(ms: number): void {
		this.elapsedMs += ms;
	}
	/** ほかの端末が台帳を変えたことにする */
	apply(command: Mutation["command"]): MutationOutcome {
		return this.judge({
			mutationId: crypto.randomUUID(),
			deviceSeq: 0,
			v: 1,
			serviceDate: TODAY,
			occurredMs: this.nowMs(),
			actor: { kind: "staff", id: null, name: "厨房の端末" },
			command,
		});
	}
	approve(input: { method: string; path: string; body: unknown }): StepUpResult {
		const token = `approval-${this.approvals.size + 1}`;
		this.approvals.set(token, JSON.stringify([input.method, input.path, input.body]));
		return { token, expiresAt: new Date(this.nowMs() + 5 * 60_000).toISOString() };
	}
	/** 許しは、許したときと同じ中身にしか効かない */
	isApproved = (token: string | undefined, method: string, path: string, body: unknown) =>
		token !== undefined && this.approvals.get(token) === JSON.stringify([method, path, body]);

	send(mutation: Mutation, isApproved = false): MutationOutcome {
		const isManagerOnly = PERMISSION_RULES[permissionFor(mutation.command)].device === "manager";
		if (this.options.isSharedDevice && isManagerOnly && !isApproved) {
			const { mutationId } = mutation;
			return { mutationId, outcome: "rejected", code: "forbidden", reason: null, warnings: [], seq: null };
		}
		this.received.push(mutation);
		this.before?.(mutation);
		return this.judge(mutation);
	}
	private judge({ mutationId, occurredMs, actor, command }: Mutation): MutationOutcome {
		const nowMs = this.nowMs();
		const { outcome, code, decision } = reconcile(this.state, command, {
			nowMs,
			occurredMs,
			actor,
			channel: "staff",
			batchId: mutationId,
			newId: () => crypto.randomUUID(),
			batchEvents:
				command.type === "batch.undo" ? this.events.filter((event) => event.batchId === command.batchId) : undefined,
			// 本物の API と同じ: 30 秒より前に押された操作は «後から届いた» として扱う
			isReplay: nowMs - occurredMs > 30_000,
		});
		if (!decision.ok) return { mutationId, outcome, code, reason: decision.reason, warnings: [], seq: null };
		const seq = ++this.seq;
		this.log.push({ seq, patch: decision.patch });
		this.state = applyChange(this.state, decision.patch, seq);
		this.events.push(...decision.events);
		return { mutationId, outcome, code, reason: null, warnings: decision.warnings, seq };
	}
	changesSince(since: number): ChangesPage {
		// 営業時間や受付の停止は行の変更として届かない。本物の API と同じく、はじめから取り直させる
		if (since < this.resetSeq) return { reset: true };
		const changes = this.log.filter((row) => row.seq > since);
		return { reset: false, seq: this.seq, hasMore: false, changes, serverTimeMs: this.nowMs() };
	}
	private resetSeq = 0;
	/** 申し送り・受付の停止。書いたら台帳の番号が進む */
	answerDaily(method: string, path: string, query: URLSearchParams, body: unknown): unknown {
		const answer = this.daily.answer(method, path, query, body);
		if (answer !== undefined && method !== "GET") {
			const seq = ++this.seq;
			this.log.push({ seq, patch: [] });
			if (path.startsWith("/special-days")) {
				this.resetSeq = seq;
				this.state = { ...this.state, overrides: this.daily.overrides() };
			}
		}
		return answer;
	}
	snapshot(serviceDate: string): Snapshot {
		const state = serviceDate === TODAY ? this.state : { ...emptyDemoStore({ serviceDate }), storeId: STORE_ID };
		return { state: { ...state, seq: this.seq }, serverTimeMs: this.nowMs() };
	}
	calendar(from: string, to: string): LedgerCalendar {
		const days = [];
		for (let date = from; date <= to; date = addDays(date, 1)) days.push(calendarDayOf(this.snapshot(date).state));
		return { days };
	}
	detail(id: string): ReservationDetail | null {
		const reservation = this.state.reservations[id];
		if (!reservation) return null;
		const seats = this.state.seats[id] ?? [];
		return {
			reservation,
			seats,
			tables: seats.map((seat) => ({ id: seat.tableId, name: this.state.tables[seat.tableId]!.name })),
			courses: this.state.courseLines[id] ?? [],
			guest: null,
			takenByName: null,
			seq: this.seq,
		};
	}
	/** 口を差し替えた店で押した操作の記録。新しい順 */
	history(id: string): ReservationHistory {
		const items = [...this.events].reverse().filter((event) => event.entityId === id);
		return {
			items: items.map((event, index) => ({
				id: `event-${index}`,
				...event,
				deviceName: null,
				recordedMs: event.occurredMs,
			})),
			nextCursor: null,
		};
	}
	/** 掲載の実績と過去の記録は無い店舗として返す。変更履歴は、この店舗で押した操作だけになる */
	home(date: string | null): StoreHome {
		const changes = [...this.events].reverse().flatMap((event, index) => {
			const reservation = this.state.reservations[event.entityId];
			if (!reservation || (date && reservation.serviceDate !== date)) return [];
			const { kind, actor, occurredMs, changes } = event;
			return [{ id: `home-${index}`, kind, actor, occurredMs, changes, reservation }];
		});
		return {
			today: TODAY,
			upcoming: this.calendar(TODAY, addDays(TODAY, 6)).days.map((day) => ({
				date: day.date,
				isClosed: day.periods.length === 0,
				groups: day.groups,
				people: day.covers,
				usualPeople: null,
			})),
			discovery: null,
			changes: changes.slice(0, 8),
			generatedMs: this.nowMs(),
		};
	}
	me(): Me {
		const { permissions = BUSINESS_PERMISSIONS } = this.options;
		const store: StoreSummary = {
			id: STORE_ID,
			name: STORE_NAME,
			organizationId: "9d3c1c1e-51a4-4f56-a1c1-6f1a0c6a3b77",
			organizationName: "灯り商店",
			status: "active",
			role: permissions.length === BUSINESS_PERMISSIONS.length ? "owner" : "viewer",
			permissions,
			features: this.options.features ?? [],
			timeZone: "Asia/Tokyo",
			dayEndHour: 29,
			openInboxCount: 0,
		};
		return {
			user: { id: USER_ID, email: "owner@example.com", name: "宇佐美 千歳" },
			secondFactor: { isEnrolled: false, isRequired: false, verifiedAt: null },
			organizations: [{ id: store.organizationId, name: store.organizationName, permissions }],
			stores: this.isLost ? [] : [store],
			isOperator: false,
		};
	}
}

/** 期限の切れていない、形だけの鍵。画面は中身を信じず、判定は API がする */
function fakeSession() {
	const expiresAt = Math.floor(NOW_MS / 1000) + 30 * 24 * 3600;
	const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const token = `${part({ alg: "HS256" })}.${part({ sub: USER_ID, email: "owner@example.com", exp: expiresAt })}.x`;
	const user = { id: USER_ID, email: "owner@example.com", app_metadata: {}, user_metadata: {}, aud: "authenticated" };
	return {
		token,
		session: {
			access_token: token,
			refresh_token: "fake",
			token_type: "bearer",
			expires_in: 3600,
			expires_at: expiresAt,
			user: { ...user, created_at: `${TODAY}T00:00:00Z` },
		},
	};
}

export async function openStore(page: Page, options: Options = {}): Promise<FakeStore> {
	const store = new FakeStore(options);
	const { token, session } = fakeSession();
	await page.addInitScript(
		([entries]) => {
			for (const [key, value] of entries) localStorage.setItem(key, value);
		},
		[
			[
				...(options.isSharedDevice
					? [
							[
								"nb-business-device",
								JSON.stringify({ deviceId: USER_ID, key: "fake", name: "ホールの iPad", storeId: STORE_ID }),
							],
						]
					: [
							// Supabase の設定があるビルド（CI・本番）と、無いビルド（手元）の両方で入れるようにする
							["nb-business-auth", JSON.stringify(session)],
							["nb-business-dev-token", token],
						]),
				...(options.theme ? [["nb-business-theme", options.theme]] : []),
			] as [string, string][],
		] as const,
	);
	const base = `/v1/business/stores/${STORE_ID}`;
	// 変更の合図は届かないものとして扱う。画面は一定の間隔で取りに行く
	await page.routeWebSocket(/\/realtime\//, () => {});
	await page.route("**/v1/**", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		const fail = (status: number, code: string, details: object = {}) =>
			route.fulfill({ status, json: { success: false, data: null, code, errorCode: code, details } });
		if (store.isCut) return route.abort("internetdisconnected");
		if (store.isRevoked) return fail(401, "BUSINESS_SESSION_REVOKED");
		if (store.isLost && url.pathname.startsWith(base)) return fail(404, "STORE_NOT_FOUND");
		switch (`${request.method()} ${url.pathname}`) {
			case "GET /v1/business/me":
				return ok(store.me());
			case `GET ${base}/snapshot`:
				return options.isBroken ? fail(500, "INTERNAL") : ok(store.snapshot(url.searchParams.get("date")!));
			case `GET ${base}/changes`:
				return options.isBroken ? fail(500, "INTERNAL") : ok(store.changesSince(Number(url.searchParams.get("since"))));
			case `GET ${base}/calendar`:
				return options.isBroken
					? fail(500, "INTERNAL")
					: ok(store.calendar(url.searchParams.get("from")!, url.searchParams.get("to")!));
			case `GET ${base}/home`:
				return options.isBroken ? fail(500, "INTERNAL") : ok(store.home(url.searchParams.get("date")));
			case `GET ${base}/guests/lookup`:
				return ok({ items: [] });
			// ホームの «要対応の予約» は、台帳の外の項目もここから読む。中身のある受付管理は support/guests が答える
			case `GET ${base}/inbox`:
				return ok({ items: [], nextCursor: null, openCounts: {} } satisfies InboxList);
			// 店舗の設定の «運営への画面の共有»。共有していない店舗
			case `GET ${base}/support-grant`:
				return ok({ grant: null } satisfies SupportGrantState);
			case `POST ${base}/mutations`: {
				if (store.needsSecondFactor) return fail(403, "SECOND_FACTOR_REQUIRED");
				const body = request.postDataJSON() as { mutations: Mutation[] };
				const isApproved = store.isApproved(request.headers()["x-step-up"], "POST", url.pathname, body);
				return ok({ results: body.mutations.map((mutation) => store.send(mutation, isApproved)) });
			}
			case "POST /v1/business/me/second-factor/verify": {
				const { code } = request.postDataJSON() as { code: string };
				if (code !== SECOND_FACTOR_CODE) return fail(422, "SECOND_FACTOR_INVALID");
				store.needsSecondFactor = false;
				return ok(null);
			}
			case `POST ${base}/step-up`: {
				const { staffId, pin, ...input } = request.postDataJSON() as Parameters<FakeStore["approve"]>[0] & {
					staffId: string;
					pin: string;
				};
				const member = ROSTER.find((item) => item.id === staffId)!;
				return pin === pinOf(member) ? ok(store.approve(input)) : fail(422, "STAFF_PIN_WRONG", { remaining: 2 });
			}
			case `GET ${base}/staff-roster`:
				return ok(ROSTER);
			case `POST ${base}/staff-session`: {
				const { staffId, pin } = request.postDataJSON() as { staffId: string; pin: string };
				const member = ROSTER.find((item) => item.id === staffId)!;
				if (pin !== pinOf(member)) return fail(422, "STAFF_PIN_WRONG", { remaining: 4 });
				return ok({ token: "fake-staff", expiresAt: new Date(NOW_MS + 12 * 3_600_000).toISOString(), member });
			}
			case `POST ${base}/device-heartbeat`:
				return ok({ newKey: null, serverTimeMs: store.nowMs() });
			case "POST /v1/logs/frontend/batch":
				return ok(null);
			default: {
				const [, id, events] = url.pathname.match(`^${base}/reservations/([^/]+)(/events)?$`) ?? [];
				if (id && request.method() === "GET") {
					if (events) return ok(store.history(id));
					const detail = store.detail(id);
					return detail ? ok(detail) : fail(404, "NOT_FOUND");
				}
				if (url.pathname.startsWith(base)) {
					const body: unknown = request.postData() ? request.postDataJSON() : null;
					const daily = store.answerDaily(request.method(), url.pathname.slice(base.length), url.searchParams, body);
					if (daily !== undefined) return options.isBroken ? fail(500, "INTERNAL") : ok(daily);
				}
				const kind = typeof options.ledger === "string" ? options.ledger : "many";
				const shop = request.method() === "GET" ? readData(kind, url.pathname.slice(base.length)) : undefined;
				if (shop !== undefined) return options.isBroken ? fail(500, "INTERNAL") : ok(shop);
				// まだ口を差し替えていない画面。担当者がここに 1 行足す
				return fail(404, "NOT_FAKED");
			}
		}
	});
	return store;
}
