import { useState } from "react";
import type { SupportThreadDetail } from "@shared/contracts/alerts";
import { ssoRequestInput, type SsoStatus } from "@shared/contracts/company";
import { useT } from "../../lib/i18n";
import {
	Badge,
	Button,
	ErrorState,
	Facts,
	Field,
	FormStack,
	Input,
	LinkButton,
	Notice,
	Section,
	Select,
	Sheet,
	showToast,
	SkeletonRows,
	Textarea,
} from "../../ui";
import { orgPath, usePeopleQuery, useSend } from "./api";
import { companyMessages } from "./companyMessages";

type Provider = "entra" | "google" | "okta" | "other";
const STATUS = { testing: "ssoTesting", active: "ssoActive", disabled: "ssoDisabled" } as const;

/** 接続の登録には相手の会社の設定も要るので、画面からは相談を受け、運営が登録する */
export function SsoSection({ organizationId, canRequest }: { organizationId: string; canRequest: boolean }) {
	const t = useT(companyMessages);
	const sso = usePeopleQuery<SsoStatus>(orgPath(organizationId, "/sso"));
	const [isOpen, setIsOpen] = useState(false);
	if (sso.isPending) return <SkeletonRows count={2} />;
	if (!sso.data) return <ErrorState error={sso.error} onRetry={() => void sso.refetch()} />;
	const { connection, request } = sso.data;
	return (
		<Section title={t("ssoSection")} description={t("ssoHint")}>
			{connection && (
				<>
					<Facts
						items={[
							{
								label: t("ssoStatus"),
								value: (
									<Badge tone={connection.status === "active" ? "ok" : "neutral"}>{t(STATUS[connection.status])}</Badge>
								),
							},
							{ label: t("ssoDomain"), value: connection.domains.join("、") },
						]}
					/>
					{connection.status !== "disabled" && <p className="text-note text-ink-3">{t("ssoLoginHint")}</p>}
				</>
			)}
			{request ? (
				<Notice action={<LinkButton to={`/app/help?thread=${request.threadId}`}>{t("ssoOpenThread")}</LinkButton>}>
					{t("ssoRequested", { code: request.code })}
				</Notice>
			) : (
				!connection && (
					<>
						<p className="text-body">{t("ssoNone")}</p>
						{canRequest && (
							<div>
								<Button onClick={() => setIsOpen(true)}>{t("ssoAsk")}</Button>
							</div>
						)}
					</>
				)
			)}
			{isOpen && <SsoSheet organizationId={organizationId} onClose={() => setIsOpen(false)} />}
		</Section>
	);
}

function SsoSheet({ organizationId, onClose }: { organizationId: string; onClose: () => void }) {
	const t = useT(companyMessages);
	const { send, isBusy } = useSend();
	const [provider, setProvider] = useState<Provider>("entra");
	const [domains, setDomains] = useState("");
	const [note, setNote] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const parsed = ssoRequestInput.safeParse({
		provider,
		domains: domains
			.normalize("NFKC")
			.split(/[、,\s]+/)
			.filter(Boolean),
		note,
	});
	const submit = async () => {
		setHasTried(true);
		setError(null);
		if (!parsed.success) return;
		const result = await send<SupportThreadDetail>("POST", orgPath(organizationId, "/sso/requests"), parsed.data);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("ssoSent", { code: result.data.code }) });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("ssoAsk")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
					{t("ssoSend")}
				</Button>
			}>
			<FormStack>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<Field label={t("ssoProvider")}>
					<Select<Provider>
						value={provider}
						onChange={setProvider}
						options={[
							{ value: "entra", label: "Microsoft Entra ID" },
							{ value: "google", label: "Google Workspace" },
							{ value: "okta", label: "Okta" },
							{ value: "other", label: t("ssoOther") },
						]}
					/>
				</Field>
				<Field
					label={t("ssoDomains")}
					hint={t("ssoDomainsHint")}
					isRequired
					error={hasTried && !parsed.success ? t("badDomain") : null}>
					<Input
						value={domains}
						inputMode="url"
						autoCapitalize="none"
						onChange={(event) => setDomains(event.target.value)}
					/>
				</Field>
				<Field label={t("ssoNote")} showOptional>
					<Textarea
						className="min-h-20"
						value={note}
						maxLength={1000}
						onChange={(event) => setNote(event.target.value)}
					/>
				</Field>
			</FormStack>
		</Sheet>
	);
}
