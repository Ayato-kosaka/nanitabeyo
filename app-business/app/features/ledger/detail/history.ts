import type { ReservationHistoryItem } from "@shared/contracts/booking";
import { readMerged } from "@shared/domain/ledger/merged";
import type { CourseLine, FieldChange, LedgerEvent, LedgerState, SeatAssignment } from "@shared/domain/ledger/types";
import { toServiceTime } from "@shared/domain/serviceDate";
import { formatPhone } from "../../../lib/phone";
import type { Locale } from "../../../lib/i18n";
import { formatMoment, formatTime } from "../../../lib/time";
import { tableNames } from "../tableSet";
import type { detailMessages } from "./messages";

type Label = Extract<keyof (typeof detailMessages)["ja"], `field${string}`>;
export type HistoryLine = { label: Label; from: string; to: string };
export type HistoryEntry = Pick<
	ReservationHistoryItem,
	"batchId" | "actor" | "occurredMs" | "recordedMs" | "deviceName"
> & {
	events: readonly LedgerEvent[];
	lines: readonly HistoryLine[];
};

const isSame = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** 1 回の操作（同じ batchId）を 1 つにまとめる。項目ごとに 1 行ずつ出すと、何をしたのか読めない */
export function entriesOf(
	items: readonly ReservationHistoryItem[],
	state: LedgerState,
	locale: Locale = "ja",
): HistoryEntry[] {
	const groups = new Map<string, ReservationHistoryItem[]>();
	for (const item of items) groups.set(item.batchId, [...(groups.get(item.batchId) ?? []), item]);
	const entries = [...groups.values()].map((group) => {
		const [first] = group as [ReservationHistoryItem];
		return {
			batchId: first.batchId,
			actor: first.actor,
			occurredMs: first.occurredMs,
			recordedMs: first.recordedMs,
			deviceName: first.deviceName,
			events: group,
			lines: linesOf(Object.assign({}, ...group.map((item) => item.changes)), state, locale),
		};
	});
	// 顧客情報との紐付けなど、表示する項目の無い自動処理は «だれが何を変えたか» の答えにならない
	return entries.filter(
		({ actor, events, lines }) =>
			actor.kind !== "system" || lines.length > 0 || events.some((event) => event.kind !== "changed"),
	);
}

/** 人が読む項目だけを、読む順に。時計の記録（着席の時刻など）は «着席» の時刻で分かる */
export function linesOf(
	changes: Readonly<Record<string, FieldChange>>,
	state: LedgerState,
	locale: Locale = "ja",
): HistoryLine[] {
	const shop = { timeZone: state.timeZone, dayEndHour: state.settings.dayEndHour };
	const dateOf = (value: unknown) => toServiceTime(new Date(Number(value)), shop.timeZone, shop.dayEndHour).serviceDate;
	const isMoved =
		changes.startMs?.from && changes.startMs.to && dateOf(changes.startMs.from) !== dateOf(changes.startMs.to);
	const time = (value: unknown) =>
		typeof value === "number" ? formatTime(value, state.timeZone, state.settings.dayEndHour) : "";
	const text = (value: unknown) => (value === null || value === undefined ? "" : String(value));
	const words = (value: unknown) => (Array.isArray(value) ? value.join("・") : text(value));
	const show: Record<string, [Label, (value: unknown) => string]> = {
		// 別の日へ移したときは、日も出す。時刻だけだと «17:00 → 17:00» で何も変わらなく見える
		startMs: [
			"fieldStart",
			(value) => (isMoved && value ? formatMoment(Number(value), "", shop, locale) : time(value)),
		],
		endMs: ["fieldEnd", time],
		partySize: ["fieldParty", text],
		childCount: ["fieldChildren", text],
		seats: [
			"fieldTables",
			(value) =>
				tableNames(
					state,
					((value as SeatAssignment[] | null) ?? []).map((seat) => seat.tableId),
				),
		],
		courseLines: [
			"fieldCourses",
			(value) => ((value as CourseLine[] | null) ?? []).map((line) => `${line.name} ${line.quantity}`).join("・"),
		],
		guestName: ["fieldName", text],
		guestPhoneE164: ["fieldPhone", (value) => (value ? formatPhone(String(value)) : "")],
		guestEmail: ["fieldEmail", text],
		allergies: ["fieldAllergy", words],
		guestRequest: ["fieldRequest", text],
		occasion: ["fieldOccasion", text],
		staffNote: ["fieldNote", text],
		tags: ["fieldTags", words],
		seatTypeId: ["fieldSeatType", (value) => state.seatTypes.find((type) => type.id === value)?.name ?? ""],
		lateMinutes: ["fieldLate", (value) => (value ? `${text(value)}${locale === "en" ? " min" : "分"}` : "")],
		billAmount: ["fieldBill", text],
		// 統合の記録（残した予約の ID と番号）は、予約の詳細の上部に文で表示している
		cancelReason: ["fieldReason", (value) => (readMerged(text(value)) ? "" : text(value))],
		overrideReason: ["fieldReason", text],
	};
	const start = changes.startMs;
	const end = changes.endMs;
	// 時刻をずらせば終わりも同じだけずれる。同じ話を 2 行にしない
	const isShift =
		start && end && Number(start.to) - Number(start.from) === Number(end.to) - Number(end.from) ? "endMs" : null;
	return Object.entries(show).flatMap(([field, [label, format]]) => {
		const change = changes[field];
		if (!change || field === isShift || isSame(change.from, change.to)) return [];
		const from = format(change.from);
		const to = format(change.to);
		return from === to ? [] : [{ label, from, to }];
	});
}

/**
 * 戻せる操作か。予約を入れた操作は «取り消す»、戻した操作はもう一度同じことをすればよい。
 * 自動で動かされた分は戻させない。1 回の操作は丸ごと戻るので、押し出した側の予約まで消えてしまう
 */
export const canUndo = (entry: HistoryEntry) =>
	!["guest", "media", "auto_assign", "system"].includes(entry.actor.kind) &&
	!entry.events.some((event) => event.kind === "created" || event.kind === "undone" || event.changes.row);
