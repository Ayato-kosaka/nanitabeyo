import Dexie, { type EntityTable } from "dexie";
import { dueCommands } from "@shared/domain/ledger/clock";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { HandoverNote, RecordDeclinedInput } from "@shared/contracts/booking";
import { declinedReasonOf } from "@shared/domain/ledger/declined";
import type { LedgerActor, LedgerEvent, LedgerState } from "@shared/domain/ledger/types";
import { DEMO_STAFF } from "@shared/domain/ledger/demo";
import { addDays, toInstant, toServiceTime } from "@shared/domain/serviceDate";
import { ApiError } from "../../lib/api";
import { createExternalStore, useExternalStore } from "../../lib/externalStore";
import { calendarDayOf, type CalendarDay } from "@shared/domain/ledger/calendar";
import type { DeclinedPort } from "../declined";
import { applyChange, borrowReservations, decideOnServer, reservationIdsOf, toFullRows } from "../engine";
import { isShownOn, sortNotes, type NotesPort } from "../notes";
import type { LedgerReads } from "../reads";
import type { WebStopsPort } from "../webStops";
import type { LedgerChange, LedgerTransport, Mutation, MutationOutcome } from "../types";
import { demoGuest, demoGuests } from "./guests";
import { DEMO_DAY_END_HOUR, DEMO_START_MINUTE, DEMO_TIME_ZONE, demoLedger, type DemoSize } from "./seed";

/**
 * #2197 お試しモードの «サーバー役»。端末の中の別の場所に台帳の原本を持ち、本物の API と同じ約束で答える。
 *
 * 【設計】画面の側に «お試しだから» の分かれ道を作らない。ledgerStore から見ると本物の API と同じなので、
 * 切れて溜まる・つながって送る・ぶつかって聞く、の流れがそのまま動く（LP で触れる台帳と、通しの試験に使う）。
 */
type DayRow = { serviceDate: string; state: LedgerState };
type LogRow = { seq: number; patch: LedgerChange["patch"] };
type OutcomeRow = { mutationId: string; outcome: MutationOutcome; events: readonly LedgerEvent[] };
type MetaRow = { key: string; value: unknown };

class DemoDatabase extends Dexie {
	days!: EntityTable<DayRow, "serviceDate">;
	log!: EntityTable<LogRow, "seq">;
	outcomes!: EntityTable<OutcomeRow, "mutationId">;
	meta!: EntityTable<MetaRow, "key">;
	constructor(name: string) {
		super(name);
		this.version(1).stores({ days: "serviceDate", log: "seq", outcomes: "mutationId", meta: "key" });
	}
}

/** «通信を切ってみる»。お試しだけで効き、本物の回線には触らない */
const cut = createExternalStore(false);
export const useIsDemoCut = () => useExternalStore(cut);
export const setDemoCut = (isCut: boolean) => cut.set(isCut);

/** お試しの続きを残しておく長さ。過ぎたら «混みはじめ» からやり直す */
const SESSION_MS = 4 * 60 * 60 * 1000;

const realToday = () => toServiceTime(new Date(), DEMO_TIME_ZONE, DEMO_DAY_END_HOUR).serviceDate;

export class DemoServer {
	private readonly database: DemoDatabase;
	private readonly listeners = new Set<() => void>();
	private readonly ready: Promise<void>;
	private anchor = { startedMs: Date.now(), today: realToday() };
	/** 1 件ずつ順に処理する。本物は店の行のロックが同じことをする */
	private tail: Promise<unknown> = Promise.resolve();

	constructor(
		readonly storeId: string,
		private readonly size: DemoSize,
	) {
		this.database = new DemoDatabase(`nb-demo:${storeId}`);
		this.ready = this.open();
		cut.subscribe(() => this.signal());
	}

