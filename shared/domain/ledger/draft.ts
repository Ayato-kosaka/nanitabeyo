/**
 * #2194 decide の途中の台帳。
 *
 * 【設計】
 * - 書き換えた行だけを覚えておき、変更（patch）と履歴（events）は **最後に前後の差から作る**。
 *   処理の途中で 1 つずつ積むと、patch と履歴のどちらかへ書き忘れた変更が必ず出る。
 * - 同じ行を何度変えても patch は 1 つ、版（lockNo）は 1 つしか進まない。
 */
import type { BookingChannel } from "../availability";
import { isOccupying } from "../reservationStatus";
import { reject, type LedgerReasonCode, type LedgerReasonDetails, type LedgerWarning } from "./reasons";
import { tableIdsOf } from "./select";
import {
	PERSONAL_FIELDS,
	type FieldChange,
	type InboxKind,
	type LedgerActor,
	type LedgerEntity,
	type LedgerEvent,
	type LedgerEventKind,
	type LedgerRows,
	type LedgerRowTable,
	type LedgerSettings,
	type LedgerState,
	type PatchOp,
	type Reservation,
	type RowPatchOp,
	type SeatAssignment,
} from "./types";

export type LedgerContext = {
	/** いまの時刻（サーバーの時計） */
	nowMs: number;
	/** 押した時刻。省くと nowMs。切れていた端末から後で届いた操作では過去になる */
	occurredMs?: number;
	actor: LedgerActor;
	/** どの入口か。店の人・店の中の自動の処理は staff */
	channel: BookingChannel;
	/** まとめて元に戻す単位。いくつもの操作を 1 つにまとめるときは同じ値を渡す */
	batchId: string;
	/** 受信箱などの新しい行の ID を作る（UUID） */
	newId: () => string;
	/** 切れていた端末から後で届いた操作。客ともう約束しているので、満席でも断らない */
	isReplay?: boolean;
	/** 店の端末がすべて切れている間の、店の外からの操作 */
	isStoreOffline?: boolean;
	/** サーバーと通信できない端末で押した操作。配席の確定後の席の移動だけを断る（#2302） */
	isOffline?: boolean;
	/** batch.undo のとき: その batch の履歴（古い順） */
	batchEvents?: readonly LedgerEvent[];
	/** merge.ts が使う: 変えようとしている予約の、base より後の履歴（古い順） */
	history?: readonly LedgerEvent[];
};

export const AUTO_ASSIGN_ACTOR: LedgerActor = { kind: "auto_assign", id: null, name: null };

const ENTITY_OF: Record<LedgerRowTable, LedgerEntity> = {
	reservations: "reservation",
	table_blocks: "table_block",
	waitlist: "waitlist",
	service_days: "service_day",
	staff_sections: "staff_section",
	inbox_items: "inbox",
};
const PERSONAL: ReadonlySet<string> = new Set(PERSONAL_FIELDS);
/** 中身の変更ではない項目。履歴に出さず、これだけが変わった行は «変わっていない» とみなす */
const BOOKKEEPING: ReadonlySet<string> = new Set(["lockNo", "updatedMs"]);

export function isSame(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && isSame(left[key], right[key]))
	);
}

type RowMap = Record<string, unknown>;
/** 卓の無い予約の知らせ（payload.code） */
const UNSEATED: ReadonlySet<unknown> = new Set(["unassigned", "seated_without_table"]);

export class Draft {
	state: LedgerState;
	readonly warnings: LedgerWarning[] = [];
	private readonly touched: { table: LedgerRowTable; id: string }[] = [];
	private readonly touchedKeys = new Set<string>();
	private readonly kinds = new Map<string, { kind: LedgerEventKind; actor?: LedgerActor }>();
	private readonly notes = new Map<string, Record<string, FieldChange>>();
	private readonly owned = new Set<string>();
	private readonly reseated = new Set<string>();

	constructor(
		readonly original: LedgerState,
		readonly ctx: LedgerContext,
	) {
		this.state = original;
	}

