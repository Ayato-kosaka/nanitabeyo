/**
 * #2194 取り込みの計画。流す前に «新しく足す・足し込む・飛ばす» を行ごとに決め、数を元の行数と突き合わせる。
 *
 * 【設計】
 * - **全部の行に、行き先が必ず 1 つ付く。** 足した数が元の行数と合わない計画は作れない（isBalanced）。
 * - 計画は値だけの入れ物で、そのまま保存して後から流せる。流す側（API）は action を上から順に書くだけ。
 *   画面を閉じても、途中で落ちても、続きから流せる。
 * - 店が決めるまで流せないもの（ask）を、こちらの都合でどちらかに決めない。
 */
import { PREVIOUS_LEDGER, type GuestRecord, type ImportedGuest } from "./guests";
import { createGuestIndex, type AskReason, type ExistingGuest } from "./match";
import {
	isEmptyValue,
	isSameValue,
	keepUnread,
	threeWay,
	type FieldChanges,
	type FieldColumns,
	type FieldRules,
	type KeptField,
	type PreviousRow,
} from "./merge";
import type { ImportRow, RowNote } from "./notes";
import { areSamePerson } from "./person";
import type { TableCounts } from "./read";
import { nameKey, shortHash, truncate } from "./text";

export type SkipReason =
	/** 店が «入れない» を選んだ */
	| "by_store"
	/** 直していない «入れられない» 行 */
	| "blocked"
	/** 区分の見出しの行 */
	| "heading"
	/** ひな形に書いてある見本の行 */
	| "example"
	/** 前に取り込んだあと、店が消した */
	| "removed_by_store"
	/** この先の予約の取り込みで、もう終わっている予約 */
	| "already_past"
	/** 過去の予約の取り込みで、まだ来ていない予約 */
	| "not_past_yet"
	/** 取り消し済みの、この先の予約 */
	| "cancelled"
	/** 同じ予約が、もう台帳にある */
	| "already_in_ledger"
	/** 別の行と食い違う営業時間 */
	| "conflicts_with_row"
	/** 店舗が確認の画面で選ぶまで登録しない料理。ほかの行は登録する（planMenus.ts の MenuCheck） */
	| "needs_choice";

export type PlanAction<R> =
	| { type: "create"; rowNo: number; key: string; record: R; mergedRowNos: readonly number[] }
	| ({ type: "update"; rowNo: number; key: string; targetId: string; record: R } & FieldChanges<R>)
	| { type: "unchanged"; rowNo: number; key: string; targetId: string; record: R; kept: readonly KeptField[] }
	/** 同じファイルの中の、前の行と 1 つにまとめた */
	| { type: "into_row"; rowNo: number; key: string; intoRowNo: number }
	| { type: "skip"; rowNo: number; reason: SkipReason }
	| { type: "ask"; rowNo: number; reason: AskReason; candidates: readonly AskCandidate[] };

/** 選ぶ相手。いまいる客か、同じファイルの別の行 */
export type AskCandidate = { guestId: string } | { rowNo: number };

export type PlanSummary = {
	/** ファイル全体の行数（見出し・空行も含む） */
	fileRows: number;
	/** そのうち、中身の行 */
	dataRows: number;
	create: number;
	/** 足し込む = いまいる客・前の行と 1 つにした行。下の 3 つの和 */
	merge: number;
	updated: number;
	unchanged: number;
	intoRow: number;
	skip: number;
	skippedBy: Readonly<Partial<Record<SkipReason, number>>>;
	/** 店がまだ選んでいない行。0 になるまで流せない */
	ask: number;
	/** 店が手で直していたので、ファイルの値にしなかった項目の数 */
	keptFields: number;
	/** create + merge + skip + ask = dataRows で、ファイルの行数とも合っている */
	isBalanced: boolean;
	isReady: boolean;
};

export type ImportPlan<R> = {
	/** 行番号の順 */
	actions: readonly PlanAction<R>[];
	summary: PlanSummary;
	/** 前のファイルにあって、今度のファイルに無いもの。**消さない。** 数を見せるだけ */
	missingTargetIds: readonly string[];
};

