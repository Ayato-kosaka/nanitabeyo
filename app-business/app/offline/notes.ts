import type { CreateHandoverInput, HandoverNote, HandoverNotes, UpdateHandoverInput } from "@shared/contracts/booking";
import { apiFetch, ApiError, isApiError, storePath } from "../lib/api";
import { createExternalStore } from "../lib/externalStore";
import { log } from "../lib/log";
import { UNSENT_NOTES, type Disk } from "./disk";

/** 申し送りのサーバー。本物（API）とお試し（端末の中）が同じ形を持つ */
export type NotesPort = {
	list: (date: string) => Promise<readonly HandoverNote[]>;
	create: (input: CreateHandoverInput) => Promise<HandoverNote>;
	update: (id: string, input: UpdateHandoverInput) => Promise<HandoverNote>;
	remove: (id: string) => Promise<void>;
	markRead: (id: string) => Promise<HandoverNote>;
};

export const httpNotes = (storeId: string): NotesPort => {
	const path = (rest = "") => storePath(storeId, `/handover-notes${rest}`);
	return {
		list: async (date) => (await apiFetch<HandoverNotes>(path(), { query: { date } })).items,
		create: (body) => apiFetch<HandoverNote>(path(), { method: "POST", body }),
		update: (id, body) => apiFetch<HandoverNote>(path(`/${id}`), { method: "PATCH", body }),
		remove: (id) => apiFetch<void>(path(`/${id}`), { method: "DELETE" }),
		markRead: (id) => apiFetch<HandoverNote>(path(`/${id}/read`), { method: "POST" }),
	};
};

type NoteOp =
	| { op: "create"; noteId: string; input: CreateHandoverInput; atMs: number; author: string | null }
	| { op: "update"; noteId: string; input: UpdateHandoverInput; atMs: number }
	| { op: "remove"; noteId: string }
	| { op: "read"; noteId: string; atMs: number; reader: string | null };

/** isUnsent: この端末で登録・変更したが、まだサーバーに保存されていない */
export type NoteItem = HandoverNote & { isUnsent: boolean };
export type NotesView = { items: readonly NoteItem[] | null; error: ApiError | null };
const EMPTY: NotesView = { items: null, error: null };

/** 端末に残す日数。申し送りにはお客様のことも書かれるので、長く残さない */
const KEPT_DAYS = 3;
const DAYS_KEY = "notes:days";

/**
 * #2197 申し送り。台帳と同じく «端末の写し + まだ送っていない操作» を重ねて見せるので、切れていても読み書きできる。
 *
 * 【設計】台帳の列（ledgerStore）とは分ける。申し送りは予約とぶつからず、判定も要らない。
 * 送る順番だけを守り、受け付けられなかった操作（相手が先に削除した など）は捨てる。
 */
export class NotesStore {
	readonly pendingCount = createExternalStore(0);
	private readonly days = new Map<string, { items: readonly HandoverNote[] | null; error: ApiError | null }>();
	private readonly views = new Map<string, NotesView>();
	private readonly listeners = new Set<() => void>();
	private queue: readonly NoteOp[] = [];
	private readonly opening: Promise<void>;
	private running: Promise<void> | null = null;
	private isClosed = false;

