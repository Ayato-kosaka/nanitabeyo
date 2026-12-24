import type { PosConnection, PosConnectionOverview } from "@shared/contracts/posConnection";
import { Fragment, useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import {
	Badge,
	Button,
	ConfirmDialog,
	Dialog,
	EmptyState,
	ErrorState,
	Facts,
	Field,
	Input,
	LinkButton,
	Notice,
	Page,
	Section,
	showToast,
	SkeletonRows,
	type BadgeTone,
} from "../../ui";
import { posMessages, posStatusMessages } from "./settings/messages";
import { PosEmbed } from "./settings/PosEmbed";
import { PosKeys } from "./settings/PosKeys";
import { PosTables } from "./settings/PosTables";
import { PosWebhook } from "./settings/PosWebhook";
import { POS_PATH, useMoment, usePosOverview, usePosSend } from "./settings/usePos";

const TONE: Record<PosConnection["status"], BadgeTone> = { active: "ok", paused: "warn", error: "danger" };

/** 設定 > レジ（POS）。接続・接続キー・卓の対応・通知・レジの画面での表示 */
export function PosConnectionPanel() {
	const t = useT(posMessages);
	const { isDemo } = useStore();
	const query = usePosOverview();
	const overview = query.data;
	const connection = overview?.connection;
	return (
		<Page title={t("title")} lead={t("lead")}>
			{isDemo ? (
				<EmptyState title={t("none")} body={t("demo")} />
			) : !overview ? (
				query.isError ? (
					<ErrorState error={query.error} onRetry={() => void query.refetch()} />
				) : (
					<SkeletonRows />
				)
			) : connection ? (
				// 接続し直したら、入力欄を新しい接続の値で作り直す
				<Fragment key={connection.id}>
					<Status overview={overview} connection={connection} />
					<PosKeys keys={connection.keys} />
					<PosWebhook connection={connection} />
					<PosEmbed connection={connection} />
					<PosTables mappings={connection.mappings} tables={overview.tables} />
				</Fragment>
			) : (
				<Unconnected />
			)}
		</Page>
	);
}

function Unconnected() {
	const t = useT(posMessages);
	const { send, isBusy } = usePosSend();
	const [name, setName] = useState<string | null>(null);
	const [isTried, setIsTried] = useState(false);
	const connect = async () => {
		setIsTried(true);
		if (!name?.trim()) return;
		const sent = await send("POST", POS_PATH, { name });
		if (!sent.ok) return;
		setName(null);
		showToast({ message: t("connected") });
	};
	return (
		<>
			<EmptyState
				title={t("none")}
				body={t("noneBody")}
				action={
					<Button variant="primary" onClick={() => setName("")}>
						{t("connect")}
					</Button>
				}
			/>
			<Dialog
				isOpen={name !== null}
				onClose={() => setName(null)}
				title={t("connectTitle")}
				footer={
					<>
						<Button onClick={() => setName(null)}>{t("cancel")}</Button>
						<Button variant="primary" isBusy={isBusy} onClick={() => void connect()}>
							{t("connect")}
						</Button>
					</>
				}>
				<Field
					label={t("name")}
					hint={t("nameHint")}
					isRequired
					error={isTried && !name?.trim() ? t("nameRequired") : null}>
					<Input
						value={name ?? ""}
						maxLength={50}
						autoComplete="off"
						onChange={(event) => setName(event.target.value)}
					/>
				</Field>
			</Dialog>
		</>
	);
}

function Status({
	overview: { autoLeaveMinutes },
	connection,
}: {
	overview: PosConnectionOverview;
	connection: PosConnection;
}) {
	const t = useT(posMessages);
	const status = useT(posStatusMessages);
	const moment = useMoment();
	const { store } = useStore();
	const { send, isBusy } = usePosSend();
	const [asking, setAsking] = useState<"pause" | "disconnect" | null>(null);
	const isPaused = connection.status === "paused";
	const change = async (next: "active" | "paused") => {
		const sent = await send("PATCH", POS_PATH, { status: next });
		setAsking(null);
		if (sent.ok) showToast({ message: t(next === "active" ? "resumed" : "paused") });
	};
	const disconnect = async () => {
		const sent = await send("DELETE", POS_PATH);
		setAsking(null);
		if (sent.ok) showToast({ message: t("disconnected") });
	};
	const at = (ms: number | null) => (ms === null ? t("notYet") : moment(ms));
	return (
		<Section title={t("status")}>
			{connection.status === "error" && (
				<Notice tone="danger" title={t("errorTitle")}>
					<p>{t("errorBody")}</p>
				</Notice>
			)}
			{isPaused && (
				<Notice tone="warn" title={t("pausedTitle")}>
					<p>{t("pausedBody")}</p>
				</Notice>
			)}
			{connection.needsReview > 0 && (
				<Notice
					tone="warn"
					title={t("reviewTitle", { n: connection.needsReview })}
					action={<LinkButton to={`/app/${store.id}/inbox`}>{t("openInbox")}</LinkButton>}>
					<p>{t("reviewBody")}</p>
				</Notice>
			)}
			<p className="flex flex-wrap items-center gap-2 text-body font-bold">
				<span className="min-w-0 break-words">{connection.name}</span>
				<Badge tone={TONE[connection.status]}>{status(connection.status)}</Badge>
				{connection.environment === "test" && <Badge>{t("practice")}</Badge>}
			</p>
			<Facts
				items={[
					{ label: t("lastCalled"), value: at(connection.lastCalledMs) },
					{ label: t("lastDelivered"), value: at(connection.lastDeliveredMs) },
					{ label: t("tickets"), value: t("openTickets", { n: connection.openTickets }) },
					{
						label: t("autoLeave"),
						value: autoLeaveMinutes === null ? t("autoLeaveOff") : t("autoLeaveOn", { n: autoLeaveMinutes }),
					},
				]}
			/>
			<div className="flex flex-wrap gap-2">
				{isPaused ? (
					<Button isBusy={isBusy} onClick={() => void change("active")}>
						{t("resume")}
					</Button>
				) : (
					<Button onClick={() => setAsking("pause")}>{t("pause")}</Button>
				)}
				<Button variant="quiet" onClick={() => setAsking("disconnect")}>
					{t("disconnect")}
				</Button>
			</div>
			<ConfirmDialog
				isOpen={asking !== null}
				onClose={() => setAsking(null)}
				onConfirm={() => void (asking === "pause" ? change("paused") : disconnect())}
				isBusy={isBusy}
				title={t(asking === "pause" ? "pauseTitle" : "disconnectTitle")}
				body={t(asking === "pause" ? "pausedBody" : "disconnectBody")}
				confirmLabel={t(asking === "pause" ? "pause" : "disconnect")}
			/>
		</Section>
	);
}
