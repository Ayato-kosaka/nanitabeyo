import { IS_STORE_AD_TERMS_PUBLISHED, STORE_AD_TERMS } from "@shared/domain/ads/storeTerms";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Checkbox, Dialog } from "../../ui";
import { adsMessages } from "./messages";

const TERMS = ["agreeLabel", "agreeDemands", "agreeExcerpt"] as const;

/** 審査への提出。広告の表示と依頼の条件に、提出のたびに同意を得る（条件の版は CAMPAIGN_TERMS_VERSION） */
export function SubmitDialog({
	isBusy,
	onClose,
	onSubmit,
}: {
	isBusy: boolean;
	onClose: () => void;
	onSubmit: () => void;
}) {
	const t = useT(adsMessages);
	const [isAgreed, setIsAgreed] = useState(false);
	const [hasError, setHasError] = useState(false);
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("submitTitle")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => (isAgreed ? onSubmit() : setHasError(true))}>
					{t("agreeSubmit")}
				</Button>
			}>
			<p className="text-body text-ink-2">{t("submitBody")}</p>
			<section className="flex flex-col gap-2">
				<h3 className="text-body font-semibold">{t("agreeTitle")}</h3>
				<ul className="flex list-disc flex-col gap-1.5 pl-5 text-body text-ink-2">
					{TERMS.map((term) => (
						<li key={term}>{t(term)}</li>
					))}
					{IS_STORE_AD_TERMS_PUBLISHED && STORE_AD_TERMS.map((term) => <li key={term}>{term}</li>)}
				</ul>
			</section>
			<div>
				<Checkbox
					label={t("agree")}
					checked={isAgreed}
					onChange={(next) => {
						setIsAgreed(next);
						setHasError(false);
					}}
				/>
				{hasError && (
					<p role="alert" className="text-note text-danger">
						{t("agreeRequired")}
					</p>
				)}
			</div>
		</Dialog>
	);
}
