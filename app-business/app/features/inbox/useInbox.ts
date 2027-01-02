import type { InboxEntry, InboxList } from "@shared/contracts/inbox";
import type { InboxKind, LedgerState } from "@shared/domain/ledger/types";
import { useEffect, useReducer, useRef } from "react";
import { useStore } from "../../lib/store";
import { useLedger, useLedgerDay, useSyncStatus, useToday } from "../../offline";
import { useReadPages, useRefresh } from "../guests/request";
import { entriesFromLedger, SECTIONS, withLocal, type SectionKey } from "./sections";

const PAGE = 30;
/** 続けて何件か押したときに、1 件ごとに読み直さない */
const SETTLE_MS = 800;

export type InboxPart = {
	entries: readonly InboxEntry[];
	/** 読み終えていない続きも入れた件数。分からなければ見えている数 */
	count: number;
	isPending: boolean;
	error: unknown;
	hasMore: boolean;
	isLoadingMore: boolean;
	loadMore: () => void;
	retry: () => void;
};

function usePart(
	status: "open" | "done",
	kinds: readonly InboxKind[] | null,
	today: string,
	isLocal: boolean,
): InboxPart {
	const ledger = useLedger();
	const day = useLedgerDay(today);
	const pages = useReadPages<InboxList>("inbox", "/inbox", {
		query: { status, kind: kinds?.join(","), limit: PAGE },
		isEnabled: !isLocal,
	});
	if (isLocal) {
		const entries = day.state ? entriesFromLedger(day.state, status, kinds) : [];
		return {
			entries,
			count: entries.length,
			isPending: !day.state && !day.error,
			error: day.state ? null : day.error,
			hasMore: false,
			isLoadingMore: false,
			loadMore: () => {},
			retry: () => void ledger.load(today),
		};
	}
	const loaded = pages.data?.pages.flatMap((page) => page.items) ?? [];
	const entries = loaded
		.map((entry) => {
			const states = [ledger.read(today).state, entry.reservation && ledger.read(entry.reservation.serviceDate).state];
			return withLocal(
				entry,
				states.filter((state): state is LedgerState => Boolean(state)),
			);
		})
		.filter((entry) => entry.status === status);
	const counts = pages.data?.pages[0]?.openCounts ?? {};
	const total = status === "open" ? (kinds ?? []).reduce((sum, kind) => sum + (counts[kind] ?? 0), 0) : 0;
	return {
		entries,
		count: Math.max(entries.length, total - (loaded.length - entries.length)),
		isPending: pages.isPending,
		error: pages.data ? null : pages.error,
		hasMore: pages.hasNextPage,
		isLoadingMore: pages.isFetchingNextPage,
		loadMore: () => void pages.fetchNextPage(),
		retry: () => void pages.refetch(),
	};
}

/** 受付管理の中身。つながっていれば日をまたいで読み、切れている間は端末にある今日の台帳から出す */
export function useInbox() {
	const { today, isLocal, isOffline } = useInboxSource();
	return {
		today,
		isOffline,
		open: {
			...useAttentionParts(today, isLocal),
			news: usePart("open", SECTIONS.news, today, isLocal),
		} satisfies Record<SectionKey, InboxPart>,
		done: usePart("done", null, today, isLocal),
	};
}

/** 要対応の項目だけ。ホームが、ほかの日の予約の日時とお名前を表示するために使う */
export function useOpenEntries(): ReadonlyMap<string, InboxEntry> {
	const { today, isLocal } = useInboxSource();
	const { reply, check } = useAttentionParts(today, isLocal);
	return new Map([...reply.entries, ...check.entries].map((entry) => [entry.id, entry]));
}

const useAttentionParts = (today: string, isLocal: boolean) => ({
	reply: usePart("open", SECTIONS.reply, today, isLocal),
	check: usePart("open", SECTIONS.check, today, isLocal),
});

/** どこから読むか。台帳が変わったら、一覧も読み直す */
function useInboxSource() {
	const { isDemo } = useStore();
	const ledger = useLedger();
	const today = useToday();
	const { state } = useLedgerDay(today);
	const { connection } = useSyncStatus();
	const refresh = useRefresh();
	// ほかの日の予約を «受ける» と、その日の写しだけが変わる。どの日が変わっても描き直す
	const [, redraw] = useReducer((count: number) => count + 1, 0);
	useEffect(() => {
		const stop = ledger.subscribe(redraw);
		return () => void stop();
	}, [ledger]);
	const seq = state?.seq;
	const lastSeq = useRef(seq);
	useEffect(() => {
		if (seq === undefined || lastSeq.current === seq) return;
		const isFirst = lastSeq.current === undefined;
		lastSeq.current = seq;
		if (isFirst || isDemo) return;
		const timer = setTimeout(() => void refresh("inbox"), SETTLE_MS);
		return () => clearTimeout(timer);
	}, [seq, refresh, isDemo]);
	const isOffline = connection !== "online";
	return { today, isLocal: isDemo || isOffline, isOffline: isOffline && !isDemo };
}