export function summarizePlan<R>(actions: readonly PlanAction<R>[], counts: TableCounts): PlanSummary {
	const of = (type: PlanAction<R>["type"]) => actions.filter((action) => action.type === type).length;
	const skippedBy: Partial<Record<SkipReason, number>> = {};
	let keptFields = 0;
	for (const action of actions) {
		if (action.type === "skip") skippedBy[action.reason] = (skippedBy[action.reason] ?? 0) + 1;
		if (action.type === "update" || action.type === "unchanged") keptFields += action.kept.length;
	}
	const [create, updated, unchanged, intoRow, skip, ask] = [
		of("create"),
		of("update"),
		of("unchanged"),
		of("into_row"),
		of("skip"),
		of("ask"),
	];
	const merge = updated + unchanged + intoRow;
	const { total, data, header, before, blank, footer, repeatedHeader } = counts;
	const isBalanced =
		create + merge + skip + ask === data && data + header + before + blank + footer + repeatedHeader === total;
	return {
		fileRows: total,
		dataRows: data,
		create,
		merge,
		updated,
		unchanged,
		intoRow,
		skip,
		skippedBy,
		ask,
		keptFields,
		isBalanced,
		// 全部の行が «入れられない» なら、始めても何も起きない
		isReady: isBalanced && ask === 0 && (skippedBy.blocked ?? 0) < data,
	};
}

export const byRowNo = <T extends { rowNo: number }>(a: T, b: T) => a.rowNo - b.rowNo;

/** まとめ先の行が飛ばされたら、まとめた行も一緒に飛ばす。«足し込んだ» と数えて消えてしまわないように */
export function followLeads<R>(actions: readonly PlanAction<R>[]): PlanAction<R>[] {
	const skipped = new Map<number, SkipReason>();
	for (const action of actions) if (action.type === "skip") skipped.set(action.rowNo, action.reason);
	return actions
		.map((action): PlanAction<R> => {
			const reason = action.type === "into_row" ? skipped.get(action.intoRowNo) : undefined;
			return reason ? { type: "skip", rowNo: action.rowNo, reason } : action;
		})
		.sort(byRowNo);
}

/**
 * 流し終えたあとに残す控え（booking.import_rows）。次に同じファイルを上げたときの planXxxImport と、
 * 取り消し（revert.ts）が読む。`createdIds` は、create の行番号 → 作った行の ID。
 */
export function toPreviousRows<R>(
	actions: readonly PlanAction<R>[],
	createdIds: Readonly<Record<number, string | undefined>>,
): PreviousRow<R>[] {
	return actions.flatMap((action): PreviousRow<R>[] => {
		if (action.type !== "create" && action.type !== "update" && action.type !== "unchanged") return [];
		const targetId = action.type === "create" ? createdIds[action.rowNo] : action.targetId;
		return targetId ? [{ rowNo: action.rowNo, key: action.key, targetId, record: action.record }] : [];
	});
}

export type UsableRow<R> = { rowNo: number; key: string; record: R; notes: readonly RowNote[] };

/** 飛ばす行と、使える行に分ける */
export function splitUsable<R>(rows: readonly ImportRow<R>[]): {
	usable: UsableRow<R>[];
	skipped: PlanAction<R>[];
} {
	const usable: UsableRow<R>[] = [];
	const skipped: PlanAction<R>[] = [];
	for (const { rowNo, key, record, skipReason, notes } of rows) {
		if (skipReason !== null) skipped.push({ type: "skip", rowNo, reason: skipReason });
		else if (record === null) skipped.push({ type: "skip", rowNo, reason: "blocked" });
		else usable.push({ rowNo, key, record, notes });
	}
	return { usable, skipped };
}

export function toChangeAction<R>(
	row: { rowNo: number; key: string; record: R },
	targetId: string,
	changes: FieldChanges<R>,
): PlanAction<R> {
	return Object.keys(changes.patch).length > 0
		? { type: "update", ...row, targetId, ...changes }
		: { type: "unchanged", ...row, targetId, kept: changes.kept };
}

