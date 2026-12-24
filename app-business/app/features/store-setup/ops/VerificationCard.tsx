import { useState } from "react";
import type { VerificationReview } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Badge, Button, Facts, Notice } from "../../../ui";
import { useSettingsSend } from "../api";
import { methodMessages } from "../messages";
import { FormError } from "../SettingsPage";
import { opsMessages, rejectNames } from "./messages";
import { DecisionForm, StoreFacts, waitedText } from "./parts";

export function VerificationCard({ item }: { item: VerificationReview }) {
	const t = useT(opsMessages);
	const method = useT(methodMessages);
	const reject = useT(rejectNames);
	const { sendTo, isBusy } = useSettingsSend();
	const [error, setError] = useState<string | null>(null);
	const openDocument = async () => {
		setError(null);
		// 返事を待ってから開くと、ブラウザが «勝手に開く窓» とみなして止める。先に開いておいて行き先を入れる
		const view = open("", "_blank");
		if (view) view.opener = null;
		const result = await sendTo<{ url: string }>("GET", `/v1/admin/verifications/${item.id}/document`, undefined, {
			isReadOnly: true,
		});
		if (result.ok && view) view.location.href = result.data.url;
		else {
			view?.close();
			if (!result.ok) setError(result.error);
		}
	};
	const isPending = item.status === "pending";
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-section font-bold break-words">{item.store.name}</h2>
				{isPending ? (
					<span className="text-note font-semibold">{t("waited", { text: waitedText(item.createdAt, t) })}</span>
				) : (
					<Badge tone={item.status === "approved" ? "ok" : item.status === "rejected" ? "danger" : "neutral"}>
						{t(item.status as "approved")}
					</Badge>
				)}
			</div>
			<StoreFacts store={item.store}>
				<Facts
					items={[
						{ label: t("method"), value: method(item.method as "document") },
						...(item.websiteUrl
							? [{ label: t("website"), value: <span className="break-all">{item.websiteUrl}</span> }]
							: []),
						...(item.previousCount > 0 ? [{ label: t("previous"), value: t("times", { n: item.previousCount }) }] : []),
						...(item.rejectCode ? [{ label: t("reason"), value: reject(item.rejectCode as "other") }] : []),
					]}
				/>
			</StoreFacts>
			{isPending && item.isTakenByOther && <Notice tone="warn">{t("taken")}</Notice>}
			{isPending && item.isCodePassed && <Notice>{t("codePassed")}</Notice>}
			{item.hasDocument && (
				<div className="flex flex-col gap-1">
					<Button className="self-start" isBusy={isBusy} onClick={() => void openDocument()}>
						{t("openDocument")}
					</Button>
					<p className="text-note text-ink-3">{t("opening")}</p>
					<FormError text={error} />
				</div>
			)}
			{isPending && <DecisionForm path={`verifications/${item.id}`} storeName={item.store.name} />}
		</>
	);
}
