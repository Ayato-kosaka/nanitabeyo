/**
 * #2194 1 店ぶんの台帳を、過去から先の日まで作る。1 日ずつ shared/domain/ledger/demo に作らせ、
 * 「閉めた日・締める前の日・承認待ち・二重の疑い」のように、放っておくと出てこない姿をここで足す。
 */
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { openingMs } from "@shared/domain/ledger/clock";
import { decide, type LedgerContext } from "@shared/domain/ledger/decide";
import { createDemoLedger } from "@shared/domain/ledger/demo";
import { reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerEvent, LedgerState } from "@shared/domain/ledger/types";
import { addDays, toInstant } from "@shared/domain/serviceDate";
import type { GuestBook } from "./guests";
import { seedId } from "./ids";
import type { Shop } from "./shops";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const TIME_ZONE = "Asia/Tokyo";

export type SeedRange = { today: string; nowMs: number; daysBefore: number; daysAfter: number };
export type SeedDays = { days: LedgerState[]; events: LedgerEvent[] };

export function createDays(shop: Shop, guests: GuestBook, range: SeedRange): SeedDays {
	const { today, nowMs, daysBefore, daysAfter } = range;
	const demo = shop.demo(guests, today);
	const events: LedgerEvent[] = [];
	const days: LedgerState[] = [];
	for (let offset = -daysBefore; offset <= daysAfter; offset++) {
		const serviceDate = addDays(today, offset);
		if (shop.isClosed(serviceDate)) continue;
		// 履歴は、画面で開いて見る近い日だけに残す
		const record = (rows: readonly LedgerEvent[]) => void (offset >= -2 && events.push(...rows));
		const made = createDemoLedger({
			serviceDate,
			nowMs,
			timeZone: TIME_ZONE,
			seed: Number.parseInt(shop.storeId.slice(0, 8), 16),
			shop: demo,
			hasLooseEnds: offset === 0,
			onChange: record,
		});
		days.push(finish(shop, made, { offset, nowMs, record }));
	}
	return { days, events };
}

type Finish = { offset: number; nowMs: number; record: (events: readonly LedgerEvent[]) => void };