	constructor(
		private readonly options: {
			port: NotesPort;
			disk: Pick<Disk, "readSecret" | "writeSecret">;
			nowMs: () => number;
			onFailed?: () => void;
		},
	) {
		this.opening = this.restore();
	}

	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};
	/** 同じ内容なら同じ物を返す（useSyncExternalStore で使う） */
	read = (date: string): NotesView => this.views.get(date) ?? EMPTY;

	async load(date: string): Promise<void> {
		await this.opening;
		if (!this.days.has(date)) this.days.set(date, { items: null, error: null });
		await this.flush();
		await this.fetch(date);
	}

	/** つながったとき・ほかの端末が変えたときに呼ぶ。未送信を送ってから、開いている日を取り直す */
	async sync(): Promise<void> {
		await this.opening;
		await this.flush();
		if (this.queue.length === 0) await Promise.all([...this.days.keys()].map((date) => this.fetch(date)));
	}

	private async fetch(date: string): Promise<void> {
		if (this.isClosed) return;
		try {
			const items = await this.options.port.list(date);
			this.days.set(date, { items, error: null });
			void this.persistDays();
		} catch (error) {
			const failure = isApiError(error) ? error : new ApiError({ kind: "unknown" });
			this.days.set(date, { items: this.days.get(date)?.items ?? null, error: failure });
		}
		this.rebuild();
	}

	create = (input: CreateHandoverInput, author: string | null) =>
		this.push({ op: "create", noteId: input.id, input, atMs: this.options.nowMs(), author });
	update = (noteId: string, input: UpdateHandoverInput) =>
		this.push({ op: "update", noteId, input, atMs: this.options.nowMs() });
	remove = (noteId: string) => this.push({ op: "remove", noteId });
	markRead = (noteId: string, reader: string | null) =>
		this.push({ op: "read", noteId, atMs: this.options.nowMs(), reader });

	/** 画面は先に変え、送るのは裏で。返り値は «サーバーに保存できたか»（false なら端末に残っている） */
	private async push(op: NoteOp): Promise<boolean> {
		await this.opening;
		this.setQueue([...this.queue, op]);
		await this.persistQueue();
		await this.flush();
		return !this.queue.includes(op);
	}

	private flush(): Promise<void> {
		this.running ??= this.sendAll().finally(() => {
			this.running = null;
		});
		return this.running;
	}
	private async sendAll(): Promise<void> {
		while (this.queue.length > 0 && !this.isClosed) {
			const op = this.queue[0]!;
			try {
				const saved = await this.send(op);
				this.settle(op, saved);
			} catch (error) {
				const isRefused = isApiError(error) && ["invalid", "not_found", "conflict"].includes(error.kind);
				// 通信や権限（共用端末でスタッフが未選択）の間は、端末に残して次の機会に送る
				if (!isRefused) return;
				log("handover_note_refused", { kind: op.op }, "warn");
				// 相手が先に削除した申し送りの «既読» や削除は、知らせるほどのことではない
				if (op.op === "create" || op.op === "update") this.options.onFailed?.();
				if (error.kind === "not_found") this.settle(op);
			}
			this.setQueue(this.queue.filter((item) => item !== op));
			await this.persistQueue();
		}
	}
	private send(op: NoteOp): Promise<HandoverNote | void> {
		const { port } = this.options;
		if (op.op === "create") return port.create(op.input);
		if (op.op === "update") return port.update(op.noteId, op.input);
		return op.op === "remove" ? port.remove(op.noteId) : port.markRead(op.noteId);
	}
	/** 取り直すまでの間も、送り終えた内容を写しに残す（いったん消えて見えるのを防ぐ） */
	private settle(op: NoteOp, saved?: HandoverNote | void): void {
		for (const [date, day] of this.days) {
			if (!day.items) continue;
			const rest = day.items.filter((note) => note.id !== op.noteId);
			const items = saved && isShownOn(saved, date) ? sortNotes([...rest, saved]) : rest;
			this.days.set(date, { ...day, items });
		}
		void this.persistDays();
	}

	private setQueue(queue: readonly NoteOp[]): void {
		this.queue = queue;
		this.pendingCount.set(queue.length);
		this.rebuild();
	}
	private rebuild(): void {
		for (const [date, day] of this.days) {
			const items = day.items ?? (this.queue.length > 0 && day.error ? [] : null);
			this.views.set(date, { items: items && overlay(items, this.queue, date), error: day.error });
		}
		for (const listener of [...this.listeners]) listener();
	}

	private async restore(): Promise<void> {
		const { disk } = this.options;
		const days = await disk.readSecret<Record<string, HandoverNote[]>>(DAYS_KEY).catch(() => null);
		for (const [date, items] of Object.entries(days ?? {})) this.days.set(date, { items, error: null });
		this.setQueue((await disk.readSecret<NoteOp[]>(UNSENT_NOTES).catch(() => null)) ?? []);
	}
	private async persistDays(): Promise<void> {
		const kept = [...this.days]
			.filter(([, day]) => day.items)
			.sort(([a], [b]) => (a < b ? 1 : -1))
			.slice(0, KEPT_DAYS)
			.map(([date, day]) => [date, day.items]);
		await this.options.disk.writeSecret(DAYS_KEY, Object.fromEntries(kept)).catch(() => {});
	}
	private persistQueue = () =>
		this.options.disk.writeSecret(UNSENT_NOTES, this.queue.length > 0 ? this.queue : null).catch(() => {});

	close(): void {
		this.isClosed = true;
		this.listeners.clear();
	}
}

export const isShownOn = (note: Pick<HandoverNote, "serviceDate" | "showUntil">, date: string): boolean =>
	note.serviceDate === date || (note.serviceDate <= date && note.showUntil !== null && date <= note.showUntil);

/** 重要なものが先、そのあと新しい順（サーバーの並びと同じ） */
export const sortNotes = <T extends HandoverNote>(notes: readonly T[]): T[] =>
	[...notes].sort(
		(a, b) => Number(b.isPinned) - Number(a.isPinned) || b.createdMs - a.createdMs || (a.id < b.id ? -1 : 1),
	);

function overlay(items: readonly HandoverNote[], queue: readonly NoteOp[], date: string): readonly NoteItem[] {
	const notes = new Map<string, NoteItem>(items.map((note) => [note.id, { ...note, isUnsent: false }]));
	for (const op of queue) {
		const note = notes.get(op.noteId);
		if (op.op === "create") {
			if (note) continue;
			const { id, ...input } = op.input;
			const created: NoteItem = {
				id,
				...input,
				authorName: op.author,
				createdMs: op.atMs,
				updatedMs: op.atMs,
				isReadByMe: true,
				readBy: [],
				isUnsent: true,
			};
			if (isShownOn(created, date)) notes.set(id, created);
		} else if (op.op === "remove") notes.delete(op.noteId);
		else if (note && op.op === "update") {
			const isRewritten = op.input.body !== undefined && op.input.body !== note.body;
			const next = { ...note, ...op.input, updatedMs: op.atMs, isUnsent: true };
			notes.set(op.noteId, isRewritten ? { ...next, readBy: [], isReadByMe: false } : next);
		} else if (note && op.op === "read" && !note.isReadByMe) {
			notes.set(op.noteId, {
				...note,
				isReadByMe: true,
				readBy: [...note.readBy, { name: op.reader ?? "", readMs: op.atMs }],
			});
		}
	}
	return sortNotes([...notes.values()].filter((note) => isShownOn(note, date)));
}