	private async open(): Promise<void> {
		const saved = (await this.database.meta.get("anchor"))?.value as typeof this.anchor | undefined;
		if (saved && saved.today === realToday() && Date.now() - saved.startedMs < SESSION_MS) this.anchor = saved;
		else await this.clear();
	}
	private async clear(): Promise<void> {
		await Promise.all([
			this.database.days.clear(),
			this.database.log.clear(),
			this.database.outcomes.clear(),
			this.database.meta.clear(),
		]);
		this.anchor = { startedMs: Date.now(), today: realToday() };
		await this.database.meta.put({ key: "anchor", value: this.anchor });
	}
	/** はじめの状態に戻す。端末の控え（LedgerStore.wipe）は呼ぶ側が消す */
	async reset(): Promise<void> {
		await this.ready;
		await this.clear();
	}

	today = () => this.anchor.today;
	/** 営業中の時刻から始まり、本物と同じ速さで進む時計 */
	nowMs = () =>
		toInstant(this.anchor.today, DEMO_START_MINUTE, DEMO_TIME_ZONE).getTime() + (Date.now() - this.anchor.startedMs);

	private signal(): void {
		for (const listener of this.listeners) listener();
	}
	private async lastSeq(): Promise<number> {
		return ((await this.database.meta.get("seq"))?.value as number | undefined) ?? 0;
	}
	private async day(serviceDate: string): Promise<LedgerState> {
		const saved = await this.database.days.get(serviceDate);
		if (saved) return saved.state;
		const state = {
			...demoLedger(this.size, { serviceDate, nowMs: this.nowMs() }),
			seq: await this.lastSeq(),
		};
		await this.database.days.put({ serviceDate, state });
		return state;
	}

	private async run(
		serviceDate: string,
		command: LedgerCommand,
		meta: { mutationId: string; actor: LedgerActor; occurredMs: number },
	): Promise<MutationOutcome> {
		const known = await this.database.outcomes.get(meta.mutationId);
		if (known) return known.outcome;
		const batchId = command.type === "batch.undo" ? command.batchId : null;
		const undone = batchId ? await this.database.outcomes.get(batchId) : null;
		const history = new Map(undone ? [[undone.mutationId, undone.events]] : []);
		const others = (await this.database.days.toArray()).map((row) => row.state);
		const state = borrowReservations(await this.day(serviceDate), reservationIdsOf(command, history), (id) =>
			others.find((other) => other.reservations[id]),
		);
		const { decision, outcome: result } = decideOnServer(state, command, {
			nowMs: meta.occurredMs,
			serverNowMs: this.nowMs(),
			actor: meta.actor,
			mutationId: meta.mutationId,
			history,
		});
		let seq: number | null = null;
		if (decision.ok) {
			const next = (await this.lastSeq()) + 1;
			seq = next;
			const patch = toFullRows(decision.state, decision.patch);
			await this.database.transaction("rw", this.database.days, this.database.log, this.database.meta, async () => {
				await this.database.log.put({ seq: next, patch });
				await this.database.meta.put({ key: "seq", value: next });
				for (const row of await this.database.days.toArray()) {
					const day =
						row.serviceDate === serviceDate ? { ...decision.state, seq: next } : applyChange(row.state, patch, next);
					await this.database.days.put({ serviceDate: row.serviceDate, state: day });
				}
			});
		}
		const outcome: MutationOutcome = { mutationId: meta.mutationId, ...result, seq };
		await this.database.outcomes.put({
			mutationId: meta.mutationId,
			outcome,
			events: decision.ok ? decision.events : [],
		});
		return outcome;
	}
	/** 時刻が来たらすること（仮押さえの期限・長居の延長・開店前の締め）。本物はサーバーの定時の処理がする */
	private async runDue(): Promise<void> {
		const today = this.today();
		for (const { command } of dueCommands(await this.day(today), this.nowMs())) {
			await this.run(today, command, {
				mutationId: crypto.randomUUID(),
				actor: { kind: "system", id: null, name: null },
				occurredMs: this.nowMs(),
			});
		}
	}

