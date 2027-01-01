import { VERIFICATION_METHODS, type VerificationReview } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Badge, Facts, Notice } from "../../../ui";
import { methodMessages } from "../messages";
import { opsMessages, rejectNames } from "./messages";
import { DecisionForm, OpenDocument, StoreFacts, useHandledFact, waitedText } from "./parts";

export function VerificationCard({ item }: { item: VerificationReview }) {
	const t = useT(opsMessages);
	const method = useT(methodMessages);
	const reject = useT(rejectNames);
	const handled = useHandledFact();
	const isPending = item.status === "pending";
	// 過去の申請には、現在は提供していない方法の値が残っている
	const known = VERIFICATION_METHODS.find((key) => key === item.method);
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
						{ label: t("method"), value: known ? method(known) : t("methodPast") },
						...(item.websiteUrl
							? [{ label: t("website"), value: <span className="break-all">{item.websiteUrl}</span> }]
							: []),
						...(item.previousCount > 0 ? [{ label: t("previous"), value: t("times", { n: item.previousCount }) }] : []),
						...(item.rejectCode ? [{ label: t("reason"), value: reject(item.rejectCode as "other") }] : []),
						...handled(item.reviewedByName, item.reviewedAt),
					]}
				/>
			</StoreFacts>
			{isPending && item.isTakenByOther && <Notice tone="warn">{t("taken")}</Notice>}
			{isPending && item.isCodePassed && <Notice>{t("codePassed")}</Notice>}
			{item.hasDocument && <OpenDocument verificationId={item.id} />}
			{isPending && <DecisionForm path={`verifications/${item.id}`} storeName={item.store.name} />}
		</>
	);
}
