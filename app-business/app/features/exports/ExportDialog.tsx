import { type ExportFile, type ExportKind, MAX_EXPORT_DAYS } from "@shared/contracts/exports";
import type { Span } from "@shared/domain/analytics";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch, isApiError, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { addDays } from "../../lib/time";
import { useToday } from "../../offline";
import { Button, Dialog, Field, Input, Notice, showToast } from "../../ui";
import { saveFile } from "../org/saveFile";
import { exportKindMessages, exportMessages } from "./messages";

const DEFAULT_DAYS = 30;

/** 期間と理由を聞いて、CSV を 1 つ保存する */
export function ExportDialog({
	kind,
	period,
	hasPeriod,
	isPersonal,
	onClose,
}: {
	kind: ExportKind;
	/** 開いたときに入れておく期間。省くと直近 30 日 */
	period: Span | null;
	hasPeriod: boolean;
	isPersonal: boolean;
	onClose: () => void;
}) {
	const t = useT(exportMessages);
	const kindText = useT(exportKindMessages);
	const { store, can } = useStore();
	const today = useToday();
	const client = useQueryClient();
	const [from, setFrom] = useState(() => period?.from ?? addDays(today, 1 - DEFAULT_DAYS));
	const [to, setTo] = useState(period?.to ?? today);
	const [reason, setReason] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const [isBusy, setIsBusy] = useState(false);
	const isTooLong = hasPeriod && to > addDays(from, MAX_EXPORT_DAYS - 1);
	const needsReason = reason.trim() === "";

	const run = async () => {
		setHasTried(true);
		setFailure(null);
		if (needsReason || isTooLong) return;
		setIsBusy(true);
		try {
			const { csv, rowCount } = await apiFetch<ExportFile>(storePath(store.id, `/exports/${kind}`), {
				method: "POST",
				body: { reason: reason.trim(), ...(hasPeriod && { from, to }) },
			});
			const days = hasPeriod ? `${from}_${to}` : today;
			saveFile(csv, "text/csv;charset=utf-8", `${kindText(kind)}_${days}.csv`.replace(/[\\/:*?"<>|]/g, "_"));
			showToast({ message: rowCount === 0 ? t("empty") : t("done", { n: rowCount.toLocaleString("en-US") }) });
			void client.invalidateQueries({ queryKey: ["exports", store.id] });
			onClose();
		} catch (error) {
			setFailure(failureOf(error));
		} finally {
			setIsBusy(false);
		}
	};
	const failureOf = (error: unknown): string | null => {
		if (!isApiError(error)) return t("unknown");
		// 本人が二段階認証の画面を閉じただけなら、失敗として見せない
		if (error.kind === "aborted" || (error.code ?? "").startsWith("SECOND_FACTOR")) return null;
		if (error.code === "EXPORT_TOO_LARGE") {
			return t("tooLarge", {
				n: Number((error.details as { maxRows?: number } | undefined)?.maxRows ?? 0).toLocaleString("en-US"),
			});
		}
		if (error.kind === "offline") return t("offline");
		if (error.kind === "rate_limited") return t("tooMany");
		return ["server", "timeout", "maintenance"].includes(error.kind) ? t("server") : t("unknown");
	};

	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("dialogTitle", { kind: kindText(kind) })}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void run()}>
					{t("run")}
				</Button>
			}>
			{failure && (
				<div role="alert">
					<Notice tone="danger">
						<p>{failure}</p>
					</Notice>
				</div>
			)}
			<p className="text-body text-ink-2">{kindText(`${kind}_body`)}</p>
			{isPersonal && (
				<Notice tone="warn">
					<p>{t("notifyOwners")}</p>
				</Notice>
			)}
			{hasPeriod && kind !== "analytics" && !can("analytics:read_sales") && (
				<p className="text-note text-ink-3">{t("salesHidden")}</p>
			)}
			{hasPeriod && (
				<div className="grid grid-cols-2 gap-3">
					<Field label={t("from")} error={isTooLong ? t("tooLong") : null}>
						<Input
							type="date"
							value={from}
							max={to}
							onChange={({ target }) => {
								if (!target.value) return;
								setFrom(target.value);
								if (target.value > to) setTo(target.value);
							}}
						/>
					</Field>
					<Field label={t("to")}>
						<Input
							type="date"
							value={to}
							min={from}
							onChange={({ target }) => {
								if (!target.value) return;
								setTo(target.value);
								if (target.value < from) setFrom(target.value);
							}}
						/>
					</Field>
				</div>
			)}
			<Field
				label={t("reason")}
				hint={t("reasonHint")}
				isRequired
				error={hasTried && needsReason ? t("needReason") : null}>
				<Input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
			</Field>
		</Dialog>
	);
}
