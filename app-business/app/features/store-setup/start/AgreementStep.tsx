import { useState } from "react";
import type { AgreementDocument } from "@shared/contracts/stores";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import { useMe } from "../../../lib/store";
import { Button, Checkbox, Field, Input, Notice } from "../../../ui";
import { useSettingsQuery, useStoreSend } from "../api";
import { dateOf } from "../dates";
import { FormError, Loaded } from "../SettingsPage";
import { wizardMessages } from "./messages";
import type { StepProps } from "./steps";

export function AgreementStep(props: StepProps) {
	const documents = useSettingsQuery<AgreementDocument[]>(props.storeId, "/setup/agreements");
	return <Loaded query={documents}>{(data) => <Agreement {...props} documents={data} />}</Loaded>;
}

function Agreement({ storeId, timeZone, onDone, documents }: StepProps & { documents: AgreementDocument[] }) {
	const t = useT(wizardMessages);
	const locale = useLocale();
	const me = useMe();
	const { send, isBusy } = useStoreSend(storeId);
	const [signerName, setSignerName] = useState(me.data?.user.name ?? "");
	const [isAuthorized, setIsAuthorized] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const signed = documents.every((document) => document.agreedAt) ? documents[0] : undefined;
	const submit = async () => {
		setError(null);
		const result = await send("POST", "/setup/agreements", {
			documents: documents.map(({ kind, version }) => ({ kind, version })),
			signerName: signerName.trim(),
			isAuthorized: true,
		});
		if (result.ok) onDone();
		else setError(result.error);
	};
	return (
		<div className="flex flex-col gap-5">
			<FormError text={error} />
			{documents.some((document) => document.version.endsWith("draft")) && <Notice>{t("agreementDraft")}</Notice>}
			<div className="divide-y divide-line border-y border-line">
				{documents.map((document) => (
					<details key={document.kind} className="group">
						<summary className="flex min-h-13 cursor-pointer items-center justify-between gap-3 py-2 text-body font-semibold">
							{t("agreementRead", { title: document.title })}
							<span aria-hidden className="text-ink-3 group-open:rotate-90">
								›
							</span>
						</summary>
						<div className="flex max-w-read flex-col gap-2 pb-4 text-body text-ink-2">
							{document.body.split("\n").map((paragraph) => (
								<p key={paragraph}>{paragraph}</p>
							))}
						</div>
					</details>
				))}
			</div>
			{signed ? (
				<>
					<Notice tone="ok">
						{t("agreed", {
							date: formatDate(dateOf(signed.agreedAt!, timeZone), locale),
							name: signed.signerName ?? "",
						})}
					</Notice>
					<Button variant="primary" size="l" className="self-start" onClick={onDone}>
						{t("next")}
					</Button>
				</>
			) : (
				<>
					<Field label={t("signer")} hint={t("signerHint")}>
						<Input value={signerName} maxLength={100} onChange={(event) => setSignerName(event.target.value)} />
					</Field>
					<Checkbox label={t("authorized")} checked={isAuthorized} onChange={setIsAuthorized} />
					<Button
						variant="primary"
						size="l"
						className="self-start"
						isBusy={isBusy}
						disabledReason={signerName.trim() === "" ? t("signer") : isAuthorized ? null : t("needAuthorized")}
						onClick={() => void submit()}>
						{t("agree")}
					</Button>
				</>
			)}
		</div>
	);
}
