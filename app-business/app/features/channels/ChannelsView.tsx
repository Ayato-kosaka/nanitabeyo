import type { ChannelConnection, ChannelOverview } from "@shared/contracts/channels";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import {
	Badge,
	Button,
	ConfirmDialog,
	DemoBadge,
	EmptyState,
	ErrorState,
	Facts,
	Notice,
	Page,
	Section,
	showToast,
	SkeletonRows,
	type BadgeTone,
} from "../../ui";
import { useRead, useSend } from "../guests/request";
import { CheckSection } from "./CheckSection";
import { EventList } from "./EventList";
import { MappingSection } from "./MappingSection";
import { channelMessages, connectionMessages } from "./messages";
import { PracticeSitePanel } from "./PracticeSitePanel";
import { useMoment } from "./useMoment";

const TONE: Record<ChannelConnection["status"], BadgeTone> = { active: "ok", paused: "warn", error: "danger" };
const REFRESH_MS = 15_000;

/** グルメサイトとの連携: 始める・止める・いまの状態・受信履歴 */
export function ChannelsView() {
	const t = useT(channelMessages);
	const { can } = useStore();
	const { send, isBusy } = useSend("channels");
	const query = useRead<ChannelOverview>("channels", "/channels", { refetchMs: REFRESH_MS });
	const overview = query.data;
	const connection = overview?.siteController;
	const adapter = overview?.adapters[0];
	const connect = async () => {
		const sent = await send("POST", "/channels/site-controller", { adapter: adapter!.code });
		if (sent.ok) showToast({ message: t("connected") });
	};
	return (
		<Page title={t("title")} lead={t("lead")}>
			{!overview ? (
				query.isError ? (
					<ErrorState error={query.error} onRetry={() => void query.refetch()} />
				) : (
					<SkeletonRows />
				)
			) : connection ? (
				<>
					<Connection connection={connection} />
					<CheckSection connection={connection} />
					<MappingSection />
					{connection.mode === "mock" && <PracticeSitePanel />}
					<EventList />
				</>
			) : adapter ? (
				<EmptyState
					title={t("none")}
					body={can("integration:write") ? t("noneBody") : t("needAdmin")}
					action={
						can("integration:write") && (
							<Button variant="primary" isBusy={isBusy} onClick={() => void connect()}>
								{t("connect")}
							</Button>
						)
					}
				/>
			) : (
				<EmptyState title={t("preparing")} body={t("preparingBody")} />
			)}
		</Page>
	);
}

function Connection({ connection }: { connection: ChannelConnection }) {
	const t = useT(channelMessages);
	const status = useT(connectionMessages);
	const { can } = useStore();
	const at = useMoment();
	const { send, isBusy } = useSend("channels");
	const [asking, setAsking] = useState<"paused" | "disconnected" | null>(null);
	const change = async (next: "active" | "paused" | "disconnected") => {
		const sent = await send("PUT", "/channels/site-controller/status", { status: next });
		setAsking(null);
		if (sent.ok) showToast({ message: t(next === "active" ? "resumed" : next) });
	};
	const count = (n: number) => (n === 0 ? t("noWaiting") : t("count", { n }));
	const moment = (ms: number | null) => (ms === null ? t("notYet") : at(ms));
	const isPaused = connection.status === "paused";
	return (
		<Section title={t("siteController")}>
			{connection.status === "error" && (
				<Notice tone="danger" title={t("errorTitle")}>
					<p>
						{connection.downSinceMs !== null && t("errorSince", { time: at(connection.downSinceMs) })}
						{t("errorBody")}
					</p>
				</Notice>
			)}
			{isPaused && (
				<Notice tone="warn" title={t("pausedTitle")}>
					<p>{t("pausedNote")}</p>
				</Notice>
			)}
			<p className="flex flex-wrap items-center gap-2 text-body font-bold">
				{connection.adapterName}
				<Badge tone={TONE[connection.status]}>{status(connection.status)}</Badge>
				{connection.mode === "mock" && <DemoBadge />}
			</p>
			<Facts
				items={[
					{ label: t("lastReceived"), value: moment(connection.lastReceivedMs) },
					{ label: t("lastSent"), value: moment(connection.lastSentMs) },
					{ label: t("waitingInbound"), value: count(connection.waitingInbound) },
					{ label: t("waitingOutbound"), value: count(connection.waitingOutbound) },
				]}
			/>
			{can("integration:write") ? (
				<div className="flex flex-wrap gap-2">
					{isPaused ? (
						<Button isBusy={isBusy} onClick={() => void change("active")}>
							{t("resume")}
						</Button>
					) : (
						<Button onClick={() => setAsking("paused")}>{t("pause")}</Button>
					)}
					<Button variant="quiet" onClick={() => setAsking("disconnected")}>
						{t("disconnect")}
					</Button>
				</div>
			) : (
				<p className="text-note text-ink-3">{t("needAdmin")}</p>
			)}
			<ConfirmDialog
				isOpen={asking !== null}
				onClose={() => setAsking(null)}
				onConfirm={() => asking && void change(asking)}
				isBusy={isBusy}
				title={t(asking === "disconnected" ? "disconnectTitle" : "pauseTitle")}
				body={t(asking === "disconnected" ? "disconnectBody" : "pauseBody")}
				confirmLabel={t(asking === "disconnected" ? "disconnect" : "pause")}
			/>
		</Section>
	);
}