	private inOrder<T>(work: () => Promise<T>): Promise<T> {
		const next = this.tail.then(work, work);
		this.tail = next.catch(() => {});
		return next;
	}

	/** ほかの端末が同じ台帳を触ったことにする（ぶつかりの試験と、LP の «もう 1 台が動かす» に使う） */
	async actAsOther(command: LedgerCommand, serviceDate: string, name = "ホールの端末"): Promise<MutationOutcome> {
		await this.ready;
		const outcome = await this.inOrder(() =>
			this.run(serviceDate, command, {
				mutationId: crypto.randomUUID(),
				actor: { kind: "staff", id: "s-other", name },
				occurredMs: this.nowMs(),
			}),
		);
		this.signal();
		return outcome;
	}

	readonly transport: LedgerTransport = {
		snapshot: async (serviceDate) => {
			await this.arrive();
			return this.inOrder(async () => {
				await this.runDue();
				return { state: await this.day(serviceDate), serverTimeMs: this.nowMs() };
			});
		},
		changes: async (since) => {
			await this.arrive();
			return this.inOrder(async () => {
				await this.runDue();
				const rows = await this.database.log.where("seq").above(since).sortBy("seq");
				const seq = await this.lastSeq();
				// «はじめからやり直す» を別のタブで押した。番号が戻っているので取り直させる
				if (seq < since || since < (await this.resetSeq())) return { reset: true };
				return { reset: false, seq, hasMore: false, changes: rows, serverTimeMs: this.nowMs() };
			});
		},
		send: async (mutations: readonly Mutation[]) => {
			await this.arrive();
			const outcomes: MutationOutcome[] = [];
			for (const { serviceDate, command, ...meta } of mutations) {
				outcomes.push(await this.inOrder(() => this.run(serviceDate, command, meta)));
			}
			return outcomes;
		},
		onSignal: (listener) => {
			this.listeners.add(listener);
			return () => this.listeners.delete(listener);
		},
	};