function finish(shop: Shop, made: LedgerState, { offset, nowMs, record }: Finish): LedgerState {
	let state = made;
	const { serviceDate } = made;
	const actor = { kind: "staff" as const, ...shop.staff[0] };
	let sequence = 0;
	const newId = () => seedId(`${shop.key}:${serviceDate}:after:${++sequence}`);
	const apply = (command: LedgerCommand, ms: number, extra: Partial<LedgerContext> = {}): boolean => {
		const result = decide(state, command, { nowMs: ms, channel: "staff", actor, batchId: newId(), newId, ...extra });
		if (!result.ok) return false;
		state = result.state;
		record(result.events);
		return true;
	};
	const opening = openingMs(state) ?? toInstant(serviceDate, 17 * 60, TIME_ZONE).getTime();
	const closing = toInstant(serviceDate, 24 * 60 + 40, TIME_ZONE).getTime();
	const resolveInbox = (isDone: (createdMs: number) => boolean, ms: number) => {
		for (const item of Object.values(state.inbox)) {
			if (item.status === "open" && isDone(item.createdMs)) apply({ type: "inbox.resolve", id: item.id }, ms);
		}
	};

	if (offset < 0) {
		resolveInbox(() => true, closing);
		apply({ type: "day.freeze", override: "auto" }, opening - HOUR);
		// 居酒屋の昨日だけは、まだ閉めていない。「1 日を閉じる」を試すため
		if (!(offset === -1 && shop.key === "izakaya")) {
			apply({ type: "day.close", leaveSeated: true, markNoShow: true }, closing);
		}
		return state;
	}
	resolveInbox((createdMs) => nowMs - createdMs > 24 * HOUR, nowMs);
	if (offset === 0) {
		if (shop.key === "izakaya") {
			apply({ type: "day.await_confirm" }, Math.min(nowMs, opening - state.settings.freezeMinutesBeforeOpen * MINUTE));
		} else {
			const frozenMs = Math.min(nowMs - 3 * HOUR, opening - HOUR);
			apply({ type: "day.freeze", override: "auto" }, frozenMs, { actor: { kind: "system", id: null, name: null } });
			if (shop.key === "hall") changeAfterFreeze();
		}
		return state;
	}
	if (offset === 1) {
		addRequests();
		addDuplicate();
	}
	return state;

	/** 席割りを締めたあとに変わったもの。前といまを見比べる画面に中身が出る */
	function changeAfterFreeze(): void {
		const coming = reservationsOfDay(state).filter((r) => r.status === "confirmed" && r.startMs > nowMs + HOUR);
		const changedMs = nowMs - 30 * MINUTE;
		coming
			.filter((r) => r.partySize === 2)
			.some((r) => apply({ type: "reservation.update", id: r.id, changes: { partySize: 4 } }, changedMs));
		const free = Object.values(state.tables);
		let moved = 0;
		for (const r of coming.filter((item) => item.partySize <= 4).slice(3)) {
			const from = (state.seats[r.id] ?? []).map((seat) => seat.tableId);
			const to = free.find(
				(table) =>
					!from.includes(table.id) &&
					table.maxParty >= r.partySize &&
					table.minParty <= r.partySize &&
					apply({ type: "seating.assign", reservationId: r.id, tableIds: [table.id] }, changedMs),
			);
			if (to && ++moved === 2) return;
		}
	}

	/** 店が返事をするまで確定しない予約（人数が多い・要望がある） */
	function addRequests(): void {
		const web = { channel: "web" as const, actor: { kind: "guest" as const, id: null, name: null } };
		const { webConfirmMode } = state.settings;
		state = { ...state, settings: { ...state.settings, webConfirmMode: "request" } };
		const wishes = [
			{ hour: 18, partySize: 6, guestName: "阿部 奈々", guestRequest: "歓迎会です。10 名まで増えるかもしれません" },
			{
				hour: 20,
				partySize: 3,
				guestName: "Noah Williams",
				guestLanguage: "en",
				guestRequest: "Two of us are vegetarian. Is that OK?",
			},
		];
		wishes.forEach(({ hour, partySize, ...details }, index) => {
			const ms = nowMs - (index + 1) * 40 * MINUTE;
			for (const minute of [0, 30, 60, 90]) {
				const command: LedgerCommand = {
					type: "reservation.create",
					id: seedId(`${shop.key}:${serviceDate}:request:${index}`),
					code: String(700100 + index),
					source: "store_page",
					startMs: toInstant(serviceDate, hour * 60 + minute, TIME_ZONE).getTime(),
					partySize,
					details: { ...details, guestPhoneE164: `+81800000100${index}`, guestEmail: `request${index}@example.com` },
				};
				if (apply(command, ms, web)) return;
			}
		});
		state = { ...state, settings: { ...state.settings, webConfirmMode } };
	}

	/** 同じ人が、サイトと電話の両方で取った疑い */
	function addDuplicate(): void {
		const ms = nowMs - 25 * MINUTE;
		const originals = reservationsOfDay(state).filter(
			(r) => r.status === "confirmed" && r.guestPhoneE164 && r.source !== "site_controller" && r.partySize <= 4,
		);
		for (const r of originals.slice(0, 8)) {
			const isAdded = apply(
				{
					type: "reservation.create",
					id: seedId(`${shop.key}:${serviceDate}:duplicate`),
					code: "700200",
					source: "site_controller",
					sourceMedia: "お試しサイト A",
					externalId: "seed-duplicate",
					startMs: r.startMs + 30 * MINUTE,
					partySize: r.partySize,
					details: { guestName: r.guestName, guestPhoneE164: r.guestPhoneE164 },
				},
				ms,
				{ channel: "media", actor: { kind: "media", id: null, name: null } },
			);
			if (isAdded) return;
		}
	}
}
