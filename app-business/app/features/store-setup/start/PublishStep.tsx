import { Check, Circle } from "lucide-react";
import { useState } from "react";
import type { StoreLinks } from "@shared/contracts/stores";
import { PUBLISH_CHECK_STEP, type SetupStep } from "@shared/domain/storeSetup";
import { cx } from "../../../lib/cx";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatMinute } from "../../../lib/time";
import { Button, LinkButton, List, Notice } from "../../../ui";
import { useSettingsQuery, useStoreSend } from "../api";
import { QrCode } from "../links/QrCode";
import { UrlRow } from "../links/UrlRow";
import { bookingUrl } from "../links/urls";
import { FormError } from "../SettingsPage";
import { publishCheckNames, wizardMessages } from "./messages";
import type { StepProps } from "./steps";

export function PublishStep({
	storeId,
	setup,
	onOpenStep,
}: Omit<StepProps, "onDone"> & { onOpenStep: (step: SetupStep) => void }) {
	const t = useT(wizardMessages);
	const check = useT(publishCheckNames);
	const locale = useLocale();
	const { send, isBusy } = useStoreSend(storeId);
	const [error, setError] = useState<string | null>(null);
	const { publish, firstOpening } = setup;
	const missing = publish.checks.filter((item) => !item.isOk).length;
	if (publish.isPublished) return <Published storeId={storeId} />;
	const submit = async () => {
		setError(null);
		const result = await send("POST", "/setup/publish");
		if (!result.ok) setError(result.error);
	};
	return (
		<div className="flex flex-col gap-5">
			<FormError text={error} />
			<p className="text-body text-ink-3">{t("publishLead")}</p>
			<List label={t("publish")}>
				{publish.checks.map((item) => {
					const step = PUBLISH_CHECK_STEP[item.check];
					const Icon = item.isOk ? Check : Circle;
					return (
						<li key={item.check} className="relative flex min-h-13 items-center gap-3 py-1.5">
							<Icon aria-hidden className={cx("size-5 shrink-0", item.isOk ? "text-ok" : "text-ink-3")} />
							<span className={cx("flex-1 text-body", !item.isOk && "font-semibold")}>
								{check(item.check)}
								<span className="sr-only">{item.isOk ? t("done") : t("todo")}</span>
							</span>
							{!item.isOk && step && <Button onClick={() => onOpenStep(step)}>{t("publishFix")}</Button>}
						</li>
					);
				})}
			</List>
			{firstOpening && (
				<p className="text-body">
					{t("first", {
						date: formatDate(firstOpening.serviceDate, locale),
						time: formatMinute(firstOpening.minute),
					})}
				</p>
			)}
			<Button
				variant="primary"
				size="l"
				className="self-start"
				isBusy={isBusy}
				disabledReason={publish.canPublish ? null : t("publishNot", { n: missing })}
				onClick={() => void submit()}>
				{t("publish")}
			</Button>
		</div>
	);
}

function Published({ storeId }: { storeId: string }) {
	const t = useT(wizardMessages);
	const links = useSettingsQuery<StoreLinks>(storeId, "/booking-links");
	const url = links.data?.slug ? bookingUrl(links.data.slug) : null;
	return (
		<div className="flex flex-col gap-5">
			<Notice tone="ok" title={t("publishedTitle")}>
				{t("publishedBody")}
			</Notice>
			{url && (
				<div className="flex flex-col gap-3">
					<h3 className="text-body font-semibold">{t("bookingPage")}</h3>
					<UrlRow url={url} openLabel={t("open")} />
					<QrCode url={url} label={t("bookingPage")} className="size-44" />
				</div>
			)}
			{links.data && !url && <p className="text-body">{t("needSlug")}</p>}
			<div className="flex flex-wrap gap-2">
				<LinkButton variant="primary" to={`/app/${storeId}/ledger`}>
					{t("openLedger")}
				</LinkButton>
				<LinkButton to={`/app/${storeId}/links`}>{t("openLinks")}</LinkButton>
			</div>
		</div>
	);
}
