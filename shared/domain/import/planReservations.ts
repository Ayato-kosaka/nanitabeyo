/**
 * #2194 予約の取り込みの計画。
 *
 * 【設計】
 * - 書く側は action を台帳の規則（shared/domain/ledger）へ渡す。席が足りない予約も断らず «未配置» に入れる。
 *   ⚠️ **客への連絡（確定・前日の確認）を作らないこと。** source が `import` の予約には送らない。
 * - 上げ直した行がどの予約かは、予約番号が無くても探す（matchPrevious）。日時や電話を直した行を «新しい予約» と
 *   数えると、同じ客の席を 2 つ取る。
 * - 客との結び付けは «電話かメールが同じで名前も合う» ときだけ。名前しか無い予約は顧客を作らず、
 *   予約に名前だけを残す（誰だか分からない顧客が何千人も増えるのを防ぐ）。
 */
import type { GuestRecord } from "./guests";
import { createGuestIndex, type ExistingGuest } from "./match";
import {
	isEmptyValue,
	isSameValue,
	keepUnread,
	threeWay,
	withoutEdited,
	type FieldChanges,
	type FieldColumns,
	type FieldRules,
	type KeptField,
	type PreviousRow,
} from "./merge";
import type { ImportRow } from "./notes";
import { areSamePerson } from "./person";
import {
	followLeads,
	splitUsable,
	summarizePlan,
	toChangeAction,
	type ImportPlan,
	type PlanAction,
	type SkipReason,
	type UsableRow,
} from "./plan";
import type { TableCounts } from "./read";
import type { ImportedReservation, ReservationImportKind } from "./reservations";
import { nameKey, nfkc, shortHash } from "./text";

/**
 * いま台帳にある予約。取り込む期間のぶん全部（取り消し・退店も。消したものは除く）と、前の取り込みで作ったものを渡す。
 * 取り消した予約も渡すのは、移る前の古いファイルで生き返らせないため。
 */
export type ExistingReservation = ImportedReservation & {
	id: string;
	source: string;
	/** こちらの台帳の予約番号。書き出したファイルには、これが «予約番号» として入っている */
	code?: string | null;
	/** 結び付いている顧客 */
	guestId?: string | null;
};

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
	/** #2393 update の行番号 → 確認の時点で結び付いていた客。書き込むときに違っていれば、客を替えない */
	guestsBefore: Readonly<Record<number, string | null>>;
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
	sourceMedia: { how: "value" },
	billAmount: { how: "value" },
};

const COLUMNS: FieldColumns<ImportedReservation> = {
	durationMinutes: ["duration", "end_time"],
	status: ["status"],
	guestPhoneE164: ["phone", "phone2"],
	guestEmail: ["email"],
	tableIds: ["table"],
	billAmount: ["bill"],
};

function skipReason(record: ImportedReservation, input: ReservationPlanInput): SkipReason | null {
	if (input.kind === "past_reservations") return record.startMs > input.nowMs ? "not_past_yet" : null;
	if (record.startMs <= input.nowMs) return "already_past";
	return record.status === "cancelled" || record.status === "no_show" ? "cancelled" : null;
}

/** #2393 確認の画面を開いた後に店舗が変更した項目を、予約の変更から外す。卓は並びの違いだけなら同じとみなす */
export const withoutEditedReservation = (
	changes: Pick<FieldChanges<ImportedReservation>, "patch" | "before">,
	now: ImportedReservation,
) =>
	withoutEdited(RULES, changes, now, (field, a, b) =>
		field === "tableIds" ? isSameValue([...(a as string[])].sort(), [...(b as string[])].sort()) : isSameValue(a, b),
	);

const isGivenId = (key: string) => key.startsWith("id:");
const bothGiven = (a: unknown, b: unknown) => !isEmptyValue(a) && !isEmptyValue(b);

/** 電話があれば電話、無ければ名前がそのまま同じ */
const isSameGuest = (a: ImportedReservation, b: ImportedReservation) =>
	bothGiven(a.guestPhoneE164, b.guestPhoneE164)
		? a.guestPhoneE164 === b.guestPhoneE164
		: nameKey(a.guestName) !== "" && nameKey(a.guestName) === nameKey(b.guestName);
const isSameParty = (a: ImportedReservation, b: ImportedReservation) => a.startMs === b.startMs && isSameGuest(a, b);

