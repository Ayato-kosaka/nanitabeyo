import type {
	EraseRequestInput,
	GuestCard,
	GuestDetail,
	GuestDuplicates,
	GuestList,
	GuestVisit,
	GuestVisits,
	MarketingConsentInput,
	UpdateGuestInput,
} from "@shared/contracts/guests";
import { autoTagsOf, ERASE_DUE_DAYS } from "@shared/domain/guest";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { addDays, toInstant, toServiceTime } from "@shared/domain/serviceDate";
import { ApiError, type ApiRequest } from "../../lib/api";
import { answerMessages, answerUnanswered } from "../messaging/demo";

/**
 * #2194 お試しの店の顧客。今日の台帳から名簿を組み立てる（別に持つと、予約の中身と食い違う）。
 * 直した内容はこの画面を開いている間だけ残る。電話番号は台帳の見本と同じ、だれのものでもない番号。
 */
export type DemoRequest = ApiRequest & {
	rest: string;
	today: string;
	nowMs: number;
	/** 本日の台帳 */
	state: LedgerState;
	store: { id: string; name: string };
};

const PAST_VISITS = 6;
const DAYS_BETWEEN = 23;
const DAY = 86_400_000;
const NOTES: readonly [preferences: string | null, note: string | null][] = [
	["窓側の席を希望。1 杯目は冷たいお茶", "会計は席で対応。領収書が必要"],
	["日本酒は辛口を希望", null],
	[null, "お子様用の椅子 1 脚"],
];

type Person = GuestDetail & { visits: GuestVisit[]; phoneE164: string | null };
const edits = new Map<string, Partial<GuestDetail> & { phoneE164?: string | null }>();
const added: Person[] = [];

const visitOf = (state: LedgerState, row: Reservation): GuestVisit => ({
	reservationId: row.id,
	code: row.code,
	storeName: null,
	serviceDate: row.serviceDate,
	startMs: row.startMs,
	partySize: row.partySize,
	status: row.status,
	source: row.source,
	tables: (state.seats[row.id] ?? []).map((seat) => state.tables[seat.tableId]?.name ?? ""),
	courses: (state.courseLines[row.id] ?? []).map((line) => line.name),
	occasion: row.occasion,
	allergies: row.allergies,
	guestRequest: row.guestRequest,
	staffNote: row.staffNote,
	bill: null,
	cancelledBy: row.cancelledBy,
});

function peopleOf({ state, today, nowMs }: DemoRequest): Person[] {
	const byPerson = new Map<string, Reservation[]>();
	for (const row of Object.values(state.reservations)) {
		if (!row.guestName) continue;
		const key = `${row.guestName}|${row.guestPhoneE164}`;
		byPerson.set(key, [...(byPerson.get(key) ?? []), row]);
	}
	const people = [...byPerson.values()].map((rows, index): Person => {
		const [row] = rows as [Reservation];
		const isRegular = rows.some((other) => other.tags.includes("常連"));
		// 常連は、前にも同じ曜日と時刻に来ていたことにする
		const past = (isRegular ? Array.from({ length: PAST_VISITS }, (_, n) => n + 1) : []).map((n): GuestVisit => {
			const serviceDate = addDays(today, -n * DAYS_BETWEEN);
			const { minute } = toServiceTime(new Date(row.startMs), state.timeZone, state.settings.dayEndHour);
			return {
				...visitOf(state, row),
				reservationId: `${row.id}-past-${n}`,
				serviceDate,
				startMs: toInstant(serviceDate, minute, state.timeZone).getTime(),
				status: "left",
				guestRequest: null,
				staffNote: null,
				occasion: null,
			};
		});
		const visits = [...rows.map((other) => visitOf(state, other)), ...past].sort((a, b) => b.startMs - a.startMs);
		const came = visits.filter((visit) => visit.status === "left");
		const [preferences, note] = isRegular ? NOTES[index % NOTES.length]! : [null, null];
		const lastVisitMs = came[0]?.startMs ?? null;
		return {
			id: row.guestId ?? row.id,
			name: row.guestName!,
			nameKana: null,
			company: null,
			phoneLast4: row.guestPhoneE164?.slice(-4) ?? null,
			phoneE164: row.guestPhoneE164,
			visitCount: came.length,
			noShowCount: visits.filter((visit) => visit.status === "no_show").length,
			lastVisitMs,
			allergies: [...new Set(rows.flatMap((other) => other.allergies))],
			tags: [...new Set(rows.flatMap((other) => other.tags))].filter((tag) => tag !== "常連"),
			autoTags: [],
			isVip: false,
			isBlocked: false,
			lockNo: 0,
			contact: { phoneLast4: row.guestPhoneE164?.slice(-4) ?? null, emailMasked: null, isTextable: true },
			birthday: null,
			preferences,
			note,
			blockedReason: null,
			marketingOptIn: false,
			marketingChangedMs: null,
			cancelCount: visits.filter((visit) => visit.status === "cancelled").length,
			firstVisitMs: came.at(-1)?.startMs ?? null,
			importedVisitCount: 0,
			spend: null,
			usual: { tables: came.length >= 2 ? visitOf(state, row).tables : [], partySize: row.partySize, courses: [] },
			merged: [],
			duplicates: [],
			eraseRequest: null,
			retainUntilMs: null,
			isAnonymized: false,
			createdMs: past.at(-1)?.startMs ?? row.createdMs,
			hidden: [],
			visits,
		};
	});
	return [...added, ...people].map((person) => {
		const next = { ...person, ...edits.get(person.id) };
		return {
			...next,
			phoneLast4: next.phoneE164?.slice(-4) ?? null,
			contact: { ...next.contact, phoneLast4: next.phoneE164?.slice(-4) ?? null },
			autoTags: autoTagsOf(next, nowMs, today),
		};
	});
}

