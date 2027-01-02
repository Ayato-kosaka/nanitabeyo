import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { permissionFor, targetReservationId } from "@shared/domain/ledger/commands";
import { serviceDateOf, tableIdsOf } from "@shared/domain/ledger/select";
import type { LedgerActor, LedgerEvent, LedgerState } from "@shared/domain/ledger/types";
import type { BusinessPermission } from "@shared/domain/permissions";
import { ApiError, isApiError, probe } from "../lib/api";
import { createExternalStore } from "../lib/externalStore";
import { log } from "../lib/log";
import { LedgerDisk, redactState, type Disk } from "./disk";
import { applyChange, borrowReservations, decideCommand, reservationIdsOf } from "./engine";
import type {
	ConnectionStatus,
	LedgerTransport,
	Mutation,
	MutationOutcome,
	QueueItem,
	PreviewResult,
	SubmitResult,
	SyncStatus,
} from "./types";

const BATCH_SIZE = 50;
const POLL_MS = 60_000;
const POLL_WITH_SIGNAL_MS = 300_000;
const STALE_MS = 72 * 60 * 60 * 1000;
/** 名前と電話を端末に残す範囲（今日を 0 として） */
const FULL_DETAIL_FROM = -1;
const FULL_DETAIL_TO = 3;
const MAX_CLOCK_DRIFT_MS = 60_000;

const dayDistance = (date: string, today: string) => (Date.parse(date) - Date.parse(today)) / 86_400_000;

export type DayView = {
	/** 端末の写しに、まだ取り込まれていない操作を重ねたもの。画面はこれだけを見る */
	state: LedgerState | null;
	isLoading: boolean;
	error: ApiError | null;
	/** 端末の控えを見せているときの、その時刻 */
	savedMs: number | null;
};
const EMPTY_DAY: DayView = { state: null, isLoading: true, error: null, savedMs: null };

type DayEntry = { base: LedgerState | null; savedMs: number | null; isLoading: boolean; error: ApiError | null };
/** 重ね終わった所までの控え。長く切れていて操作が溜まっても、1 回押すたびに全部を重ね直さない */
type Overlay = { base: LedgerState; ids: string[]; state: LedgerState };
/** 押した予約ではない札が動いた。どれがどこへ動いたかを、しばらくだけ画面で示す */
export type SeatMove = {
	reservationId: string;
	serviceDate: string;
	from: readonly string[];
	to: readonly string[];
	/** この予約を入れる・動かすために動いた。ほかの端末の変更なら null */
	because: string | null;
};
const MOVES_SHOWN_MS = 8_000;
/** 切れている間に押した結果が、つながったら変わっていたもの。人が見て «わかりました» を押すまで残す */
export type ReturnedChange = {
	mutationId: string;
	reservationId: string;
	serviceDate: string;
	from: readonly string[];
	to: readonly string[];
	/** not_moved: 登録と合わせて移すと決めたほかの予約（#2302）が、決めた卓に移らなかった */
	kind: "moved" | "unassigned" | "not_moved";
};
export type UnsentKind = "new" | "changed";
export type SyncNotice =
	| { kind: "sent"; count: number }
	| { kind: "conflict"; outcomes: readonly MutationOutcome[] }
	| { kind: "rejected"; count: number };

export type LedgerStoreOptions = {
	storeId: string;
	ownerId: string;
	transport: LedgerTransport;
	/** いまの営業日 */
	today: () => string;
	actor: () => LedgerActor;
	can: (permission: BusinessPermission) => boolean;
	/** 端末の時計（試験で差し替える） */
	clock?: () => number;
	/** サーバーがこの店の台帳を断った（担当から外れた・権限が変わった）。店の一覧を取り直す */
	onRefused?: () => void;
	/** 省くと端末に残す */
	disk?: Disk;
};

/**
 * #2197 1 店ぶんの台帳。画面はここへの read / submit だけで動き、通信も端末の保存も知らない。
 *
 * 流れ: submit → 手元で判定して先に見せる → 端末の列へ残す → 送る → 続きを取る → 列から外す
 */
export class LedgerStore {
	readonly status = createExternalStore<SyncStatus>({
		connection: "online",
		sinceMs: Date.now(),
		syncedMs: null,
		pendingCount: 0,
		rejectedCount: 0,
		isSending: false,
		isDiskFailing: false,
	});
	readonly rejected = createExternalStore<readonly QueueItem[]>([]);
	/** まだ送っていない操作がある予約 */
	readonly unsent = createExternalStore<ReadonlyMap<string, UnsentKind>>(new Map());
	readonly moves = createExternalStore<readonly SeatMove[]>([]);
	readonly returned = createExternalStore<readonly ReturnedChange[]>([]);

