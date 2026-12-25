import { useState } from "react";
import type { OrganizationAgreement } from "@shared/contracts/company";
import { useT } from "../../lib/i18n";
import { useMe } from "../../lib/store";
import { Badge, Button, Field, Input, Notice, Section, showToast } from "../../ui";
import { orgPath, useSend } from "./api";
import { companyMessages } from "./companyMessages";
import type { useWhen } from "./when";

export function AgreementsSection({
	organizationId,
	agreements,
	canSign,
	when,
}: {
	organizationId: string;
	agreements: readonly OrganizationAgreement[];
	canSign: boolean;
	when: ReturnType<typeof useWhen>;
}) {
	const t = useT(companyMessages);
	const me = useMe();
	const { send, isBusy } = useSend();
	const [signerName, setSignerName] = useState(me.data?.user.name ?? "");
	const [error, setError] = useState<string | null>(null);
	const waiting = agreements.filter((item) => !item.agreedAt);
	const sign = async () => {
		setError(null);
		const result = await send("POST", orgPath(organizationId, "/agreements"), {
			signerName: signerName.trim(),
			documents: waiting.map(({ kind, version }) => ({ kind, version })),
		});
		if (result.ok) showToast({ message: t("agreeDone") });
		else setError(result.error);
	};
	return (
		<Section title={t("agreements")}>
			{waiting.some((item) => item.isUpdated) && <Notice tone="warn">{t("updatedNote")}</Notice>}
			{agreements.some((item) => item.version.endsWith("draft")) && <Notice>{t("draft")}</Notice>}
			<div className="divide-y divide-line border-y border-line">
				{agreements.map((item) => (
					<details key={item.kind} className="group">
						<summary className="flex min-h-14 cursor-pointer items-center justify-between gap-3 py-2">
							<span className="flex flex-col">
								<span className="flex flex-wrap items-center gap-2 text-body font-semibold">
									{t("read", { title: item.title })}
									{item.isUpdated && <Badge tone="warn">{t("updatedBadge")}</Badge>}
								</span>
								<span className="text-note text-ink-3">
									{item.agreedAt
										? t("agreed", { date: when.date(item.agreedAt), name: item.signerName ?? "" })
										: t("notAgreed")}
								</span>
							</span>
							<span aria-hidden className="text-ink-3 group-open:rotate-90">
								›
							</span>
						</summary>
						<div className="flex max-w-read flex-col gap-2 pb-4 text-body text-ink-2">
							{item.body.split("\n").map((paragraph, index) => (
								<p key={index}>{paragraph}</p>
							))}
						</div>
					</details>
				))}
			</div>
			{waiting.length > 0 &&
				(canSign ? (
					<div className="flex flex-col gap-4 pt-2">
						{error && (
							<div role="alert">
								<Notice tone="danger">{error}</Notice>
							</div>
						)}
						<Field label={t("signer")} className="max-w-80">
							<Input value={signerName} maxLength={100} onChange={(event) => setSignerName(event.target.value)} />
						</Field>
						<Button
							variant="primary"
							className="self-start"
							isBusy={isBusy}
							disabledReason={signerName.trim() === "" ? t("needSigner") : null}
							onClick={() => void sign()}>
							{t("agree")}
						</Button>
					</div>
				) : (
					<p className="text-note text-ink-3">{t("ownerSigns")}</p>
				))}
		</Section>
	);
}