	/** 開いていない日の入り。同じ日は何度作っても同じ中身なので、数えた結果だけを覚えておく */
	private readonly calendarDays = new Map<string, CalendarDay>();
	readonly reads: LedgerReads = {
		calendar: async (from, to) => {
			await this.arrive();
			const opened = new Map((await this.database.days.toArray()).map((row) => [row.serviceDate, row.state]));
			const days: CalendarDay[] = [];
			for (let date = from; date <= to; date = addDays(date, 1)) {
				const state = opened.get(date);
				let day = state ? calendarDayOf(state) : this.calendarDays.get(date);
				if (!day) {
					day = calendarDayOf(demoLedger(this.size, { serviceDate: date, nowMs: this.nowMs() }));
					this.calendarDays.set(date, day);
					// 1 日ずつ作るので、続けて作ると画面が固まる
					await new Promise((resolve) => setTimeout(resolve));
				}
				days.push(day);
			}
			return days;
		},
		history: async (reservationId) => {
			await this.arrive();
			const outcomes = await this.database.outcomes.toArray();
			const events: LedgerEvent[] = outcomes
				.sort((a, b) => (b.outcome.seq ?? 0) - (a.outcome.seq ?? 0))
				.flatMap((row) =>
					row.events.filter((event) => event.entity === "reservation" && event.entityId === reservationId),
				);
			const row = await this.findReservation(reservationId);
			if (row && !events.some((event) => event.kind === "created")) {
				events.push({
					batchId: `${reservationId}-created`,
					entity: "reservation",
					entityId: reservationId,
					kind: "created",
					changes: {},
					actor: {
						kind: row.createdByKind,
						id: row.createdById,
						name: DEMO_STAFF.find((staff) => staff.id === row.createdById)?.name ?? null,
					},
					occurredMs: row.createdMs,
				});
			}
			return {
				items: events
					.sort((a, b) => b.occurredMs - a.occurredMs)
					.map((event, index) => ({
						...event,
						id: `${event.batchId}:${index}`,
						deviceName: null,
						recordedMs: event.occurredMs,
					})),
				nextCursor: null,
			};
		},
		findGuests: async (query) => {
			await this.arrive();
			return demoGuests(await this.openedDays(), query);
		},
		detailOf: async (reservationId) => {
			await this.arrive();
			const row = await this.findReservation(reservationId);
			if (!row) return null;
			const guest = row.guestName ? demoGuest(await this.openedDays(), row) : null;
			return { serviceDate: row.serviceDate, guest };
		},
	};
	/** 申し送り。書き換えるたびに台帳の番号を進めるのは、本物と同じ（ほかのタブにも変わったことが伝わる） */
	private async noteRows(): Promise<HandoverNote[]> {
		const saved = (await this.database.meta.get("notes"))?.value as HandoverNote[] | undefined;
		return saved ?? demoNotes(this.today(), this.nowMs());
	}
	private changeNotes<T>(work: (rows: HandoverNote[]) => { rows: HandoverNote[]; result: T }): Promise<T> {
		return this.inOrder(async () => {
			await this.arrive();
			const { rows, result } = work(await this.noteRows());
			const seq = (await this.lastSeq()) + 1;
			await this.database.transaction("rw", this.database.log, this.database.meta, async () => {
				await this.database.meta.put({ key: "notes", value: rows });
				await this.database.log.put({ seq, patch: [] });
				await this.database.meta.put({ key: "seq", value: seq });
			});
			this.signal();
			return result;
		});
	}
	/** この番号より前の写しは、変更の列では追い付けない（営業時間や受付の停止は、行の変更として届かない） */
	private async resetSeq(): Promise<number> {
		return ((await this.database.meta.get("resetSeq"))?.value as number | undefined) ?? 0;
	}
	readonly webStops: WebStopsPort = {
		save: (date, seatTypeId, windows) =>
			this.inOrder(async () => {
				await this.arrive();
				const state = await this.day(date);
				const seq = (await this.lastSeq()) + 1;
				const overrides = [
					...state.overrides.filter((one) => one.kind !== "web_stop" || (one.seatTypeId ?? null) !== seatTypeId),
					...windows.map((window) => ({ kind: "web_stop" as const, seatTypeId, ...window })),
				];
				await this.database.transaction("rw", this.database.days, this.database.log, this.database.meta, async () => {
					await this.database.days.put({ serviceDate: date, state: { ...state, overrides, seq } });
					await this.database.log.put({ seq, patch: [] });
					await this.database.meta.bulkPut([
						{ key: "seq", value: seq },
						{ key: "resetSeq", value: seq },
					]);
				});
				this.signal();
			}),
	};
	private async declinedRows(): Promise<Record<string, RecordDeclinedInput>> {
		return ((await this.database.meta.get("declined"))?.value as Record<string, RecordDeclinedInput> | undefined) ?? {};
	}
	/** お断りの記録。台帳の行は変わらないので、番号は進めない */
	readonly declined: DeclinedPort = {
		record: (input) =>
			this.inOrder(async () => {
				await this.arrive();
				const answer = { id: input.id, ...declinedReasonOf(await this.day(input.date), input, this.nowMs()) };
				await this.database.meta.put({ key: "declined", value: { ...(await this.declinedRows()), [input.id]: input } });
				return answer;
			}),
		cancel: (id) =>
			this.inOrder(async () => {
				await this.arrive();
				const { [id]: _removed, ...rows } = await this.declinedRows();
				await this.database.meta.put({ key: "declined", value: rows });
			}),
	};
	private changeNote(id: string, change: (note: HandoverNote) => HandoverNote): Promise<HandoverNote> {
		return this.changeNotes((rows) => {
			const found = rows.find((note) => note.id === id);
			if (!found) throw new ApiError({ kind: "not_found", code: "NOT_FOUND" });
			const result = change(found);
			return { rows: rows.map((note) => (note.id === id ? result : note)), result };
		});
	}
	readonly notes: NotesPort = {
		list: async (date) => {
			await this.arrive();
			return sortNotes((await this.noteRows()).filter((note) => isShownOn(note, date)));
		},
		create: (input) =>
			this.changeNotes((rows) => {
				const known = rows.find((note) => note.id === input.id);
				if (known) return { rows, result: known };
				const nowMs = this.nowMs();
				const result: HandoverNote = {
					...input,
					authorName: DEMO_STAFF[0]!.name,
					createdMs: nowMs,
					updatedMs: nowMs,
					isReadByMe: false,
					readBy: [],
				};
				return { rows: [...rows, result], result };
			}),
		update: (id, input) =>
			this.changeNote(id, (note) => ({
				...note,
				...input,
				updatedMs: this.nowMs(),
				...(input.body !== undefined && input.body !== note.body ? { readBy: [], isReadByMe: false } : {}),
			})),
		remove: (id) => this.changeNotes((rows) => ({ rows: rows.filter((note) => note.id !== id), result: undefined })),
		markRead: (id) =>
			this.changeNote(id, (note) =>
				note.isReadByMe
					? note
					: {
							...note,
							isReadByMe: true,
							readBy: [...note.readBy, { name: DEMO_STAFF[0]!.name, readMs: this.nowMs() }],
						},
			),
	};
	/** 予約が入っている日の台帳（開いたことのある日だけ）。見本の通知の宛先と記録に使う */
	async dayOf(reservationId: string): Promise<LedgerState | null> {
		await this.arrive();
		return (await this.openedDays()).find((state) => state.reservations[reservationId]) ?? null;
	}
	/** 1 日の台帳。まだ開いていなければ作る */
	async openDay(serviceDate: string): Promise<LedgerState> {
		await this.arrive();
		return this.inOrder(() => this.day(serviceDate));
	}
	private openedDays = async () => (await this.database.days.toArray()).map((row) => row.state);
	private async findReservation(id: string) {
		return (await this.openedDays()).find((state) => state.reservations[id])?.reservations[id];
	}