// ---------------------------------------------------------------------------
// 客
// ---------------------------------------------------------------------------

/** 電話が同じで名前が違うときの、店の答え */
export type GuestChoice = "separate" | "skip" | AskCandidate;

export type GuestPlanInput = {
	counts: TableCounts;
	rows: readonly ImportRow<ImportedGuest>[];
	/**
	 * いまいる客。全員でなくてよい: lookupKeys で挙げた電話・メール・名前のどれかを持つ客と、
	 * 前の取り込みで作った客（previous の targetId）を渡す
	 */
	existing: readonly ExistingGuest[];
	/** 同じファイルを前に上げたときの控え */
	previous?: readonly PreviousRow<ImportedGuest>[];
	choices?: Readonly<Record<number, GuestChoice | undefined>>;
	/** まだ答えていない行をまとめて決める（«全部 別の人にする»） */
	answerForRest?: "separate" | "skip" | null;
};

/** いまいる客を DB から引くための鍵 */
export function lookupKeys(rows: readonly ImportRow<ImportedGuest>[]): {
	phones: readonly string[];
	emails: readonly string[];
	names: readonly string[];
} {
	const phones = new Set<string>();
	const emails = new Set<string>();
	const names = new Set<string>();
	for (const { record } of rows) {
		if (!record) continue;
		if (record.phoneE164) phones.add(record.phoneE164);
		if (record.email) emails.add(record.email);
		if (record.birthday) names.add(record.name);
	}
	return { phones: [...phones], emails: [...emails], names: [...names] };
}

const GUEST_RULES: FieldRules<ImportedGuest> = {
	name: { how: "value" },
	nameKana: { how: "value" },
	company: { how: "value" },
	phoneE164: { how: "value" },
	email: { how: "value" },
	birthday: { how: "value" },
	allergies: { how: "list" },
	preferences: { how: "value" },
	note: { how: "text" },
	tags: { how: "list" },
	isVip: { how: "value" },
	isBlocked: { how: "value" },
	marketingOptIn: { how: "value" },
	importedVisitCount: { how: "sum" },
	firstVisitOn: { how: "value" },
	lastVisitOn: { how: "value" },
};
const GUEST_COLUMNS: FieldColumns<ImportedGuest> = {
	phoneE164: ["phone", "phone2"],
	email: ["email"],
	birthday: ["birthday"],
	isVip: ["is_vip"],
	importedVisitCount: ["visit_count"],
	firstVisitOn: ["first_visit_on"],
	lastVisitOn: ["last_visit_on"],
};
const NOTE_LIMIT = 4000;

const union = (a: readonly string[], b: readonly string[]) => {
	const added = b.filter((item) => !a.includes(item));
	return added.length === 0 ? a : [...a, ...added];
};
const earlier = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a < b ? a : b);
const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b);
const isFullerName = (short: string, long: string) =>
	nameKey(long).length > nameKey(short).length && nameKey(long).startsWith(nameKey(short));
const hasKanji = (text: string) => /[\u3400-\u9fff\uf900-\ufaff]/.test(text);
/** 名字だけの記録に姓名が、かなだけの記録に漢字が来た。書き足してよい */
const isBetterName = (current: string, incoming: string) =>
	isFullerName(current, incoming) || (!hasKanji(current) && !/[a-z]/i.test(current) && hasKanji(incoming));

/** 断ったあとの同意か。断る前の古い «同意した日» で、断った客へ広告を送り始めない */
const isNewConsent = (
	{ marketingRefusedOn }: Pick<ExistingGuest, "marketingRefusedOn">,
	{ marketingOptIn, marketingAgreedOn }: ImportedGuest,
) => marketingOptIn && (!marketingRefusedOn || (marketingAgreedOn !== null && marketingAgreedOn > marketingRefusedOn));

