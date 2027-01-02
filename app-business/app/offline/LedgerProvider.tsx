import { permissionFor, type LedgerCommand } from "@shared/domain/ledger/commands";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useQueryClient } from "@tanstack/react-query";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from "react";
import { useExternalStore } from "../lib/externalStore";
import { onBeforeSignOut, requestStepUp } from "../lib/session";
import { useStore } from "../lib/store";
import { defineMessages, useT } from "../lib/i18n";
import { showToast } from "../ui";
import { useCommandText } from "./commandText";
import { httpDeclined, type DeclinedPort } from "./declined";
import { demoServer } from "./demo/localTransport";
import { LedgerDisk, removeOtherDisks, type Disk } from "./disk";
import { httpTransport, mutationsPath } from "./httpTransport";
import { LedgerStore, type DayView, type ReturnedChange, type SeatMove, type UnsentKind } from "./ledgerStore";
import { httpNotes, NotesStore, type NotesView } from "./notes";
import { httpReads, type LedgerReads } from "./reads";
import { httpWebStops, type WebStopsPort } from "./webStops";
import type { SubmitResult, SyncStatus } from "./types";

const messages = defineMessages(
	{ noteRefused: "連絡事項を保存できませんでした。内容を確認して、再度登録してください" },
	{ noteRefused: "The note couldn't be saved" },
);

const Context = createContext<LedgerStore | null>(null);
const ReadsContext = createContext<LedgerReads | null>(null);
const NotesContext = createContext<NotesStore | null>(null);

/** 店の枠（/app/:storeId）に 1 つ。店や人が替わると作り直し、前の控えを消す */
export function LedgerProvider({
	ownerId,
	createDisk,
	children,
}: {
	ownerId: string;
	/** 端末に残さない画面（/embed）で渡す。画面の外で定義した関数にする */
	createDisk?: () => Disk;
	children: ReactNode;
}) {
	const access = useStore();
	const { store, isDemo } = access;
	const latest = useRef(access);
	latest.current = access;
	const noteText = useRef(useT(messages));
	const queries = useQueryClient();
	const [ledger, setLedger] = useState<LedgerStore | null>(null);
	const [notes, setNotes] = useState<NotesStore | null>(null);

	useEffect(() => {
		const server = isDemo ? demoServer(store.id) : null;
		const disk = createDisk?.() ?? new LedgerDisk(ownerId, store.id);
		const created = new LedgerStore({
			storeId: store.id,
			ownerId,
			transport: server?.transport ?? httpTransport(store.id),
			today: () => server?.today() ?? toServiceTime(new Date(), store.timeZone, store.dayEndHour).serviceDate,
			clock: server ? server.nowMs : undefined,
			actor: () => latest.current.actor,
			can: (permission) => latest.current.canPress(permission),
			disk,
			onRefused: () => void queries.invalidateQueries({ queryKey: ["me"] }),
		});
		const notesStore = new NotesStore({
			port: server?.notes ?? httpNotes(store.id),
			disk,
			nowMs: created.nowMs,
			onFailed: () => showToast({ message: noteText.current("noteRefused"), tone: "failed" }),
		});
		let wasOnline = true;
		const stopNotes = [
			created.onSideChange(() => void notesStore.sync()),
			created.status.subscribe(() => {
				const isOnline = created.status.get().connection === "online";
				if (isOnline && !wasOnline) void notesStore.sync();
				wasOnline = isOnline;
			}),
			notesStore.pendingCount.subscribe(() => created.setSidePending(notesStore.pendingCount.get())),
		];
		setLedger(created);
		setNotes(notesStore);
		if (!isDemo && !createDisk) void removeOtherDisks(ownerId, store.id);
		const stopWatching = onBeforeSignOut(() => created.wipe());
		return () => {
			stopWatching();
			for (const stop of stopNotes) stop();
			notesStore.close();
			created.close();
			setLedger(null);
			setNotes(null);
		};
	}, [ownerId, store.id, store.timeZone, store.dayEndHour, isDemo, createDisk, queries]);

	const reads = useMemo(() => (isDemo ? demoServer(store.id).reads : httpReads(store.id)), [isDemo, store.id]);

	return ledger && notes ? (
		<Context value={ledger}>
			<NotesContext value={notes}>
				<ReadsContext value={reads}>{children}</ReadsContext>
			</NotesContext>
		</Context>
	) : null;
}