const cardOf = (person: Person): GuestCard => ({
	id: person.id,
	name: person.name,
	nameKana: person.nameKana,
	company: person.company,
	phoneLast4: person.phoneLast4,
	visitCount: person.visitCount,
	noShowCount: person.noShowCount,
	lastVisitMs: person.lastVisitMs,
	allergies: person.allergies,
	tags: person.tags,
	autoTags: person.autoTags,
	isVip: person.isVip,
	isBlocked: person.isBlocked,
});

function listOf(request: DemoRequest): GuestList {
	const people = peopleOf(request);
	const { q, filter, tag, sort } = request.query ?? {};
	const text = String(q ?? "")
		.normalize("NFKC")
		.trim();
	const digits = text.replace(/\D/g, "");
	const matches = people.filter((person) => {
		if (text && digits.length >= 4 && !person.phoneE164?.endsWith(digits.slice(-8))) return false;
		if (text && digits.length < 4 && !`${person.name}${person.nameKana ?? ""}${person.company ?? ""}`.includes(text))
			return false;
		if (tag && !person.tags.includes(String(tag))) return false;
		switch (filter) {
			case "allergy":
				return person.allergies.length > 0;
			case "vip":
				return person.isVip;
			case "blocked":
				return person.isBlocked;
			case "no_show":
				return person.noShowCount > 0;
			case "duplicate":
				return person.duplicates.length > 0;
			case "regular":
			case "lapsed":
			case "birthday":
				return person.autoTags.includes(filter);
			default:
				return true;
		}
	});
	const by: Record<string, (a: Person, b: Person) => number> = {
		visits: (a, b) => b.visitCount - a.visitCount,
		name: (a, b) => a.name.localeCompare(b.name, "ja"),
		created: (a, b) => b.createdMs - a.createdMs,
		last_visit: (a, b) => (b.lastVisitMs ?? 0) - (a.lastVisitMs ?? 0),
	};
	const items = matches.sort((a, b) => by[String(sort)]?.(a, b) || a.id.localeCompare(b.id)).map(cardOf);
	return {
		items,
		nextCursor: null,
		total: items.length,
		hidden: [],
		tags: [...new Set(people.flatMap((person) => person.tags))].slice(0, 20),
	};
}

const notFound = () => new ApiError({ kind: "not_found", status: 404, code: "GUEST_NOT_FOUND" });

function answerGuests(request: DemoRequest): unknown {
	const [, , id, action] = request.rest.split("/");
	const { method = "GET", body } = request;
	if (!id) {
		if (method === "GET") return listOf(request);
		const input = body as Partial<GuestDetail> & { id: string; phoneE164: string | null };
		const [sample] = peopleOf(request);
		added.unshift({
			...sample!,
			visitCount: 0,
			noShowCount: 0,
			cancelCount: 0,
			lastVisitMs: null,
			firstVisitMs: null,
			usual: { tables: [], partySize: null, courses: [] },
			visits: [],
			createdMs: request.nowMs,
			...input,
		});
		return peopleOf(request).find((person) => person.id === input.id);
	}
	if (id === "duplicates") return { items: [], total: 0 } satisfies GuestDuplicates;
	const person = peopleOf(request).find((other) => other.id === id);
	if (!person) throw notFound();
	const edit = (next: Parameters<typeof edits.set>[1]) => {
		edits.set(id, { ...edits.get(id), ...next, lockNo: person.lockNo + 1 });
		return peopleOf(request).find((other) => other.id === id);
	};
	switch (action) {
		case undefined:
			if (method === "GET") return person;
			{
				const { lockNo: _, ...changes } = body as UpdateGuestInput;
				return edit(changes);
			}
		case "visits":
			return { items: person.visits, nextCursor: null } satisfies GuestVisits;
		case "contact":
			return { phoneE164: person.phoneE164, email: null, others: [] };
		case "block": {
			const { isBlocked, reason } = body as { isBlocked: boolean; reason?: string };
			return edit({ isBlocked, blockedReason: reason ?? null });
		}
		case "marketing": {
			const { isGranted } = body as MarketingConsentInput;
			return edit({ marketingOptIn: isGranted, marketingChangedMs: request.nowMs });
		}
		case "erase-request": {
			const { via } = (body ?? {}) as Partial<EraseRequestInput>;
			const { nowMs } = request;
			return edit({
				eraseRequest:
					method === "DELETE" ? null : { via: via ?? "other", receivedMs: nowMs, dueMs: nowMs + ERASE_DUE_DAYS * DAY },
			});
		}
		case "erase":
			return edit({
				name: "",
				phoneE164: null,
				allergies: [],
				tags: [],
				preferences: null,
				note: null,
				isBlocked: false,
				marketingOptIn: false,
				eraseRequest: null,
				isAnonymized: true,
			});
		default:
			throw notFound();
	}
}

/** お試しの店の答え。道の先頭で、担当の見本へ振り分ける */
export async function answerDemo(request: DemoRequest): Promise<unknown> {
	if (request.rest.startsWith("/guests")) return answerGuests(request);
	if (request.rest.startsWith("/messages")) return answerMessages(request);
	if (request.rest.startsWith("/reservations")) return answerUnanswered(request);
	throw new ApiError({ kind: "not_found", status: 404, code: "NOT_FOUND" });
}