	private readonly disk: Disk;
	private readonly entries = new Map<string, DayEntry>();
	private readonly views = new Map<string, DayView>();
	private readonly overlays = new Map<string, Overlay>();
	private readonly listeners = new Set<() => void>();
	private readonly noticeListeners = new Set<(notice: SyncNotice) => void>();
	private readonly sideListeners = new Set<() => void>();
	/** 台帳の列とは別に送る物（申し送り）の、まだ送っていない件数 */
	private sidePending = 0;
	private queue: readonly QueueItem[] = [];
	private readonly fetching = new Map<string, Promise<void>>();
	/** まとめて元に戻すための、この端末で押した操作の記録 */
	private readonly history = new Map<string, readonly LedgerEvent[]>();
	private readonly opening: Promise<void>;
	private readonly channel: BroadcastChannel | null;
	private readonly disposers: (() => void)[] = [];
	private readonly writes = new Set<Promise<unknown>>();
	/** 画面がサーバーの答えを待っている操作。断られたときは、一覧より先にその画面へ伝える */
	private readonly awaited = new Set<string>();
	private clockOffsetMs = 0;
	private failures = 0;
	/** 通信が切れたと分かった回数。問い合わせの前後で変わっていれば、その答えは切れる前のものとみなす */
	private cuts = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private movesTimer: ReturnType<typeof setTimeout> | undefined;
	/** いま重ね直しているのが、どの予約を押したためか */
	private pressing: string | null = null;
	private running: Promise<void> | null = null;
	private isRunAgainRequested = false;
	private isClosed = false;

	constructor(private readonly options: LedgerStoreOptions) {
		this.disk = options.disk ?? new LedgerDisk(options.ownerId, options.storeId);
		this.channel =
			typeof BroadcastChannel === "undefined"
				? null
				: new BroadcastChannel(`nb-ledger:${options.ownerId}:${options.storeId}`);
		if (this.channel) this.channel.onmessage = () => void this.reloadFromDisk();
		this.opening = this.openDisk();

		const wake = () => this.requestSync();
		const onVisible = () => document.visibilityState === "visible" && this.requestSync();
		const onOffline = () => this.setConnection("line_down");
		addEventListener("online", wake);
		addEventListener("offline", onOffline);
		document.addEventListener("visibilitychange", onVisible);
		const stopSignal = options.transport.onSignal?.(wake);
		this.disposers.push(
			() => removeEventListener("online", wake),
			() => removeEventListener("offline", onOffline),
			() => document.removeEventListener("visibilitychange", onVisible),
			() => stopSignal?.(),
		);
		if (!navigator.onLine) this.setConnection("line_down");
		this.schedule(POLL_MS);
	}

