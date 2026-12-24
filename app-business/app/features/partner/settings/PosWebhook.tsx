import {
	updatePosInput,
	type PosConnection,
	type PosDelivery,
	type PosWebhookSecret,
} from "@shared/contracts/posConnection";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { Badge, Button, ConfirmDialog, Field, Input, Section, showToast, Table, type BadgeTone } from "../../../ui";
import { deliveryKindMessages, deliveryStatusMessages, posMessages } from "./messages";
import { SecretDialog } from "./SecretDialog";
import { POS_PATH, useMoment, usePosSend } from "./usePos";

const TONE: Record<PosDelivery["status"], BadgeTone> = { pending: "warn", sent: "ok", failed: "danger" };

export function PosWebhook({ connection }: { connection: PosConnection }) {
	const t = useT(posMessages);
	const { send, isBusy } = usePosSend();
	const saved = connection.webhookUrl ?? "";
	const [url, setUrl] = useState(saved);
	const [error, setError] = useState<string | null>(null);
	const [secret, setSecret] = useState<string | null>(null);
	const [isRotating, setIsRotating] = useState(false);
	const save = async () => {
		const webhookUrl = url.trim() || null;
		if (!updatePosInput.safeParse({ webhookUrl }).success) return setError(t("urlInvalid"));
		setError(null);
		const sent = await send("PATCH", POS_PATH, { webhookUrl });
		if (sent.ok) showToast({ message: t("saved") });
	};
	const ping = async () => {
		const sent = await send("POST", `${POS_PATH}/ping`);
		if (sent.ok) showToast({ message: t("pinged") });
	};
	const show = async () => {
		const sent = await send<PosWebhookSecret>("POST", `${POS_PATH}/webhook-secret`, undefined, { isReadOnly: true });
		if (sent.ok) setSecret(sent.data.secret);
	};
	const rotate = async () => {
		const sent = await send<PosWebhookSecret>("POST", `${POS_PATH}/webhook-secret/rotate`);
		setIsRotating(false);
		if (!sent.ok) return;
		setSecret(sent.data.secret);
		showToast({ message: t("rotated") });
	};
	return (
		<Section title={t("webhook")} description={t("webhookLead")}>
			<Field label={t("webhookUrl")} hint={t("webhookHint")} error={error}>
				<Input
					type="url"
					inputMode="url"
					autoComplete="off"
					placeholder="https://"
					value={url}
					onChange={(event) => setUrl(event.target.value)}
				/>
			</Field>
			<div className="flex flex-wrap gap-2">
				<Button variant="primary" isBusy={isBusy} onClick={() => void save()}>
					{t("save")}
				</Button>
				{saved && <Button onClick={() => void ping()}>{t("ping")}</Button>}
				<Button variant="quiet" onClick={() => void show()}>
					{t("secret")}
				</Button>
			</div>
			<h3 className="pt-3 text-body font-bold">{t("deliveries")}</h3>
			<Deliveries deliveries={connection.deliveries} />
			<SecretDialog
				title={t("secretTitle")}
				body={t("secretBody")}
				secret={isRotating ? null : secret}
				onClose={() => setSecret(null)}
				action={
					<Button variant="quiet" className="self-start" onClick={() => setIsRotating(true)}>
						{t("rotate")}
					</Button>
				}
			/>
			<ConfirmDialog
				isOpen={isRotating}
				onClose={() => setIsRotating(false)}
				onConfirm={() => void rotate()}
				isBusy={isBusy}
				title={t("rotateTitle")}
				body={t("rotateBody")}
				confirmLabel={t("rotate")}
			/>
		</Section>
	);
}

function Deliveries({ deliveries }: { deliveries: readonly PosDelivery[] }) {
	const t = useT(posMessages);
	const kind = useT(deliveryKindMessages);
	const status = useT(deliveryStatusMessages);
	const moment = useMoment();
	if (deliveries.length === 0) return <p className="text-body text-ink-3">{t("noDeliveries")}</p>;
	return (
		<Table<PosDelivery>
			caption={t("deliveries")}
			rows={deliveries}
			rowKey={(row) => row.id}
			columns={[
				{ key: "kind", header: t("deliveryKind"), isTitle: true, cell: (row) => kind(row.kind) },
				{ key: "at", header: t("deliveryAt"), cell: (row) => moment(row.sentMs ?? row.createdMs) },
				{
					key: "status",
					header: t("deliveryStatus"),
					cell: (row) => (
						<span className="flex flex-wrap items-center gap-2">
							<Badge tone={TONE[row.status]}>{status(row.status)}</Badge>
							<span className="text-note text-ink-3">
								{[
									row.attempts > 1 && t("attempts", { n: row.attempts }),
									row.status !== "sent" && row.statusCode !== null && `HTTP ${row.statusCode}`,
									row.attempts > 0 && row.nextAttemptMs !== null && t("nextAttempt", { at: moment(row.nextAttemptMs) }),
								]
									.filter(Boolean)
									.join(" / ")}
							</span>
						</span>
					),
				},
			]}
		/>
	);
}