	get occurredMs(): number {
		return this.ctx.occurredMs ?? this.ctx.nowMs;
	}
	get isStaff(): boolean {
		return this.ctx.channel === "staff";
	}
	/** 画面で操作しているスタッフか。店舗が使う AI・POS・定期処理は、内容を見て確認することができない（#2302） */
	get canConfirm(): boolean {
		return this.isStaff && ["member", "staff"].includes(this.ctx.actor.kind);
	}
	/** 店が客ともう約束している（あとから «入りません» と言えない） */
	get isBinding(): boolean {
		return this.ctx.isReplay === true || this.ctx.channel === "media";
	}

	reservation(id: string): Reservation {
		return this.state.reservations[id] ?? reject("not_found", { entity: "reservation", id });
	}

	/** 履歴に出す «何をしたか»。先に決めたものを優先する */
	mark(entity: LedgerEntity, id: string, kind: LedgerEventKind, actor?: LedgerActor): void {
		const key = `${entity}|${id}`;
		if (!this.kinds.has(key)) this.kinds.set(key, { kind, actor });
	}

	/** 行は変えずに、予約の履歴だけに残す（ぶつかって採らなかった値など） */
	note(reservationId: string, field: string, change: FieldChange): void {
		this.touch("reservations", reservationId);
		this.notes.set(reservationId, { ...this.notes.get(reservationId), [field]: change });
	}

	warn<C extends LedgerReasonCode>(code: C, details: LedgerReasonDetails[C]): void {
		if (this.warnings.some((w) => w.code === code && isSame(w.details, details))) return;
		this.warnings.push({ code, details } as unknown as LedgerWarning);
	}

	insert<T extends LedgerRowTable>(table: T, row: LedgerRows[T]): void {
		this.touch(table, row.id);
		if (table === "service_days") this.state = { ...this.state, day: row as LedgerState["day"] };
		else this.rows(table)[row.id] = row;
	}
	update<T extends LedgerRowTable>(table: T, id: string, set: Partial<LedgerRows[T]>): void {
		this.touch(table, id);
		if (table === "service_days") {
			this.state = { ...this.state, day: { ...this.state.day!, ...(set as object) } };
			return;
		}
		const rows = this.rows(table);
		rows[id] = { ...(rows[id] as object), ...set };
	}
	remove(table: Exclude<LedgerRowTable, "service_days">, id: string): void {
		this.touch(table, id);
		delete this.rows(table)[id];
	}
	setSettings(set: Partial<LedgerSettings>): void {
		this.state = { ...this.state, settings: { ...this.state.settings, ...set } };
	}
	setCourseLines(reservationId: string, lines: LedgerState["courseLines"][string]): void {
		this.touch("reservations", reservationId);
		const rows = this.own("courseLines");
		if (lines.length === 0) delete rows[reservationId];
		else rows[reservationId] = lines;
	}
	/** 卓割りを差し替える。未配置の印もここで合わせる */
	setSeats(
		reservationId: string,
		tableIds: readonly string[],
		range?: { startMs: number; endMs: number },
		allowOverlap = false,
	): void {
		const r = this.reservation(reservationId);
		const current = this.state.seats[reservationId]?.[0];
		const startMs = range?.startMs ?? current?.startMs ?? r.startMs;
		const endMs = range?.endMs ?? current?.endMs ?? r.endMs;
		const isLive = isOccupying(r.status);
		const rows: SeatAssignment[] = tableIds.map((tableId) => ({
			tableId,
			startMs,
			endMs,
			// 相席の卓は席数で数えるので、DB の «重なり禁止» には掛けない
			isBlocking: isLive && !this.state.tables[tableId]?.isShared,
			allowOverlap,
		}));
		const seats = this.own("seats");
		this.touch("reservations", reservationId);
		if (rows.length === 0) delete seats[reservationId];
		else seats[reservationId] = rows;
		const isUnassigned = isLive && rows.length === 0;
		if (r.isUnassigned !== isUnassigned) this.update("reservations", reservationId, { isUnassigned });
		this.reseated.add(reservationId);
	}
	/** ステータスが変わったあとに、卓を押さえる・空けるを合わせる */
	refreshSeats(reservationId: string): void {
		const seats = this.state.seats[reservationId] ?? [];
		this.setSeats(reservationId, tableIdsOf(this.state, reservationId), undefined, seats[0]?.allowOverlap ?? false);
	}