/**
 * もう一度上げた行。**断った印だけは、項目ごとの突き合わせに任せない。** 断りは «同意» の欄ではなく
 * 別の欄に来るので、同意の欄だけを比べると «変化なし» になり、断った客へ送り続ける
 */
function changeAgain(base: ImportedGuest, current: ExistingGuest, next: ImportedGuest): FieldChanges<ImportedGuest> {
	const changes = threeWay(GUEST_RULES, base, { ...base, ...current }, next);
	const { marketingOptIn: _patched, ...patch } = changes.patch;
	const { marketingOptIn: _was, ...before } = changes.before;
	const isRefusedNow = next.marketingOptOut && !base.marketingOptOut;
	const wants = isRefusedNow
		? false
		: _patched === true
			? isNewConsent(current, next)
			: (_patched ?? current.marketingOptIn);
	if (wants === current.marketingOptIn) return { ...changes, patch, before };
	return {
		patch: { ...patch, marketingOptIn: wants },
		before: { ...before, marketingOptIn: current.marketingOptIn },
		kept: changes.kept.filter(({ field }) => field !== "marketingOptIn"),
	};
}

/**
 * いる客へ足し込む。**空いている所だけを埋め、店が入れた値は上書きしない。**
 * 違う値は kept で返し、画面で «変えなかった所» として見せる。
 */
export function fillGuest(
	current: GuestRecord & Pick<ExistingGuest, "marketingRefusedOn">,
	incoming: ImportedGuest,
): FieldChanges<ImportedGuest> {
	const next: GuestRecord = { ...current };
	const kept: KeptField[] = [];
	for (const field of ["nameKana", "company", "phoneE164", "email", "birthday", "preferences"] as const) {
		if (isEmptyValue(incoming[field]) || isSameValue(incoming[field], current[field])) continue;
		if (isEmptyValue(current[field])) next[field] = incoming[field];
		else kept.push({ field, current: current[field], incoming: incoming[field] });
	}
	if (isBetterName(current.name, incoming.name)) next.name = incoming.name;
	else if (nameKey(current.name) !== nameKey(incoming.name) && !isBetterName(incoming.name, current.name))
		kept.push({ field: "name", current: current.name, incoming: incoming.name });
	next.allergies = union(current.allergies, incoming.allergies);
	next.tags = union(current.tags, incoming.tags);
	next.isVip = current.isVip || incoming.isVip;
	next.isBlocked = current.isBlocked || incoming.isBlocked;
	next.marketingOptIn = !incoming.marketingOptOut && (current.marketingOptIn || isNewConsent(current, incoming));
	// 足し算にすると、控えの無い古い取り込みと重なったときに回数が倍になる
	next.importedVisitCount = Math.max(current.importedVisitCount, incoming.importedVisitCount);
	next.firstVisitOn = earlier(current.firstVisitOn, incoming.firstVisitOn);
	next.lastVisitOn = later(current.lastVisitOn, incoming.lastVisitOn);
	const lines = (incoming.note ?? "").split("\n").filter((line) => !(current.note ?? "").includes(line));
	if (lines.length > 0) {
		const joined = [current.note, ...lines].filter(Boolean).join("\n");
		if (truncate(joined, NOTE_LIMIT) === joined) next.note = joined;
		else kept.push({ field: "note", current: current.note, incoming: lines.join("\n") });
	}
	const patch: Partial<ImportedGuest> = {};
	const before: Partial<ImportedGuest> = {};
	for (const field of Object.keys(GUEST_RULES) as (keyof GuestRecord)[]) {
		if (isSameValue(next[field], current[field])) continue;
		Object.assign(patch, { [field]: next[field] });
		Object.assign(before, { [field]: current[field] });
	}
	return { patch, before, kept };
}

/** 書き出しの «来店回数» には、こちらの台帳で数えた分も入っている。取り込んだ回数へ足すと倍になる */
function withoutCounts(record: ImportedGuest, own: GuestRecord): ImportedGuest {
	const { importedVisitCount, firstVisitOn, lastVisitOn } = own;
	const note = (record.note ?? "")
		.split("\n")
		.filter((line) => !line.startsWith(PREVIOUS_LEDGER))
		.join("\n");
	return { ...record, importedVisitCount, firstVisitOn, lastVisitOn, note: note || null };
}

