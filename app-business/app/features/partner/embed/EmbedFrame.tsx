import type { EmbedSession } from "@shared/contracts/posConnection";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { useExternalStore } from "../../../lib/externalStore";
import { useT } from "../../../lib/i18n";
import { StoreProvider, useStore } from "../../../lib/store";
import { formatTime } from "../../../lib/time";
import { LedgerProvider, useLedger, useReasonText, useSyncStatus } from "../../../offline";
import { useCommandText } from "../../../offline/commandText";
import { Button, Dialog, EmptyState, showToast } from "../../../ui";
import { onHostMessage, postToHost } from "./host";
import { embedPathOf } from "./links";
import { memoryDisk } from "./memoryDisk";
import { embedMessages } from "./messages";
import { useEmbedState } from "./session";

/** ログインの無い枠なので、変更の知らせ（Realtime）は届かない。短い間隔で続きを取りに行く */
const POLL_MS = 10_000;

/**
 * POS の画面の中の枠。左のメニュー・ログアウトは出さず、店舗と権限と台帳だけを用意する。
 * オフラインの間は «見る» 権限だけにする。端末に残さないので、押した操作が画面と一緒に消えるため。
 */
export function EmbedFrame({ children }: { children: ReactNode }) {
	const state = useEmbedState();
	const t = useT(embedMessages);
	if (state.status === "open") return <OpenFrame session={state.session}>{children}</OpenFrame>;
	const session = state.status === "ended" ? state.session : null;
	return (
		<EmptyState
			title={session ? t("endedTitle") : t("failedTitle")}
			body={session ? t("endedBody") : t("expired")}
			action={session && <CloseButton session={session} />}
		/>
	);
}

export function CloseButton({ session }: { session: EmbedSession }) {
	const t = useT(embedMessages);
	return (
		<Button size="l" onClick={() => postToHost({ type: "close" }, session.parentOrigin)}>
			{t("close")}
		</Button>
	);
}

function OpenFrame({ session, children }: { session: EmbedSession; children: ReactNode }) {
	const [isConnected, setIsConnected] = useState(true);
	const [ownerId] = useState(() => `embed:${crypto.randomUUID()}`);
	const store = useMemo(
		() =>
			isConnected
				? session.store
				: { ...session.store, permissions: session.store.permissions.filter((item) => item.includes(":read")) },
		[session.store, isConnected],
	);
	return (
		<StoreProvider store={store} stores={[store]} userId={null} userName={session.staffName ?? session.posName}>
			<LedgerProvider ownerId={ownerId} createDisk={memoryDisk}>
				<StoreLinks>
					<Content session={session} onConnection={setIsConnected}>
						{children}
					</Content>
				</StoreLinks>
			</LedgerProvider>
		</StoreProvider>
	);
}

/** 台帳の部品が持つ /app/… へのリンクを、この枠の中の画面に付け替える */
function StoreLinks({ children }: { children: ReactNode }) {
	const navigate = useNavigate();
	const { key } = useLocation();
	const opened = useRef(key);
	const { session } = useOpenSession();
	const onClick = (event: MouseEvent) => {
		const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
		if (!link || link.origin !== location.origin || !link.pathname.startsWith("/app/")) return;
		event.preventDefault();
		event.stopPropagation();
		const to = embedPathOf(link);
		if (to === "back") {
			// 最初に開いた画面には、戻る先が無い
			if (key === opened.current) postToHost({ type: "close" }, session.parentOrigin);
			else void navigate(-1);
		} else if (to) void navigate(to);
	};
	return <div onClickCapture={onClick}>{children}</div>;
}

export function useOpenSession(): { session: EmbedSession } {
	const state = useEmbedState();
	if (state.status !== "open") throw new Error("useOpenSession は EmbedFrame の中でだけ使えます");
	return state;
}

