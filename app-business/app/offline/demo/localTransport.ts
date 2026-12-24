import Dexie, { type EntityTable } from "dexie";
import { dueCommands } from "@shared/domain/ledger/clock";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { LedgerActor, LedgerEvent, LedgerState } from "@shared/domain/ledger/types";
import { DEMO_STAFF } from "@shared/domain/ledger/demo";
import { addDays, toInstant, toServiceTime } from "@shared/domain/serviceDate";
import { ApiError } from "../../lib/api";
import { createExternalStore, useExternalStore } from "../../lib/externalStore";
import { calendarDayOf, type CalendarDay } from "@shared/domain/ledger/calendar";
import { applyChange, borrowReservations, decideOnServer, reservationIdsOf, toFullRows } from "../engine";
import type { LedgerReads } from "../reads";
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
				if (seq < since) return { reset: true };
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
	private openedDays = async () => (await this.database.days.toArray()).map((row) => row.state);
	private async findReservation(id: string) {
		return (await this.openedDays()).find((state) => state.reservations[id])?.reservations[id];
	}

	private async arrive(): Promise<void> {
		await this.ready;
		if (cut.get() || !navigator.onLine) throw new ApiError({ kind: "offline", code: "DEMO_CUT" });
	}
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
