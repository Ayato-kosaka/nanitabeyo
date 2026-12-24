/**
 * #2194 予約の取り込みの計画。
 *
 * 【設計】
 * - 書く側は action を台帳の規則（shared/domain/ledger）へ渡す。席が足りない予約も断らず «未配置» に入れる。
 *   ⚠️ **客への連絡（確定・前日の確認）を作らないこと。** source が `import` の予約には送らない。
 * - 客との結び付けは «電話かメールが同じで名前も合う» ときだけ。名前しか無い予約は顧客を作らず、
 *   予約に名前だけを残す（誰だか分からない顧客が何千人も増えるのを防ぐ）。
 */
import type { GuestRecord } from "./guests";
import { createGuestIndex, type ExistingGuest } from "./match";
import { isSameValue, threeWay, type FieldRules, type PreviousRow } from "./merge";
import type { ImportRow } from "./notes";
import {
	followLeads,
	splitUsable,
	summarizePlan,
	toChangeAction,
	type ImportPlan,
	type PlanAction,
	type SkipReason,
} from "./plan";
import type { TableCounts } from "./read";
import type { ImportedReservation, ReservationImportKind } from "./reservations";
import { nameKey } from "./text";

/**
 * いま台帳にある予約。取り込む期間のぶん全部（取り消し・退店も。消したものは除く）と、前の取り込みで作ったものを渡す。
 * 取り消した予約も渡すのは、移る前の古いファイルで生き返らせないため。
 */
export type ExistingReservation = ImportedReservation & { id: string; source: string };

export type ReservationPlanInput = {
	kind: ReservationImportKind;
	nowMs: number;
	counts: TableCounts;
	rows: readonly ImportRow<ImportedReservation>[];
	existing: readonly ExistingReservation[];
	guests: readonly ExistingGuest[];
	previous?: readonly PreviousRow<ImportedReservation>[];
};

/** 予約の客。existing = いる客 / new = newGuests の番号 / null = 名前だけ残す */
export type GuestLink = { guestId: string } | { newGuest: number } | null;

export type ReservationImportPlan = ImportPlan<ImportedReservation> & {
	/** create と update の行番号 → 客 */
	guestLinks: Readonly<Record<number, GuestLink>>;
	/** 一緒に作る客。来店回数は予約の履歴から数えるので 0 のまま */
	newGuests: readonly GuestRecord[];
};

const RULES: FieldRules<ImportedReservation> = {
	serviceDate: { how: "value", group: "when" },
	startMinute: { how: "value", group: "when" },
	startMs: { how: "value", group: "when" },
	durationMinutes: { how: "value", group: "when" },
	partySize: { how: "value", group: "party" },
	childCount: { how: "value", group: "party" },
	status: { how: "value" },
	guestName: { how: "value", group: "guest" },
	guestNameKana: { how: "value", group: "guest" },
	guestPhoneE164: { how: "value", group: "guest" },
	guestEmail: { how: "value" },
	allergies: { how: "list" },
	guestRequest: { how: "text" },
	staffNote: { how: "text" },
	occasion: { how: "value" },
	tags: { how: "list" },
	courses: { how: "value" },
	tableIds: { how: "value" },
	billAmount: { how: "value" },
};

function skipReason(record: ImportedReservation, input: ReservationPlanInput): SkipReason | null {
	if (input.kind === "past_reservations") return record.startMs > input.nowMs ? "not_past_yet" : null;
	if (record.startMs <= input.nowMs) return "already_past";
	return record.status === "cancelled" || record.status === "no_show" ? "cancelled" : null;
}

const isSameParty = (a: ImportedReservation, b: ImportedReservation) =>
	a.startMs === b.startMs &&
	(a.guestPhoneE164 !== null && b.guestPhoneE164 !== null
		? a.guestPhoneE164 === b.guestPhoneE164
		: nameKey(a.guestName) !== "" && nameKey(a.guestName) === nameKey(b.guestName));