const hasSamePersonName = (a: ImportedReservation, b: ImportedReservation) =>
	bothGiven(a.guestName, b.guestName) &&
	areSamePerson({ name: a.guestName, nameKana: a.guestNameKana }, { name: b.guestName, nameKana: b.guestNameKana });
/** 上げ直しで «同じ客» とみなせるか。«見本» を «見本 花子» に、電話の無い行に電話を、と直してくる */
const isSameGuestLoosely = (a: ImportedReservation, b: ImportedReservation) =>
	isSameGuest(a, b) ||
	(bothGiven(a.guestEmail, b.guestEmail) && a.guestEmail === b.guestEmail) ||
	(!bothGiven(a.guestPhoneE164, b.guestPhoneE164) && hasSamePersonName(a, b));
/** 日時も客も違う。番号だけが同じなら、番号は «1 から振った行番号» か、よその台帳の番号とたまたま重なったもの */
const isOtherReservation = (a: ImportedReservation, b: ImportedReservation) =>
	a.startMs !== b.startMs && !isSameGuestLoosely(a, b) && !hasSamePersonName(a, b);

type Group = UsableRow<ImportedReservation> & {
	mergedRowNos: number[];
	/** 取り消し済みの行。前の取り込みで入れた予約があれば取り消し、無ければ入れない */
	isCancelled: boolean;
};
type Previous = PreviousRow<ImportedReservation>;

/**
 * 前に上げたときのどの行かを、確かな順に探す。どの段も «こちらに 1 件・向こうに 1 件» のときだけ決める。
 *
 * 予約番号の無い表では、鍵が日時と客でできている。鍵だけで見ると、電話や時刻を 1 つ直しただけで
 * «新しい予約» になり、同じ客の席が 2 つ取られる。
 */
function matchPrevious(
	groups: readonly Group[],
	previous: readonly Previous[],
	input: Pick<ReservationPlanInput, "kind" | "nowMs">,
): ReadonlyMap<string, Previous> {
	const found = new Map<string, Previous>();
	const used = new Set<Previous>();
	const pass = (
		keyOf: (row: { rowNo: number; key: string; record: ImportedReservation }) => string,
		isSame: (group: Group, row: Previous) => boolean,
	) => {
		const index = new Map<string, Previous[]>();
		for (const row of previous) {
			if (used.has(row)) continue;
			const list = index.get(keyOf(row));
			if (list) list.push(row);
			else index.set(keyOf(row), [row]);
		}
		const pairs: [Group, Previous][] = [];
		const wanted = new Map<Previous, number>();
		for (const group of groups) {
			if (found.has(group.key)) continue;
			const candidates = (index.get(keyOf(group)) ?? []).filter((row) => isSame(group, row));
			for (const row of candidates) wanted.set(row, (wanted.get(row) ?? 0) + 1);
			if (candidates.length === 1) pairs.push([group, candidates[0]]);
		}
		for (const [group, row] of pairs) {
			if (wanted.get(row) !== 1) continue;
			found.set(group.key, row);
			used.add(row);
		}
	};
	const startOf = ({ record }: { record: ImportedReservation }) => String(record.startMs);
	/** 両方に予約番号があって違うなら、別の予約。日時まで同じときだけ «番号を振り直した» とみなす */
	const canBeSame = (group: Group, row: Previous) => !(isGivenId(group.key) && isGivenId(row.key));
	const hasOtherPhone = (a: ImportedReservation, b: ImportedReservation) =>
		bothGiven(a.guestPhoneE164, b.guestPhoneE164) && a.guestPhoneE164 !== b.guestPhoneE164;

	pass(
		({ key }) => key,
		({ record }, row) => !isOtherReservation(row.record, record),
	);
	pass(
		startOf,
		({ record }, row) => record.partySize === row.record.partySize && isSameGuestLoosely(row.record, record),
	);
	pass(startOf, ({ record }, row) => isSameGuestLoosely(row.record, record));
	// 電話の打ち間違いを直した
	pass(startOf, ({ record }, row) => hasSamePersonName(row.record, record));
	// 名前の打ち間違いを直した
	pass(
		({ rowNo, record }) => `${rowNo}|${record.startMs}`,
		(group, row) =>
			canBeSame(group, row) &&
			!hasOtherPhone(row.record, group.record) &&
			isEmptyValue(row.record.guestPhoneE164) === isEmptyValue(group.record.guestPhoneE164),
	);
	// 時刻を直した
	pass(
		({ record }) => record.serviceDate,
		(group, row) => canBeSame(group, row) && isSameGuestLoosely(row.record, group.record),
	);
	// 日付を直した。もう終わった予約を «日付を変えた» と読むと、常連の次の予約で前の予約を上書きする
	pass(
		({ rowNo }) => String(rowNo),
		(group, row) =>
			canBeSame(group, row) &&
			(input.kind === "past_reservations" || row.record.startMs > input.nowMs) &&
			isSameGuestLoosely(row.record, group.record),
	);
	return found;
}