	// ---- 見る ----

	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};
	onNotice = (listener: (notice: SyncNotice) => void) => {
		this.noticeListeners.add(listener);
		return () => this.noticeListeners.delete(listener);
	};

	/** 台帳の行のほかの物（申し送り）が変わった。番号だけが進むので、中身は聞いた側が取りに行く */
	onSideChange = (listener: () => void) => {
		this.sideListeners.add(listener);
		return () => this.sideListeners.delete(listener);
	};
	setSidePending(count: number): void {
		this.sidePending = count;
		this.patchStatus({ pendingCount: this.queuedCount() });
	}
	private queuedCount = () => this.queue.filter((item) => item.status === "queued").length + this.sidePending;

	/** 同じ内容なら同じ物を返す（useSyncExternalStore で使う） */
	read = (serviceDate: string): DayView => this.views.get(serviceDate) ?? EMPTY_DAY;

	/** サーバーの時計に合わせた今 */
	nowMs = () => (this.options.clock ?? Date.now)() + this.clockOffsetMs;

	/** その日の台帳を使い始める。控えがあればすぐ見せ、裏で取り直す */
	async load(serviceDate: string): Promise<void> {
		await this.opening;
		if (this.isClosed) return;
		const known = this.entries.get(serviceDate);
		if (known?.base && !known.error) return;
		if (!known) this.setEntry(serviceDate, { base: null, savedMs: null, isLoading: true, error: null });
		const saved = known?.base ? null : await this.disk.readDay(serviceDate).catch(() => null);
		if (saved && !this.entries.get(serviceDate)?.base) {
			this.setEntry(serviceDate, { base: saved.state, savedMs: saved.savedMs, isLoading: true, error: null });
		}
		await this.fetchDay(serviceDate);
	}

	/** 上の帯と画面が同じ日を同時に頼むので、取りに行くのは 1 本にまとめる */
	private fetchDay(serviceDate: string): Promise<void> {
		let work = this.fetching.get(serviceDate);
		if (!work) {
			work = this.fetchDayOnce(serviceDate).finally(() => this.fetching.delete(serviceDate));
			this.fetching.set(serviceDate, work);
		}
		return work;
	}
	private async fetchDayOnce(serviceDate: string): Promise<void> {
		const { cuts } = this;
		try {
			const { state, serverTimeMs } = await this.options.transport.snapshot(serviceDate);
			this.learnClock(serverTimeMs);
			const current = this.entries.get(serviceDate)?.base;
			// 取りに行っている間に、続きの取り込みが先へ進んでいたら戻さない
			if (!current || current.seq <= state.seq) this.setBase(state);
			// #2398 読み込みの途中で通信が切れていたら、切れる前の答えだけでは «接続中» に戻さず、もう一度確かめる
			if (this.cuts !== cuts) void this.requestSync();
			else {
				this.setConnection("online");
				this.markSynced();
			}
		} catch (error) {
			const failure = isApiError(error) ? error : new ApiError({ kind: "unknown" });
			const entry = this.entries.get(serviceDate);
			this.setEntry(serviceDate, {
				base: entry?.base ?? null,
				savedMs: entry?.savedMs ?? null,
				isLoading: false,
				error: failure,
			});
			await this.noteFailure(failure);
			if (!this.running) this.schedule(this.nextDelay());
		}
	}

	// ---- 書く ----

	/** 判定だけする。ドラッグの途中で «ここに置けるか» を聞くのに使う */
	preview(command: LedgerCommand, serviceDate: string): PreviewResult {
		const decided = this.decide(command, serviceDate, "preview");
		return decided.ok
			? { ok: true, warnings: decided.warnings, after: decided.state }
			: { ok: false, reason: decided.reason };
	}

	private decide(command: LedgerCommand, serviceDate: string, mutationId: string, nowMs = this.nowMs()) {
		if (!this.options.can(permissionFor(command))) {
			return { ok: false, reason: { code: "permission_denied", details: {}, canOverride: false } } as const;
		}
		const day = this.read(serviceDate).state;
		const state = day && this.withBorrowed(day, command);
		if (!state) return { ok: false, reason: { code: "not_loaded", details: {}, canOverride: false } } as const;
		return decideCommand(state, command, {
			nowMs,
			actor: this.options.actor(),
			mutationId,
			history: this.history,
			// 登録した後に重ね直すとき（overlay）は見ない。通信が切れても、確認して登録した移動を画面から消さない
			isOffline: this.status.get().connection !== "online",
		});
	}

	/** 台帳を変える唯一の口。返り値は手元の判定で、画面はもう変わっている */
	submit(command: LedgerCommand, serviceDate: string): SubmitResult {
		return this.enqueue(this.draft(command, serviceDate));
	}

	/**
	 * 店長の許しが要る操作。許しは送る中身に付くので、中身を先に決めてから店長に聞き、その 1 件だけで送る。
	 * 店長がやめたら null。
	 */
	async submitWithApproval(
		command: LedgerCommand,
		serviceDate: string,
		approve: (body: { mutations: readonly Mutation[] }) => Promise<string | null>,
	): Promise<SubmitResult | null> {
		const draft = this.draft(command, serviceDate);
		// 置けないと分かっている操作のために、店長を呼ばせない
		const decided = this.decide(command, serviceDate, draft.mutationId, draft.occurredMs);
		if (!decided.ok) return { ok: false, reason: decided.reason };
		// 先に押した操作の番号が決まってから取る（番号の順に送る）
		await Promise.allSettled([...this.writes]);
		const deviceSeq = await this.disk.nextDeviceSeq().catch(() => this.lastDeviceSeq() + 1);
		const approval = await approve({ mutations: [toMutation({ ...draft, deviceSeq })] });
		return approval === null ? null : this.enqueue({ ...draft, deviceSeq, approval });
	}

	private draft(command: LedgerCommand, serviceDate: string): QueueItem {
		return {
			mutationId: crypto.randomUUID(),
			// 端末に残すときに本当の番号を振る。それまでは最後に置く
			deviceSeq: Number.MAX_SAFE_INTEGER,
			v: 1,
			serviceDate,
			command,
			occurredMs: this.nowMs(),
			actor: this.options.actor(),
			status: "queued",
			outcome: null,
			enqueuedMs: Date.now(),
		};
	}

	private enqueue(item: QueueItem): SubmitResult {
		const decided = this.decide(item.command, item.serviceDate, item.mutationId, item.occurredMs);
		if (!decided.ok) return { ok: false, reason: decided.reason };
		this.history.set(item.mutationId, decided.events);
		this.pressing = targetOf(item.command) ?? "";
		this.setQueue([...this.queue, item]);
		this.pressing = null;
		this.track(this.persistNew(item));
		return { ok: true, mutationId: item.mutationId, warnings: decided.warnings };
	}

	/** 押した操作で何が起きたか（席を譲って動いた予約を言うのに使う） */
	eventsOf = (mutationId: string): readonly LedgerEvent[] => this.history.get(mutationId) ?? [];
	/** ほかの人がした操作も、記録を読んだあとなら元に戻せる */
	rememberBatch(batchId: string, events: readonly LedgerEvent[]): void {
		if (!this.history.has(batchId)) this.history.set(batchId, events);
	}
	dismissReturned({ mutationId, reservationId }: ReturnedChange): void {
		this.returned.set((items) =>
			items.filter((item) => item.mutationId !== mutationId || item.reservationId !== reservationId),
		);
	}

	private lastDeviceSeq = () =>
		Math.max(0, ...this.queue.map(({ deviceSeq }) => (deviceSeq === Number.MAX_SAFE_INTEGER ? 0 : deviceSeq)));

	private async persistNew(item: QueueItem): Promise<void> {
		await this.opening;
		const isNumbered = item.deviceSeq !== Number.MAX_SAFE_INTEGER;
		let deviceSeq = isNumbered ? item.deviceSeq : this.lastDeviceSeq() + 1;
		try {
			if (!isNumbered) deviceSeq = await this.disk.nextDeviceSeq();
			await this.disk.writeQueueItem({ ...item, deviceSeq });
			this.patchStatus({ isDiskFailing: false });
		} catch {
			// 残せなくても画面と送信は続ける。閉じると消えることを帯で伝える
			this.patchStatus({ isDiskFailing: true });
			log("ledger_disk_failed", {}, "error");
		}
		this.setQueue(
			this.queue.map((queued) => (queued.mutationId === item.mutationId ? { ...queued, deviceSeq } : queued)),
		);
		this.channel?.postMessage("changed");
		this.requestSync();
	}

	/** 送れなかった操作を、見たことにして捨てる */
	async dismissRejected(mutationId: string): Promise<void> {
		this.setQueue(this.queue.filter((item) => item.mutationId !== mutationId));
		await this.disk.deleteQueueItems([mutationId]).catch(() => {});
		this.channel?.postMessage("changed");
	}

	/**
	 * 送った操作へのサーバーの答えを待ち、断られたかを返す。断られたら tell に渡し、画面で理由と次の操作を示せた（true）ときは
	 * «送れなかった操作» に残さない。示せなかった（画面を閉じていたなど）ときは残す。
	 *
	 * 【設計】通信が切れて答えが届かないときは、受け付けられたとも断られたとも言えない。onUnanswered で 1 度だけ知らせ、
	 * 答えが届くまで待ち続ける。ここで «断られていない» と返すと、画面が登録の完了を通知してしまう
	 */
	async isRefused(
		mutationId: string,
		{ tell, onUnanswered }: { tell: (item: QueueItem) => boolean; onUnanswered: () => void },
	): Promise<boolean> {
		this.awaited.add(mutationId);
		await this.settled();
		if (this.isUnanswered(mutationId)) {
			onUnanswered();
			await this.untilAnswered(mutationId);
			await this.settled();
		}
		this.awaited.delete(mutationId);
		const refused = this.queue.find((item) => item.mutationId === mutationId && item.status === "rejected");
		if (!refused) return false;
		if (tell(refused)) await this.dismissRejected(mutationId);
		else {
			this.setQueue(this.queue);
			this.notify({ kind: "rejected", count: 1 });
		}
		return true;
	}

	private isUnanswered = (mutationId: string) =>
		this.queue.some((item) => item.mutationId === mutationId && item.status === "queued");
	private untilAnswered(mutationId: string): Promise<void> {
		return new Promise((resolve) => {
			const stop = this.subscribe(() => {
				if (this.isUnanswered(mutationId)) return;
				stop();
				resolve();
			});
		});
	}

	// ---- 送る・取り込む ----

	/** 同時に 1 つだけ動く。動いている間に頼まれたら、終わってからもう 1 回だけ動く */
	requestSync = (): Promise<void> => {
		if (this.isClosed) return Promise.resolve();
		if (this.running) {
			this.isRunAgainRequested = true;
			return this.running;
		}
		clearTimeout(this.timer);
		this.running = this.withLock(() => this.syncOnce())
			.catch((error: unknown) => this.noteFailure(error))
			.finally(() => {
				this.running = null;
				if (this.isRunAgainRequested) {
					this.isRunAgainRequested = false;
					void this.requestSync();
				} else this.schedule(this.nextDelay());
			});
		return this.running;
	};

	private withLock<T>(work: () => Promise<T>): Promise<T> {
		// 同じ端末のほかのタブと順番に送る。待っている間に相手が送り終えていれば、送るものが無いだけ
		if (!navigator.locks) return work();
		return navigator.locks.request(`nb-ledger:${this.options.ownerId}:${this.options.storeId}`, work) as Promise<T>;
	}

	private async syncOnce(): Promise<void> {
		await this.opening;
		const { cuts } = this;
		// 押した直後の操作を端末に残し終えてから送る（順番の番号がここで決まる）
		while (this.writes.size > 0) await Promise.allSettled([...this.writes]);
		if (this.isClosed) return;
		this.patchStatus({ isSending: this.pending().length > 0 });
		const wasCut = this.status.get().connection !== "online";
		const expected = this.pending().flatMap((item) => {
			const state = this.read(item.serviceDate).state;
			return seatedBy(item.command).flatMap((id) =>
				state?.reservations[id] ? [{ item, id, tableIds: tableIdsOf(state, id) }] : [],
			);
		});
		const conflicted = new Set<string>();
		let sent = 0;
		let hasAsked = false;
		const conflicts: MutationOutcome[] = [];
		let rejected = 0;
		try {
			for (;;) {
				const batch = nextBatch(this.pending());
				if (batch.length === 0) break;
				const outcomes = await this.options.transport.send(batch.map(toMutation), batch[0]!.approval);
				hasAsked = true;
				const byId = new Map(outcomes.map((outcome) => [outcome.mutationId, outcome]));
				const next: QueueItem[] = [];
				for (const item of batch) {
					const outcome = byId.get(item.mutationId);
					if (!outcome) continue;
					if (outcome.outcome !== "rejected") sent++;
					else if (!this.awaited.has(item.mutationId)) rejected++;
					if (outcome.outcome === "conflict") {
						conflicts.push(outcome);
						conflicted.add(item.mutationId);
					}
					next.push({ ...item, status: outcome.outcome === "rejected" ? "rejected" : "acked", outcome });
				}
				// 1 件も答えが無いのに続けると、同じ束を送り続ける
				if (next.length === 0) throw new ApiError({ kind: "server", code: "EMPTY_RESULT" });
				await Promise.all(next.map((item) => this.disk.writeQueueItem(item).catch(() => {})));
				const replaced = new Map(next.map((item) => [item.mutationId, item]));
				this.setQueue(this.queue.map((item) => replaced.get(item.mutationId) ?? item));
			}
			hasAsked = (await this.pull()) || hasAsked;
		} finally {
			this.patchStatus({ isSending: false });
		}
		// #2398 最初の読み込みの途中は、問い合わせる日が無い。答えを受け取らずに «接続中» とせず、読み込みが終わってから確かめ直す
		if (!hasAsked) {
			if (this.fetching.size > 0) return void Promise.allSettled([...this.fetching.values()]).then(this.requestSync);
			// 台帳の日を使わない画面では、問い合わせる日がいつも無い。端末の回線の有無だけで決める
			if (!navigator.onLine) return;
		}
		// 続きを取り込んだあとで外す。先に外すと、動かした札が一瞬だけ元の場所へ戻る
		const done = this.queue.filter((item) => item.status === "acked").map((item) => item.mutationId);
		if (done.length > 0) {
			this.setQueue(this.queue.filter((item) => item.status !== "acked"));
			await this.disk.deleteQueueItems(done).catch(() => {});
		}
		this.noteReturned(expected, conflicted, wasCut);
		const wasDown = this.status.get().connection !== "online";
		if (this.cuts === cuts) {
			this.failures = 0;
			this.setConnection("online");
			this.markSynced();
		} else void this.requestSync();
		this.channel?.postMessage("changed");
		if (wasDown && sent > 0) this.notify({ kind: "sent", count: sent });
		if (conflicts.length > 0) this.notify({ kind: "conflict", outcomes: conflicts });
		if (rejected > 0) this.notify({ kind: "rejected", count: rejected });
	}

	/** 切れている間に決めた席が、つながったら違っていた予約を控える。同じ予約は最後の 1 件だけ */
	private noteReturned(
		expected: readonly { item: QueueItem; id: string; tableIds: readonly string[] }[],
		conflicted: ReadonlySet<string>,
		wasCut: boolean,
	): void {
		const changes = new Map<string, ReturnedChange>();
		for (const { item, id, tableIds } of expected) {
			if (!wasCut && !conflicted.has(item.mutationId)) continue;
			const state = this.entries.get(item.serviceDate)?.base;
			const row = state?.reservations[id];
			if (!state || !row) continue;
			const to = tableIdsOf(state, id);
			if (sameTables(tableIds, to)) continue;
			changes.set(id, {
				mutationId: item.mutationId,
				reservationId: id,
				serviceDate: item.serviceDate,
				from: tableIds,
				to,
				kind: id !== targetOf(item.command) ? "not_moved" : row.isUnassigned ? "unassigned" : "moved",
			});
		}
		if (changes.size > 0) {
			this.returned.set((items) => [...items.filter((item) => !changes.has(item.reservationId)), ...changes.values()]);
		}
	}

	private markSynced(): void {
		const syncedMs = this.nowMs();
		this.patchStatus({ syncedMs });
		// 帯に出す時刻はサーバーの時計、何日つながっていないかは端末の時計で見る
		this.track(this.disk.writeMeta("synced", { syncedMs, deviceMs: Date.now() }).catch(() => {}));
	}

	/** 続きを取り込む。サーバーへ 1 回も問い合わせなかったときは false */
	private async pull(): Promise<boolean> {
		const loaded = [...this.entries].flatMap(([date, entry]) => (entry.base ? [{ date, seq: entry.base.seq }] : []));
		// 読み込みに失敗したままの日も、つながったら取り直す
		const failed = [...this.entries].filter(([, entry]) => !entry.base && entry.error).map(([date]) => date);
		if (loaded.length > 0) {
			let since = Math.min(...loaded.map((day) => day.seq));
			for (;;) {
				const page = await this.options.transport.changes(since);
				if (page.reset) {
					for (const day of loaded) await this.fetchDayOrThrow(day.date);
					break;
				}
				this.learnClock(page.serverTimeMs);
				this.applyPage(page.changes, page.seq);
				if (page.seq > since && page.changes.every(({ patch }) => patch.length === 0)) {
					for (const listener of [...this.sideListeners]) listener();
				}
				if (!page.hasMore) break;
				since = page.seq;
			}
		}
		for (const date of failed) await this.fetchDayOrThrow(date);
		return loaded.length + failed.length > 0;
	}
	private async fetchDayOrThrow(date: string): Promise<void> {
		const { state, serverTimeMs } = await this.options.transport.snapshot(date);
		this.learnClock(serverTimeMs);
		this.setBase(state);
	}

	private applyPage(changes: readonly { seq: number; patch: Parameters<typeof applyChange>[1] }[], seq: number): void {
		for (const [date, entry] of this.entries) {
			if (!entry.base) continue;
			let base = entry.base;
			for (const change of changes) if (change.seq > base.seq) base = applyChange(base, change.patch, change.seq);
			if (seq > base.seq) base = { ...base, seq };
			const hasChanged = base.seq !== entry.base.seq || entry.savedMs !== null;
			this.entries.set(date, { ...entry, base, savedMs: null, isLoading: false, error: null });
			if (hasChanged) this.track(this.persistDay(base));
		}
		this.rebuildViews();
	}

	// ---- 内側 ----

	private pending = () =>
		this.queue.filter((item) => item.status === "queued" && item.deviceSeq !== Number.MAX_SAFE_INTEGER);

	private async openDisk(): Promise<void> {
		try {
			const synced = await this.disk.readMeta<{ syncedMs: number; deviceMs: number }>("synced");
			if (synced && Date.now() - synced.deviceMs > STALE_MS) await this.disk.redactAll();
			this.patchStatus({ syncedMs: synced?.syncedMs ?? null });
			this.setQueue(await this.disk.readQueue());
			await this.pruneDays();
		} catch {
			this.patchStatus({ isDiskFailing: true });
		}
	}

	private async pruneDays(): Promise<void> {
		const today = this.options.today();
		const dates = await this.disk.savedDates();
		await this.disk.deleteDays(dates.filter((date) => dayDistance(date, today) < FULL_DETAIL_FROM));
	}

	/** ほかのタブが変えた。端末の控えから読み直す */
	private async reloadFromDisk(): Promise<void> {
		if (this.isClosed) return;
		const local = this.queue.filter((item) => item.deviceSeq === Number.MAX_SAFE_INTEGER);
		const saved = await this.disk.readQueue().catch(() => null);
		if (saved)
			this.setQueue([...saved, ...local.filter((item) => !saved.some((row) => row.mutationId === item.mutationId))]);
		for (const date of this.entries.keys()) {
			const day = await this.disk.readDay(date).catch(() => null);
			const current = this.entries.get(date)?.base;
			if (day && (!current || day.state.seq > current.seq)) {
				this.setEntry(date, { base: day.state, savedMs: null, isLoading: false, error: null });
			}
		}
	}

	private setBase(state: LedgerState): void {
		this.setEntry(state.serviceDate, { base: state, savedMs: null, isLoading: false, error: null });
		this.track(this.persistDay(state));
	}
	private async persistDay(state: LedgerState): Promise<void> {
		const distance = dayDistance(state.serviceDate, this.options.today());
		const isNear = distance >= FULL_DETAIL_FROM && distance <= FULL_DETAIL_TO;
		await this.disk.writeDay(isNear ? state : redactState(state), Date.now()).catch(() => {
			this.patchStatus({ isDiskFailing: true });
		});
	}
	private track(work: Promise<unknown>): void {
		this.writes.add(work);
		void work.finally(() => this.writes.delete(work));
	}

	private setEntry(date: string, entry: DayEntry): void {
		this.entries.set(date, entry);
		this.rebuildView(date);
		this.emit();
	}
	/** 動く先の日の写しに無い予約を、いま載っている日の写しから借りる */
	private withBorrowed(state: LedgerState, command: LedgerCommand): LedgerState {
		return borrowReservations(
			state,
			reservationIdsOf(command, this.history),
			(id) => [...this.entries.values()].map((entry) => entry.base).find((base) => base?.reservations[id]) ?? undefined,
		);
	}
	private setQueue(queue: readonly QueueItem[]): void {
		this.queue = [...queue].sort((a, b) => a.deviceSeq - b.deviceSeq || a.enqueuedMs - b.enqueuedMs);
		const rejected = this.queue.filter((item) => item.status === "rejected" && !this.awaited.has(item.mutationId));
		if (rejected.length !== this.rejected.get().length || rejected.some((item, i) => item !== this.rejected.get()[i])) {
			this.rejected.set(rejected);
		}
		this.unsent.set((current) => {
			const next = unsentOf(this.queue, this.eventsOf);
			return current.size === next.size && [...next].every(([id, kind]) => current.get(id) === kind) ? current : next;
		});
		this.patchStatus({
			pendingCount: this.queuedCount(),
			rejectedCount: rejected.length,
		});
		this.rebuildViews();
	}
	private rebuildViews(): void {
		for (const date of this.entries.keys()) this.rebuildView(date);
		this.emit();
	}
	private rebuildView(date: string): void {
		const entry = this.entries.get(date);
		if (!entry) return;
		const state = entry.base ? this.overlay(date, entry.base) : null;
		this.noteMoves(this.views.get(date)?.state ?? null, state);
		this.views.set(date, { state, isLoading: entry.isLoading, error: entry.error, savedMs: entry.savedMs });
	}
	/** 押した人が思っていない札が動いたら、どこからどこへかを少しの間だけ示す */
	private noteMoves(before: LedgerState | null, after: LedgerState | null): void {
		if (!before || !after || before.seats === after.seats) return;
		const own = this.pressing ?? this.lastPressed;
		const found: SeatMove[] = [];
		for (const [id, seats] of Object.entries(after.seats)) {
			if (before.seats[id] === seats || id === own || !before.reservations[id]) continue;
			const [from, to] = [tableIdsOf(before, id), tableIdsOf(after, id)];
			if (sameTables(from, to)) continue;
			found.push({
				reservationId: id,
				serviceDate: after.serviceDate,
				from,
				to,
				because: this.pressing || null,
			});
		}
		if (this.pressing !== null) this.lastPressed = this.pressing;
		// 押した人が動かした予約に、前の移動の «どこから» を残すと、いまの卓から移ったように見える
		if (own && !sameTables(tableIdsOf(before, own), tableIdsOf(after, own)))
			this.moves.set((moves) =>
				moves.some((move) => move.reservationId === own) ? moves.filter((move) => move.reservationId !== own) : moves,
			);
		if (found.length === 0) return;
		const ids = new Set(found.map((move) => move.reservationId));
		this.moves.set((moves) => [...moves.filter((move) => !ids.has(move.reservationId)), ...found]);
		clearTimeout(this.movesTimer);
		this.movesTimer = setTimeout(() => this.moves.set([]), MOVES_SHOWN_MS);
	}
	/** 最後に押した予約。送り終えて重ね直したときに «ほかの人が動かした» と見せない */
	private lastPressed: string | null = null;

	private overlay(date: string, base: LedgerState): LedgerState {
		const items = this.queue.filter((item) => item.serviceDate === date && item.status !== "rejected");
		const cached = this.overlays.get(date);
		const isPrefix =
			cached?.base === base &&
			cached.ids.length <= items.length &&
			cached.ids.every((id, i) => items[i]?.mutationId === id);
		let state = isPrefix ? cached.state : base;
		for (const item of items.slice(isPrefix ? cached.ids.length : 0)) {
			const decided = decideCommand(this.withBorrowed(state, item.command), item.command, {
				nowMs: item.occurredMs,
				actor: item.actor,
				mutationId: item.mutationId,
				history: this.history,
			});
			// 写しが変わって通らなくなった操作は重ねない。どうするかは送ったときにサーバーが決める
			if (decided.ok) state = decided.state;
		}
		this.overlays.set(date, { base, ids: items.map((item) => item.mutationId), state });
		return this.withoutMovedAway(date, state);
	}
	/** ほかの日へ動かしたが、まだ送れていない予約。元の日に残すと、同じ予約が 2 日に見える */
	private withoutMovedAway(date: string, state: LedgerState): LedgerState {
		const ids = this.queue.flatMap(({ command, status, serviceDate }) =>
			serviceDate !== date &&
			status !== "rejected" &&
			command.type === "reservation.update" &&
			command.changes.startMs !== undefined &&
			state.reservations[command.id] &&
			serviceDateOf(state, command.changes.startMs) !== date
				? [command.id]
				: [],
		);
		if (ids.length === 0) return state;
		const omit = <T>(rows: Readonly<Record<string, T>>) =>
			Object.fromEntries(Object.entries(rows).filter(([id]) => !ids.includes(id)));
		return { ...state, reservations: omit(state.reservations), seats: omit(state.seats) };
	}
	private emit(): void {
		for (const listener of [...this.listeners]) listener();
	}
	private notify(notice: SyncNotice): void {
		for (const listener of [...this.noticeListeners]) listener(notice);
	}

	private learnClock(serverTimeMs: number): void {
		const drift = serverTimeMs - (this.options.clock ?? Date.now)();
		// 数秒の差は通信の遅れ。端末の時計が本当に狂っているときだけ直す
		this.clockOffsetMs = Math.abs(drift) > MAX_CLOCK_DRIFT_MS ? drift : 0;
	}
	private patchStatus(patch: Partial<SyncStatus>): void {
		this.status.set((prev) => {
			const next = { ...prev, ...patch };
			const isSame = (Object.keys(patch) as (keyof SyncStatus)[]).every((key) => Object.is(prev[key], next[key]));
			return isSame ? prev : next;
		});
	}
	private setConnection(connection: ConnectionStatus): void {
		if (connection !== "online") this.cuts++;
		if (this.status.get().connection !== connection) this.patchStatus({ connection, sinceMs: Date.now() });
	}

	private async noteFailure(error: unknown): Promise<void> {
		this.failures++;
		if (!isApiError(error)) {
			log("ledger_sync_failed", { kind: "unknown" }, "error");
			return;
		}
		if (error.kind === "forbidden" || error.kind === "not_found") this.options.onRefused?.();
		if (error.kind === "offline") this.setConnection("line_down");
		// 店の回線か、こちらの障害かで、店の人がすることが違う。見分けてから出す
		else if (error.kind === "timeout" || error.kind === "server") this.setConnection(await probe());
		else if (error.kind === "maintenance") this.setConnection("server_down");
	}
	private nextDelay(): number {
		if (this.failures === 0) return this.options.transport.onSignal ? POLL_WITH_SIGNAL_MS : POLL_MS;
		const base = Math.min(60_000, 1_000 * 2 ** Math.min(this.failures - 1, 6));
		return base * (0.75 + Math.random() * 0.5);
	}
	private schedule(delay: number): void {
		clearTimeout(this.timer);
		if (!this.isClosed) this.timer = setTimeout(() => void this.requestSync(), delay);
	}

	/** 端末に残し終わるまで待つ（試験と、画面を閉じる前） */
	async settled(): Promise<void> {
		await this.opening;
		for (;;) {
			while (this.writes.size > 0) await Promise.allSettled([...this.writes]);
			if (!this.running) return;
			await this.running;
		}
	}
	close(): void {
		this.isClosed = true;
		clearTimeout(this.timer);
		clearTimeout(this.movesTimer);
		this.channel?.close();
		for (const dispose of this.disposers) dispose();
		void Promise.allSettled([...this.writes]).then(() => this.disk.close());
	}
	/** 控えを全部消す（ログアウト・端末の失効）。送っていない操作も消えるので、呼ぶ側が先に確かめる */
	async wipe(): Promise<void> {
		this.close();
		await Promise.allSettled([...this.writes]);
		await this.disk.destroy();
	}
}