/** 元の台帳の同じ記録か。書き出しを 2 回つなげたファイル・予約ごとに客を並べたファイルで重なる */
const isSameRecord = (a: ImportedGuest, b: ImportedGuest) =>
	a.externalId === null && b.externalId === null ? isSameValue(a, b) : a.externalId === b.externalId;

/** 同じファイルの 2 行を 1 人にまとめる。入り切らない値はメモへ移す */
export function mergeRows(first: ImportedGuest, second: ImportedGuest): ImportedGuest {
	const { patch, kept } = fillGuest(first, second);
	const labels: Readonly<Record<string, string>> = {
		name: "名前",
		nameKana: "読み",
		phoneE164: "電話",
		email: "メール",
		birthday: "誕生日",
		company: "会社",
		preferences: "好み",
	};
	const lines = kept
		.filter(({ field }) => labels[field])
		.map(({ field, incoming }) => `${labels[field]}（別の行）: ${String(incoming).replace(/^\+81/, "0")}`);
	const merged = { ...first, ...patch };
	return {
		...merged,
		externalId: first.externalId ?? second.externalId,
		note: truncate([merged.note, ...lines].filter(Boolean).join("\n"), NOTE_LIMIT) || null,
		// 元の台帳で 2 人に分かれていた回数は、足して 1 人分になる。同じ記録が 2 回出てきただけなら足さない
		importedVisitCount: isSameRecord(first, second)
			? Math.max(first.importedVisitCount, second.importedVisitCount)
			: first.importedVisitCount + second.importedVisitCount,
		marketingOptOut: first.marketingOptOut || second.marketingOptOut,
		marketingOptIn:
			!first.marketingOptOut && !second.marketingOptOut && (first.marketingOptIn || second.marketingOptIn),
		marketingAgreedOn: later(first.marketingAgreedOn, second.marketingAgreedOn),
	};
}

type Group = UsableRow<ImportedGuest> & { mergedRowNos: number[] };

/**
 * 前に上げたときのどの行かを探す。
 * 直して上げ直すのは «電話が壊れていた行» なので、電話で作った鍵だけでは同じ行だと分からない。
 */
function matchPrevious(
	groups: readonly Group[],
	previous: readonly PreviousRow<ImportedGuest>[],
): ReadonlyMap<number, PreviousRow<ImportedGuest>> {
	const found = new Map<number, PreviousRow<ImportedGuest>>();
	const used = new Set<PreviousRow<ImportedGuest>>();
	const pass = (candidatesOf: (group: Group) => readonly PreviousRow<ImportedGuest>[]) => {
		for (const group of groups) {
			if (found.has(group.rowNo)) continue;
			const candidates = candidatesOf(group).filter((row) => !used.has(row));
			if (candidates.length !== 1) continue;
			found.set(group.rowNo, candidates[0]);
			used.add(candidates[0]);
		}
	};
	const indexBy = (keyOf: (row: PreviousRow<ImportedGuest>) => string | null) => {
		const index = new Map<string, PreviousRow<ImportedGuest>[]>();
		for (const row of previous) {
			const key = keyOf(row);
			if (!key) continue;
			const list = index.get(key);
			if (list) list.push(row);
			else index.set(key, [row]);
		}
		return index;
	};
	const byKey = indexBy((row) => row.key);
	const byPhone = indexBy((row) => row.record.phoneE164);
	const byRow = indexBy((row) => `${row.rowNo}|${nameKey(row.record.name)}`);
	const byName = indexBy((row) => nameKey(row.record.name));
	// 顧客番号のつもりの列が、ただの行番号（1, 2, 3 …）のことがある。1 行足して振り直した表で番号だけを
	// 信じると、別の客の名前と電話で上書きする。名前も電話も違う・その名前の行がほかにあるなら、番号では決めない
	const isRenumbered = (row: PreviousRow<ImportedGuest>, { record }: Group) => {
		if (areSamePerson(row.record, record)) return false;
		const [was, now] = [row.record.phoneE164, record.phoneE164];
		return (was !== null && now !== null && was !== now) || byName.has(nameKey(record.name));
	};
	pass((group) => (byKey.get(group.key) ?? []).filter((row) => !isRenumbered(row, group)).slice(0, 1));
	pass((group) =>
		(byPhone.get(group.record.phoneE164 ?? "") ?? []).filter((row) => areSamePerson(row.record, group.record)),
	);
	pass((group) => byRow.get(`${group.rowNo}|${nameKey(group.record.name)}`) ?? []);
	const names = new Map<string, number>();
	for (const group of groups) names.set(nameKey(group.record.name), (names.get(nameKey(group.record.name)) ?? 0) + 1);
	// 名前だけで決めるのは、両方のファイルに 1 人ずつしかいないときに限る
	pass((group) =>
		names.get(nameKey(group.record.name)) === 1 && (byName.get(nameKey(group.record.name)) ?? []).length === 1
			? (byName.get(nameKey(group.record.name)) ?? [])
			: [],
	);
	return found;
}