	private async arrive(): Promise<void> {
		await this.ready;
		if (cut.get() || !navigator.onLine) throw new ApiError({ kind: "offline", code: "DEMO_CUT" });
	}
}

/** 前の日の店長からの申し送りと、今日のもの */
function demoNotes(today: string, nowMs: number): HandoverNote[] {
	const hour = 60 * 60_000;
	const base = { servicePeriodId: null, isReadByMe: false };
	return [
		{
			...base,
			id: "demo-note-1",
			serviceDate: today,
			showUntil: null,
			body: "19:00 の団体のお客様に、えびアレルギーの方がいます。前菜は別皿で提供してください。",
			isPinned: true,
			authorName: DEMO_STAFF[0]!.name,
			createdMs: nowMs - 6 * hour,
			updatedMs: nowMs - 6 * hour,
			readBy: DEMO_STAFF.slice(1, 3).map((staff) => ({ name: staff.name, readMs: nowMs - 4 * hour })),
		},
		{
			...base,
			id: "demo-note-2",
			serviceDate: addDays(today, -1),
			showUntil: addDays(today, 2),
			body: "T4 の椅子 1 脚が修理中です。4 名でご案内する場合は、倉庫の予備の椅子を使用してください。",
			isPinned: false,
			authorName: DEMO_STAFF[1]!.name,
			createdMs: nowMs - 22 * hour,
			updatedMs: nowMs - 22 * hour,
			readBy: [],
		},
	];
}

const servers = new Map<string, DemoServer>();
/** 画面を行き来しても同じ «サーバー» を使う */
export function demoServer(storeId: string): DemoServer {
	const known = servers.get(storeId);
	if (known) return known;
	const created = new DemoServer(storeId, storeId === "demo-large" ? "large" : "standard");
	servers.set(storeId, created);
	return created;
}