/** 送れるだけまとめる。店長の許しが付いたものは 1 件だけで送る */
function nextBatch(pending: readonly QueueItem[]): readonly QueueItem[] {
	if (pending[0]?.approval) return pending.slice(0, 1);
	const approvedAt = pending.findIndex((item) => item.approval);
	return pending.slice(0, Math.min(BATCH_SIZE, approvedAt === -1 ? BATCH_SIZE : approvedAt));
}

/** 操作の相手の予約。新しく入れた予約も含む */
const targetOf = (command: LedgerCommand): string | null =>
	command.type === "reservation.create" || command.type === "walk_in.seat" ? command.id : targetReservationId(command);

/** その操作で席を決めた予約。席を移して登録したとき（#2302）は、確認して移したほかの予約も含む */
const seatedBy = (command: LedgerCommand): readonly string[] => {
	const target = targetOf(command);
	const moves = command.type === "reservation.create" ? (command.confirmedMoves?.moves ?? []) : [];
	return [...(target ? [target] : []), ...moves.map((move) => move.reservationId)];
};

const sameTables = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((id) => b.includes(id));

function unsentOf(
	queue: readonly QueueItem[],
	eventsOf: (mutationId: string) => readonly LedgerEvent[],
): Map<string, UnsentKind> {
	const unsent = new Map<string, UnsentKind>();
	for (const { command, status, mutationId } of queue) {
		if (status !== "queued") continue;
		const seated = seatedBy(command);
		// «元に戻す» や «まとめて動かす» は相手を 1 件に決められない。実際に変わった予約に印を付ける
		const ids =
			seated.length > 0
				? seated
				: eventsOf(mutationId).flatMap((event) => (event.entity === "reservation" ? [event.entityId] : []));
		for (const id of ids) {
			const isNew = command.type === "reservation.create" && id === command.id;
			unsent.set(id, isNew || unsent.get(id) === "new" ? "new" : "changed");
		}
	}
	return unsent;
}

function toMutation({
	status: _status,
	outcome: _outcome,
	enqueuedMs: _enqueuedMs,
	approval: _approval,
	...mutation
}: QueueItem): Mutation {
	return mutation;
}