	/** 受信箱に 1 件入れる。payload に客の氏名・電話を入れない */
	notify(
		kind: InboxKind,
		reservationId: string | null,
		payload: Readonly<Record<string, unknown>>,
		id: string = this.ctx.newId(),
	): void {
		this.insert("inbox_items", {
			id,
			kind,
			reservationId,
			payload,
			status: "open",
			handledBy: null,
			handledName: null,
			handledMs: null,
			createdMs: this.ctx.nowMs,
		});
	}
	/** 片付いた知らせを閉じる */
	resolveInbox(reservationId: string, kinds: readonly InboxKind[]): void {
		for (const item of Object.values(this.state.inbox)) {
			if (item.status !== "open" || item.reservationId !== reservationId || !kinds.includes(item.kind)) continue;
			this.closeInbox(item.id);
		}
	}
	closeInbox(id: string): void {
		this.update("inbox_items", id, {
			status: "done",
			handledBy: this.ctx.actor.id,
			handledName: this.ctx.actor.name,
			handledMs: this.occurredMs,
		});
	}

	/** 卓の知らせのうち、`codes` のものだけを閉じる */
	closeOverlap(reservationId: string, codes: ReadonlySet<unknown>): void {
		for (const item of Object.values(this.state.inbox)) {
			if (item.status !== "open" || item.reservationId !== reservationId || item.kind !== "overlap") continue;
			if (codes.has(item.payload.code)) this.closeInbox(item.id);
		}
	}
	/**
	 * #2364 卓が決まった予約の «空いている卓が無い» の知らせを閉じる。卓を決める操作ごとに閉じると、書き忘れた操作
	 * （日時の変更・元に戻す）の後に、済んだ知らせが残る。卓は決まったが重なっている知らせは、まだ対応が要るので残す
	 */
	private closeUnseated(): void {
		for (const id of this.reseated) {
			const r = this.state.reservations[id];
			if (r && isOccupying(r.status) && tableIdsOf(this.state, id).length > 0) this.closeOverlap(id, UNSEATED);
		}
	}

	finish(): { patch: PatchOp[]; events: LedgerEvent[]; state: LedgerState } {
		// 途中で外して置き直す操作があるので、全部を終えた姿で見る
		this.closeUnseated();
		const patch: PatchOp[] = [];
		const events: LedgerEvent[] = [];
		// 参照される側（予約）を先に書く
		const order = [...this.touched].sort(
			(a, b) => Number(b.table === "reservations") - Number(a.table === "reservations"),
		);
		for (const { table, id } of order) this.finishRow(table, id, patch, events);
		const settings = diff(this.original.settings, this.state.settings);
		if (settings) {
			patch.push({ table: "store_settings", op: "update", set: settings.set as Partial<LedgerSettings> });
			events.push(this.event("settings", this.original.storeId, "changed", settings.changes));
		}
		return { patch, events, state: this.state };
	}

