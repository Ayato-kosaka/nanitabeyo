import { useState } from "react";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatTime } from "../../../lib/time";
import { Button, LinkButton, Notice, showToast } from "../../../ui";
import { useStoreSend } from "../api";
import { FormError } from "../SettingsPage";
import { wizardMessages } from "./messages";
import type { StepProps } from "./steps";

/** 本物の道筋で 1 件入れて、台帳に出ることを自分の目で見てもらう */
export function TrialStep({ storeId, timeZone, setup, onDone }: StepProps) {
	const t = useT(wizardMessages);
	const locale = useLocale();
	const { send, isBusy } = useStoreSend(storeId);
	const [error, setError] = useState<string | null>(null);
	const { trial } = setup;
	const run = async (method: "POST" | "DELETE") => {
		setError(null);
		const result = await send(method, "/setup/trial");
		if (!result.ok) return setError(result.error);
		if (method === "DELETE") {
			showToast({ message: t("trialRemoved") });
			onDone();
		}
	};
	return (
		<div className="flex flex-col gap-5">
			<FormError text={error} />
			<p className="text-body text-ink-3">{t("trialLead")}</p>
			{trial ? (
				<>
					<Notice tone="ok">
						{t("trialDone", {
							date: formatDate(trial.serviceDate, locale),
							time: formatTime(trial.startMs, timeZone),
							tables: trial.tableNames.join("＋"),
						})}
					</Notice>
					<div className="flex flex-wrap gap-2">
						<LinkButton to={`/app/${storeId}/ledger?date=${trial.serviceDate}`}>{t("trialOpen")}</LinkButton>
						<Button isBusy={isBusy} onClick={() => void run("DELETE")}>
							{t("trialRemove")}
						</Button>
					</div>
					<Button variant="primary" size="l" className="self-start" onClick={onDone}>
						{t("next")}
					</Button>
				</>
			) : (
				<Button
					variant="primary"
					size="l"
					className="self-start"
					isBusy={isBusy}
					disabledReason={setup.firstOpening ? null : t("trialNoSlot")}
					onClick={() => void run("POST")}>
					{t("trialCreate")}
				</Button>
			)}
		</div>
	);
}