export function planReservationImport(input: ReservationPlanInput): ReservationImportPlan {
	const { usable, skipped } = splitUsable(input.rows);
	const actions: PlanAction<ImportedReservation>[] = [...skipped];

	const byExternalId = new Map(
		input.existing.filter(({ source }) => source === "import").map((one) => [one.externalId, one]),
	);
	const byId = new Map(input.existing.map((one) => [one.id, one]));
	const byStart = new Map<number, ExistingReservation[]>();
	for (const one of input.existing) {
		if (one.source === "import") continue;
		const list = byStart.get(one.startMs);
		if (list) list.push(one);
		else byStart.set(one.startMs, [one]);
	}
	const previousByKey = new Map((input.previous ?? []).map((row) => [row.key, row]));

	type Group = { rowNo: number; key: string; record: ImportedReservation; mergedRowNos: number[] };
	const groups = new Map<string, Group>();
	for (const row of usable) {
		const reason = skipReason(row.record, input);
		if (reason) {
			actions.push({ type: "skip", rowNo: row.rowNo, reason });
			continue;
		}
		const found = groups.get(row.key);
		// 予約番号が同じ行は、コースや卓ごとに行が分かれた 1 件の予約
		const isSplitRow = found && row.key.startsWith("id:") && isSameParty(found.record, row.record);
		const isRepeat = found && isSameValue({ ...found.record, staffNote: null }, { ...row.record, staffNote: null });
		if (found && (isSplitRow || isRepeat)) {
			if (!isRepeat) found.record = joinRows(found.record, row.record);
			found.mergedRowNos.push(row.rowNo);
			actions.push({ type: "into_row", rowNo: row.rowNo, key: row.key, intoRowNo: found.rowNo });
			continue;
		}
		// 同じ人が同じ時刻に 2 つの予約を入れている（人数が違うなど）。どちらも残す
		let key = row.key;
		for (let n = 2; groups.has(key); n += 1) key = `${row.key}#${n}`;
		const externalId =
			key === row.key ? row.record.externalId : `${row.record.externalId}#${key.slice(row.key.length + 1)}`;
		groups.set(key, { rowNo: row.rowNo, key, record: { ...row.record, externalId }, mergedRowNos: [] });
	}

	const guestIndex = createGuestIndex<GuestLink>();
	for (const guest of input.guests) guestIndex.add({ guestId: guest.id }, guest);
	const newGuests: GuestRecord[] = [];
	const guestLinks: Record<number, GuestLink> = {};
	const linkGuest = (record: ImportedReservation): GuestLink => {
		if (!record.guestName || (!record.guestPhoneE164 && !record.guestEmail)) return null;
		const guest: GuestRecord = {
			name: record.guestName,
			nameKana: record.guestNameKana,
			company: record.guestCompany,
			phoneE164: record.guestPhoneE164,
			email: record.guestEmail,
			birthday: null,
			allergies: record.allergies,
			preferences: null,
			note: null,
			tags: [],
			isVip: false,
			isBlocked: false,
			marketingOptIn: false,
			importedVisitCount: 0,
			firstVisitOn: null,
			lastVisitOn: null,
		};
		const match = guestIndex.find(guest);
		if (match.type === "same") return match.id;
		// 電話が同じで名前が違う予約は、家族か同僚。1 件ずつ店に聞かず、別の人として作る
		const link = { newGuest: newGuests.length };
		newGuests.push(guest);
		guestIndex.add(link, guest);
		return link;
	};

	const claimed = new Set<string>();
	for (const { rowNo, key, record, mergedRowNos } of groups.values()) {
		const row = { rowNo, key, record };
		const before = previousByKey.get(key);
		if (before) {
			claimed.add(before.targetId);
			const current = byId.get(before.targetId);
			if (!current) actions.push({ type: "skip", rowNo, reason: "removed_by_store" });
			else {
				const action = toChangeAction(row, current.id, threeWay(RULES, before.record, current, record));
				actions.push(action);
				if (action.type === "update" && "guestPhoneE164" in action.patch) guestLinks[rowNo] = linkGuest(record);
			}
			continue;
		}
		const imported = byExternalId.get(record.externalId);
		if (imported) {
			// 控えが消えたあとの上げ直し。どちらが新しいか分からないので、台帳を変えない
			actions.push({ type: "unchanged", ...row, targetId: imported.id, kept: [] });
			continue;
		}
		if ((byStart.get(record.startMs) ?? []).some((one) => isSameParty(one, record))) {
			actions.push({ type: "skip", rowNo, reason: "already_in_ledger" });
			continue;
		}
		guestLinks[rowNo] = linkGuest(record);
		actions.push({ type: "create", ...row, mergedRowNos });
	}
	const settled = followLeads(actions);
	return {
		actions: settled,
		summary: summarizePlan(settled, input.counts),
		missingTargetIds: (input.previous ?? [])
			.map(({ targetId }) => targetId)
			.filter((id) => !claimed.has(id) && byId.has(id)),
		guestLinks,
		newGuests,
	};
}

function joinRows(first: ImportedReservation, second: ImportedReservation): ImportedReservation {
	const names = new Set(first.courses.map(({ name }) => name));
	return {
		...first,
		courses: [...first.courses, ...second.courses.filter(({ name }) => !names.has(name))],
		tableIds: [...new Set([...first.tableIds, ...second.tableIds])],
		allergies: [...new Set([...first.allergies, ...second.allergies])],
		guestRequest: first.guestRequest ?? second.guestRequest,
		staffNote: [...new Set([first.staffNote, second.staffNote])].filter(Boolean).join("\n") || null,
		billAmount: first.billAmount ?? second.billAmount,
	};
}