/** 台帳の予約と見比べて、違っていた所。台帳は変えず、画面に «変えなかった所» として出す */
function differencesOf(current: ImportedReservation, incoming: ImportedReservation): KeptField[] {
	return (["startMs", "partySize", "guestName", "guestPhoneE164"] as const)
		.filter((field) => !isEmptyValue(incoming[field]) && !isSameValue(current[field], incoming[field]))
		.map((field) => ({ field, current: current[field], incoming: incoming[field] }));
}

const codeKey = (code: string) => nfkc(code).trim().toUpperCase();

export function planReservationImport(input: ReservationPlanInput): ReservationImportPlan {
	const { usable, skipped } = splitUsable(input.rows);
	const actions: PlanAction<ImportedReservation>[] = [...skipped];

	const byExternalId = new Map(
		input.existing.filter(({ source }) => source === "import").map((one) => [one.externalId, one]),
	);
	const byId = new Map(input.existing.map((one) => [one.id, one]));
	const byStart = new Map<number, ExistingReservation[]>();
	for (const one of input.existing) {
		const list = byStart.get(one.startMs);
		if (list) list.push(one);
		else byStart.set(one.startMs, [one]);
	}
	const byCode = new Map(input.existing.flatMap((one) => (one.code ? [[codeKey(one.code), one] as const] : [])));

	const groups = new Map<string, Group>();
	const reasons = new Map(usable.map(({ rowNo, record }) => [rowNo, skipReason(record, input)]));
	const liveKeys = new Set(usable.filter(({ rowNo }) => !reasons.get(rowNo)).map(({ key }) => key));
	for (const row of usable) {
		const reason = reasons.get(row.rowNo) ?? null;
		// 元の台帳で取り消された予約を «入れない» だけにすると、前に入れた席が空かない。
		// 同じ予約の生きている行もある（変更の前と後が並ぶ）なら、そちらを取る
		const isCancelled = reason === "cancelled" && !liveKeys.has(row.key) && !groups.has(row.key);
		if (reason && !isCancelled) {
			actions.push({ type: "skip", rowNo: row.rowNo, reason });
			continue;
		}
		const found = groups.get(row.key);
		// 予約番号が同じ行は、コースや卓ごとに行が分かれた 1 件の予約
		const isSplitRow = found && row.key.startsWith("id:") && isSameParty(found.record, row.record);
		const isRepeat = found && isSameValue({ ...found.record, staffNote: null }, { ...row.record, staffNote: null });
		if (found && (isSplitRow || isRepeat)) {
			if (!isRepeat) found.record = joinRows(found.record, row.record);
			found.notes = [...found.notes, ...row.notes];
			found.mergedRowNos.push(row.rowNo);
			actions.push({ type: "into_row", rowNo: row.rowNo, key: row.key, intoRowNo: found.rowNo });
			continue;
		}
		// 同じ人が同じ時刻に 2 つの予約を入れている（人数が違うなど）。どちらも残す
		let key = row.key;
		for (let n = 2; groups.has(key); n += 1) key = `${row.key}#${n}`;
		const externalId =
			key === row.key ? row.record.externalId : `${row.record.externalId}#${key.slice(row.key.length + 1)}`;
		groups.set(key, { ...row, key, record: { ...row.record, externalId }, mergedRowNos: [], isCancelled });
	}

	const guestIndex = createGuestIndex<GuestLink>();
	for (const guest of input.guests) guestIndex.add({ guestId: guest.id }, guest);
	const newGuests: GuestRecord[] = [];
	const guestLinks: Record<number, GuestLink> = {};
	const guestsBefore: Record<number, string | null> = {};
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

	/** もう台帳にあるか。元の台帳の番号 → こちらの予約番号 → 同じ日時の同じ客（取り込んだもの）の順に見る */
	const findInLedger = (record: ImportedReservation): ExistingReservation | undefined => {
		const byNumber = byExternalId.get(record.externalId);
		if (byNumber && !claimed.has(byNumber.id) && !isOtherReservation(byNumber, record)) return byNumber;
		const own = byCode.get(codeKey(record.externalId));
		if (
			own &&
			!claimed.has(own.id) &&
			(isSameGuestLoosely(own, record) || (own.startMs === record.startMs && own.partySize === record.partySize))
		)
			return own;
		return (byStart.get(record.startMs) ?? []).find(
			(one) =>
				one.source === "import" &&
				!claimed.has(one.id) &&
				one.partySize === record.partySize &&
				isSameGuest(one, record),
		);
	};

	const previousOf = matchPrevious([...groups.values()], input.previous ?? [], input);
	const claimed = new Set([...previousOf.values()].map(({ targetId }) => targetId));
	const usedExternalIds = new Set(byExternalId.keys());
	for (const { rowNo, key, notes, mergedRowNos, isCancelled, ...group } of groups.values()) {
		const before = previousOf.get(key);
		const record = before ? keepUnread(group.record, before.record, notes, COLUMNS) : group.record;
		const row = { rowNo, key, record };
		if (before) {
			const current = byId.get(before.targetId);
			if (!current) actions.push({ type: "skip", rowNo, reason: "removed_by_store" });
			else {
				const changes = threeWay(RULES, before.record, current, record);
				// 日時や電話を直すと、それで作った印も変わる。古い印を残すと、あとで元の日時に入った別の予約とぶつかる
				if (
					current.source === "import" &&
					current.externalId === before.record.externalId &&
					!usedExternalIds.has(record.externalId)
				) {
					usedExternalIds.add(record.externalId);
					changes.patch.externalId = record.externalId;
					changes.before.externalId = current.externalId;
				}
				const action = toChangeAction(row, current.id, changes);
				actions.push(action);
				if (action.type === "update" && ("guestPhoneE164" in action.patch || "guestEmail" in action.patch)) {
					guestLinks[rowNo] = linkGuest(record);
					guestsBefore[rowNo] = current.guestId ?? null;
				}
			}
			continue;
		}
		if (isCancelled) {
			actions.push({ type: "skip", rowNo, reason: "cancelled" });
			continue;
		}
		// 控えの無い上げ直し（控えが消えた・こちらの書き出しを戻した）。どちらが新しいか分からないので、台帳を変えない
		const inLedger = findInLedger(record);
		if (inLedger) {
			claimed.add(inLedger.id);
			actions.push({ type: "unchanged", ...row, targetId: inLedger.id, kept: differencesOf(inLedger, record) });
			continue;
		}
		if ((byStart.get(record.startMs) ?? []).some((one) => one.source !== "import" && isSameParty(one, record))) {
			actions.push({ type: "skip", rowNo, reason: "already_in_ledger" });
			continue;
		}
		// 番号が «行番号» の表では、前のファイルの別の予約と番号が重なる。external_id は店の中で 1 つだけ
		let { externalId } = record;
		if (usedExternalIds.has(externalId))
			externalId = `${externalId}#${shortHash(`${record.startMs}|${nameKey(record.guestName)}`)}`;
		for (let n = 2; usedExternalIds.has(externalId); n += 1) externalId = `${record.externalId}#${n}`;
		usedExternalIds.add(externalId);
		guestLinks[rowNo] = linkGuest(record);
		actions.push({ type: "create", rowNo, key, record: { ...record, externalId }, mergedRowNos });
	}
	const settled = followLeads(actions);
	// 日が過ぎて飛ばした行も «ファイルに無い» とは言わない
	const keysInFile = new Set(input.rows.map(({ key }) => key));
	return {
		actions: settled,
		summary: summarizePlan(settled, input.counts),
		missingTargetIds: (input.previous ?? [])
			.filter(({ key, targetId }) => !keysInFile.has(key) && !claimed.has(targetId) && byId.has(targetId))
			.map(({ targetId }) => targetId),
		guestLinks,
		guestsBefore,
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