export function planGuestImport(input: GuestPlanInput): ImportPlan<ImportedGuest> {
	const { usable, skipped } = splitUsable(input.rows);
	const actions: PlanAction<ImportedGuest>[] = [...skipped];

	const existingIndex = createGuestIndex<string>();
	const existing = new Map(input.existing.map((guest) => [guest.id, guest]));
	for (const guest of input.existing) existingIndex.add(guest.id, guest);

	// 1. 同じファイルの中の重なりをまとめる
	const groups: Group[] = [];
	const groupOfRow = new Map<number, Group>();
	/** 店の答え。相手がもういない答え（その行を後から飛ばした・客を消した）は、聞き直す */
	const choiceOf = (rowNo: number): GuestChoice | null => {
		const choice = input.choices?.[rowNo] ?? null;
		if (choice === null || typeof choice === "string") return choice;
		return ("rowNo" in choice ? groupOfRow.has(choice.rowNo) : existing.has(choice.guestId)) ? choice : null;
	};
	const fileIndex = createGuestIndex<number>();
	const groupOfNumber = new Map<string, Group>();
	const usedKeys = new Set<string>();
	const pending: { row: UsableRow<ImportedGuest>; reason: AskReason; candidates: number[] }[] = [];
	const open = (row: UsableRow<ImportedGuest>) => {
		// 同じ番号に別の人がいる表（家族で 1 つの会員番号）。鍵まで同じだと、上げ直したときに取り違える
		const key = usedKeys.has(row.key) ? `${row.key}|${shortHash(nameKey(row.record.name))}` : row.key;
		usedKeys.add(key);
		const group: Group = { ...row, key, mergedRowNos: [] };
		if (row.record.externalId && !groupOfNumber.has(row.record.externalId))
			groupOfNumber.set(row.record.externalId, group);
		groups.push(group);
		groupOfRow.set(row.rowNo, group);
		fileIndex.add(row.rowNo, row.record);
	};
	const join = (row: UsableRow<ImportedGuest>, group: Group) => {
		group.record = mergeRows(group.record, row.record);
		group.notes = [...group.notes, ...row.notes];
		group.mergedRowNos.push(row.rowNo);
		groupOfRow.set(row.rowNo, group);
		// 2 行目にだけあった電話・メールでも、この先の行が見つかるようにする
		fileIndex.add(group.rowNo, row.record);
		fileIndex.add(group.rowNo, group.record);
		actions.push({ type: "into_row", rowNo: row.rowNo, key: row.key, intoRowNo: group.rowNo });
	};
	for (const row of usable) {
		const choice = choiceOf(row.rowNo);
		if (choice === "skip") {
			actions.push({ type: "skip", rowNo: row.rowNo, reason: "by_store" });
			continue;
		}
		if (choice !== null && typeof choice === "object" && "rowNo" in choice) {
			const target = groupOfRow.get(choice.rowNo);
			if (target) {
				join(row, target);
				continue;
			}
		}
		// 番号が同じで名前も合えば、電話が無くても同じ客
		const sameNumber = groupOfNumber.get(row.record.externalId ?? "");
		if (sameNumber && choice === null && areSamePerson(sameNumber.record, row.record)) {
			join(row, sameNumber);
			continue;
		}
		const match = fileIndex.find(row.record);
		if (match.type === "same") {
			const target = groupOfRow.get(match.id);
			if (target && choice === null) {
				join(row, target);
				continue;
			}
		}
		if (match.type === "ask" && choice === null)
			pending.push({ row, reason: match.reason, candidates: [...new Set(match.candidates)] });
		open(row);
	}

	// 2. 前の取り込み → いまいる客、の順に行き先を決める
	const previous = matchPrevious(groups, input.previous ?? []);
	const asksInFile = new Map(pending.map(({ row, ...ask }) => [row.rowNo, ask]));
	const claimed = new Set<string>();
	const change = (
		row: { rowNo: number; key: string; record: ImportedGuest },
		id: string,
		changes: FieldChanges<ImportedGuest>,
	) => {
		actions.push(toChangeAction(row, id, changes));
		// 同じ客へ 2 つの行が足し込むとき、2 つめは «1 つめを書いたあと» の姿と比べる
		const current = existing.get(id);
		if (!current) return;
		const next = { ...current, ...changes.patch, id };
		existing.set(id, next);
		existingIndex.add(id, next);
	};
	for (const group of groups) {
		const { rowNo, key, record, notes, mergedRowNos } = group;
		const row = { rowNo, key, record };
		const before = previous.get(rowNo);
		if (before) {
			claimed.add(before.targetId);
			const current = existing.get(before.targetId);
			if (!current) actions.push({ type: "skip", rowNo, reason: "removed_by_store" });
			else {
				const next = keepUnread(record, before.record, notes, GUEST_COLUMNS);
				change({ ...row, record: next }, before.targetId, changeAgain(before.record, current, next));
			}
			continue;
		}
		const choice = choiceOf(rowNo);
		if (choice !== null && typeof choice === "object" && "guestId" in choice) {
			change(row, choice.guestId, fillGuest(existing.get(choice.guestId) as ExistingGuest, record));
			continue;
		}
		const isSeparate = choice === "separate";
		// こちらの書き出しをそのまま戻したファイル。電話の無い客も、番号で同じ人だと分かる
		const own = record.externalId === null ? undefined : existing.get(record.externalId);
		if (own && !isSeparate) {
			change(row, own.id, fillGuest(own, withoutCounts(record, own)));
			continue;
		}
		const match = existingIndex.find(record);
		const inFile = asksInFile.get(rowNo);
		if (match.type === "same" && !isSeparate) {
			change(row, match.id, fillGuest(existing.get(match.id) as ExistingGuest, record));
			continue;
		}
		if (!isSeparate && (match.type === "ask" || inFile)) {
			if (input.answerForRest === "skip") {
				actions.push({ type: "skip", rowNo, reason: "by_store" });
				continue;
			}
			if (input.answerForRest !== "separate") {
				const candidates: AskCandidate[] = [
					...(match.type === "ask" ? match.candidates.map((guestId) => ({ guestId })) : []),
					...(inFile?.candidates ?? []).map((candidate) => ({ rowNo: candidate })),
				];
				const reason = match.type === "ask" ? match.reason : (inFile as { reason: AskReason }).reason;
				actions.push({ type: "ask", rowNo, reason, candidates });
				continue;
			}
		}
		actions.push({ type: "create", ...row, mergedRowNos });
	}
	const settled = followLeads(actions);
	return {
		actions: settled,
		summary: summarizePlan(settled, input.counts),
		missingTargetIds: [...new Set((input.previous ?? []).map(({ targetId }) => targetId))].filter(
			(id) => !claimed.has(id) && existing.has(id),
		),
	};
}