	private finishRow(table: LedgerRowTable, id: string, patch: PatchOp[], events: LedgerEvent[]): void {
		const entity = ENTITY_OF[table];
		const before = rowOf(this.original, table, id);
		const after = rowOf(this.state, table, id);
		if (!before && !after) return;
		const changes: Record<string, FieldChange> = {};
		if (table === "reservations") {
			for (const [field, op] of [
				["seats", "reservation_tables"],
				["courseLines", "reservation_courses"],
			] as const) {
				const from = this.original[field][id] ?? [];
				const to = this.state[field][id] ?? [];
				if (isSame(from, to)) continue;
				changes[field] = { from, to };
				patch.push({ table: op, op: "replace", reservationId: id, rows: to } as PatchOp);
			}
		}
		if (!before) {
			const row = after as LedgerRows[LedgerRowTable];
			patch.unshift({ table, op: "insert", row } as RowPatchOp);
			events.push(this.event(entity, id, "created", { ...changes, row: { from: null, to: withoutPersonal(row) } }));
			return;
		}
		if (!after) {
			patch.push({ table, op: "delete", id } as RowPatchOp);
			events.push(this.event(entity, id, "deleted", { row: { from: withoutPersonal(before), to: null } }));
			return;
		}
		const notes = table === "reservations" ? this.notes.get(id) : undefined;
		const changed = diff(before, after);
		if (!changed && Object.keys(changes).length === 0) {
			if (notes) events.push(this.event(entity, id, "changed", notes));
			return;
		}
		const set: Record<string, unknown> = { ...changed?.set };
		if (table === "reservations") {
			// 卓だけが動いたときも版を進める（別の端末が古い卓を見て押したことが分かるように）
			set.lockNo = (before as Reservation).lockNo + 1;
			set.updatedMs = this.ctx.nowMs;
			const rows = this.own("reservations");
			rows[id] = { ...(rows[id] as Reservation), lockNo: set.lockNo, updatedMs: set.updatedMs };
		}
		patch.push({ table, op: "update", id, set } as RowPatchOp);
		events.push(this.event(entity, id, "changed", { ...changed?.changes, ...changes, ...notes }));
	}

	private event(
		entity: LedgerEntity,
		entityId: string,
		fallback: LedgerEventKind,
		changes: Record<string, FieldChange>,
	): LedgerEvent {
		const mark = this.kinds.get(`${entity}|${entityId}`);
		return {
			batchId: this.ctx.batchId,
			entity,
			entityId,
			kind: mark?.kind ?? fallback,
			changes,
			actor: mark?.actor ?? this.ctx.actor,
			occurredMs: this.occurredMs,
		};
	}

	private touch(table: LedgerRowTable, id: string): void {
		const key = `${table}|${id}`;
		if (this.touchedKeys.has(key)) return;
		this.touchedKeys.add(key);
		this.touched.push({ table, id });
	}
	private rows(table: Exclude<LedgerRowTable, "service_days">): RowMap {
		return this.own(STATE_KEY[table]);
	}
	/** 元の台帳を書き換えないよう、初めて触る表だけ写しを作る */
	private own(field: OwnedField): RowMap {
		if (!this.owned.has(field)) {
			this.owned.add(field);
			this.state = { ...this.state, [field]: { ...this.state[field] } };
		}
		return this.state[field] as RowMap;
	}
}

const STATE_KEY = {
	reservations: "reservations",
	table_blocks: "blocks",
	waitlist: "waitlist",
	staff_sections: "sections",
	inbox_items: "inbox",
} as const;
type OwnedField = (typeof STATE_KEY)[keyof typeof STATE_KEY] | "seats" | "courseLines";

function rowOf(state: LedgerState, table: LedgerRowTable, id: string): LedgerRows[LedgerRowTable] | undefined {
	if (table === "service_days") return state.day?.id === id ? state.day : undefined;
	return state[STATE_KEY[table]][id];
}

function diff(before: object, after: object) {
	const set: Record<string, unknown> = {};
	const changes: Record<string, FieldChange> = {};
	const left = before as Record<string, unknown>;
	for (const [field, to] of Object.entries(after)) {
		if (BOOKKEEPING.has(field) || isSame(left[field], to)) continue;
		set[field] = to;
		changes[field] = { from: left[field] ?? null, to };
	}
	return Object.keys(set).length > 0 ? { set, changes } : null;
}

const withoutPersonal = (row: object) =>
	Object.fromEntries(Object.entries(row).filter(([field]) => !PERSONAL.has(field)));