function Content({
	session,
	onConnection,
	children,
}: {
	session: EmbedSession;
	onConnection: (isConnected: boolean) => void;
	children: ReactNode;
}) {
	const ledger = useLedger();
	const { connection } = useSyncStatus();
	const { parentOrigin } = session;
	const content = useRef<HTMLDivElement>(null);
	useEffect(() => onConnection(connection === "online"), [connection, onConnection]);
	useEffect(() => {
		const sync = () => void (document.visibilityState === "visible" && ledger.requestSync());
		const timer = setInterval(sync, POLL_MS);
		const stop = onHostMessage(parentOrigin, (message) => {
			if (message.type === "refresh") void ledger.requestSync();
		});
		return () => {
			clearInterval(timer);
			stop();
		};
	}, [ledger, parentOrigin]);
	useEffect(() => postToHost({ type: "ready", version: 1 }, parentOrigin), [parentOrigin]);
	useEffect(() => {
		const watcher = new ResizeObserver(([entry]) =>
			postToHost({ type: "resize", height: Math.ceil(entry!.contentRect.height) }, parentOrigin),
		);
		watcher.observe(content.current!);
		return () => watcher.disconnect();
	}, [parentOrigin]);
	useSavedNotices(parentOrigin);
	return (
		<div ref={content}>
			<Strips />
			<Rejected />
			{children}
		</div>
	);
}

/** サーバーに届いた予約を、POS に知らせる（ID だけ） */
function useSavedNotices(parentOrigin: string | null) {
	const ledger = useLedger();
	useEffect(() => {
		let before = ledger.unsent.get();
		return ledger.unsent.subscribe(() => {
			const now = ledger.unsent.get();
			const rejected = new Set(ledger.rejected.get().map((item) => JSON.stringify(item.command)));
			for (const id of before.keys()) {
				if (now.has(id) || [...rejected].some((command) => command.includes(id))) continue;
				postToHost({ type: "reservation.saved", reservationId: id }, parentOrigin);
			}
			before = now;
		});
	}, [ledger, parentOrigin]);
}

function Strips() {
	const t = useT(embedMessages);
	const { store } = useStore();
	const ledger = useLedger();
	const { connection, syncedMs, pendingCount } = useSyncStatus();
	if (connection === "online") return null;
	const time = syncedMs === null ? null : formatTime(syncedMs, store.timeZone, store.dayEndHour);
	return (
		<div
			role="status"
			data-testid="embed-offline"
			className="flex min-h-12 items-center gap-3 border-b border-line-strong bg-surface-3 pr-1 pl-4 text-note">
			<p className="flex min-w-0 flex-1 flex-col py-1.5">
				<strong>
					{pendingCount > 0
						? t("sending", { n: pendingCount })
						: time === null
							? t("offlineStripNoTime")
							: t(connection === "server_down" ? "serverStrip" : "offlineStrip", { time })}
				</strong>
				<span>{t("offlineHint")}</span>
			</p>
			<Button variant="quiet" onClick={() => void ledger.requestSync()}>
				{t("reconnect")}
			</Button>
		</div>
	);
}

/** 押したあとにサーバーが断った操作。画面は元に戻っているので、何が入らなかったかを必ず見てもらう */
function Rejected() {
	const t = useT(embedMessages);
	const ledger = useLedger();
	const items = useExternalStore(ledger.rejected);
	const commandText = useCommandText();
	const reasonText = useReasonText();
	useEffect(() => {
		const stop = ledger.onNotice((notice) => {
			if (notice.kind === "conflict") showToast({ message: t("conflict"), tone: "failed" });
		});
		return () => void stop();
	}, [ledger, t]);
	const dismiss = () => {
		for (const { mutationId } of items) void ledger.dismissRejected(mutationId);
	};
	return (
		<Dialog
			isOpen={items.length > 0}
			onClose={dismiss}
			title={t("rejectedTitle")}
			footer={
				<Button variant="primary" onClick={dismiss}>
					{t("confirm")}
				</Button>
			}>
			<ul className="divide-y divide-line">
				{items.map((item) => {
					const { state } = ledger.read(item.serviceDate);
					return (
						<li key={item.mutationId} className="py-2">
							<p className="font-semibold">{commandText(item.command, state)}</p>
							{item.outcome?.reason && (
								<p className="text-note text-danger">{reasonText(item.outcome.reason, state)}</p>
							)}
						</li>
					);
				})}
			</ul>
		</Dialog>
	);
}