/** 何十日ぶんの入り・変更の記録・客の名簿。TanStack Query と組で使う */
export function useLedgerReads(): LedgerReads {
	const reads = useContext(ReadsContext);
	if (!reads) throw new Error("useLedgerReads は /app/:storeId の中でだけ使えます");
	return reads;
}
export function useNotes(): NotesStore {
	const notes = useContext(NotesContext);
	if (!notes) throw new Error("useNotes は /app/:storeId の中でだけ使えます");
	return notes;
}
/** その日のネット受付の停止を書き込む先 */
export function useWebStops(): WebStopsPort {
	const { store, isDemo } = useStore();
	return useMemo(() => (isDemo ? demoServer(store.id).webStops : httpWebStops(store.id)), [store.id, isDemo]);
}
/** お断りの記録を書き込む先（#2303） */
export function useDeclined(): DeclinedPort {
	const { store, isDemo } = useStore();
	return useMemo(() => (isDemo ? demoServer(store.id).declined : httpDeclined(store.id)), [store.id, isDemo]);
}
/** その日の申し送り。開いた時点で読み込みが始まる */
export function useNotesOfDay(serviceDate: string): NotesView {
	const notes = useNotes();
	useEffect(() => void notes.load(serviceDate), [notes, serviceDate]);
	return useSyncExternalStore(notes.subscribe, () => notes.read(serviceDate));
}
const NOTHING_UNSENT: ReadonlyMap<string, UnsentKind> = new Map();
/** 切れている間の、まだ送っていない予約。つながっている間はすぐ送れるので、印を付けない */
export function useUnsent(): ReadonlyMap<string, UnsentKind> {
	const ledger = useLedger();
	const unsent = useExternalStore(ledger.unsent);
	const { connection } = useExternalStore(ledger.status);
	return connection === "online" ? NOTHING_UNSENT : unsent;
}
/** この予約の操作が、まだサーバーに届いていないか。通信があっても、押してから届くまでの間は true */
export const useIsSending = (reservationId: string): boolean => useExternalStore(useLedger().unsent).has(reservationId);
/** 押した予約のほかに動いた札（8 秒で消える） */
export const useSeatMoves = (): readonly SeatMove[] => useExternalStore(useLedger().moves);
/** 切れている間に押した結果が、つながったら変わっていたもの */
export const useReturnedChanges = (): readonly ReturnedChange[] => useExternalStore(useLedger().returned);

export function useLedger(): LedgerStore {
	const ledger = useContext(Context);
	if (!ledger) throw new Error("useLedger は /app/:storeId の中でだけ使えます");
	return ledger;
}

/** その日の台帳。開いた時点で読み込みが始まり、変わるたびに描き直す */
export function useLedgerDay(serviceDate: string): DayView {
	const ledger = useLedger();
	useEffect(() => void ledger.load(serviceDate), [ledger, serviceDate]);
	return useSyncExternalStore(ledger.subscribe, () => ledger.read(serviceDate));
}

export function useSyncStatus(): SyncStatus {
	return useExternalStore(useLedger().status);
}

/**
 * 台帳を変える。共用端末でだれも選ばれていなければ、先に «だれ？» を聞く。
 * 聞いて «やめる» を押されたら null。
 */
export function useSubmit(): (command: LedgerCommand, serviceDate: string) => Promise<SubmitResult | null> {
	const ledger = useLedger();
	const access = useStore();
	const latest = useRef(access);
	latest.current = access;
	const commandText = useCommandText();
	return useCallback(
		async (command, serviceDate) => {
			if (!(await latest.current.requireOperator())) return null;
			// まだ開いていない日の予約（受付管理・顧客の画面から操作したとき）は、その日の台帳を読んでから判定する
			if (!ledger.read(serviceDate).state) await ledger.load(serviceDate);
			const { store, isDemo, needsManager } = latest.current;
			const permission = permissionFor(command);
			if (!needsManager(permission)) return ledger.submit(command, serviceDate);
			return ledger.submitWithApproval(command, serviceDate, (body) =>
				requestStepUp({
					permission,
					method: "POST",
					path: isDemo ? "" : mutationsPath(store.id),
					body,
					what: commandText(command, ledger.read(serviceDate).state),
				}),
			);
		},
		[ledger, commandText],
	);
}

/** サーバーの時計に合わせた今。分が変わるたびに描き直す */
export function useNow(): number {
	const ledger = useLedger();
	const [now, setNow] = useState(ledger.nowMs);
	useEffect(() => {
		// 描いた直後の数ミリ秒の差で更新すると、開いた画面の計算がすべて 2 回になる
		setNow((shown) => (Math.abs(ledger.nowMs() - shown) < 1000 ? shown : ledger.nowMs()));
		const timer = setInterval(() => setNow(ledger.nowMs()), 15_000);
		// 端末の時計のずれは、最初の台帳が届いたときに分かる。次の更新を待つと、先に描いた上部バーだけが古い時刻で数える
		const stop = ledger.subscribe(() =>
			setNow((shown) => (Math.abs(ledger.nowMs() - shown) < 20_000 ? shown : ledger.nowMs())),
		);
		return () => {
			clearInterval(timer);
			stop();
		};
	}, [ledger]);
	return now;
}
/** 店のいまの営業日 */
export function useToday(): string {
	const { store } = useStore();
	const now = useNow();
	return toServiceTime(new Date(now), store.timeZone, store.dayEndHour).serviceDate;
}
