import { useState } from "react";
import { organizationProfileInput, type OrganizationProfile } from "@shared/contracts/company";
import { useT } from "../../lib/i18n";
import { ChipGroup, Field, FormStack, Input, Notice, SaveBar, Section, showToast, Textarea } from "../../ui";
import { ConflictNotice } from "../store-setup/ConflictNotice";
import { FormError } from "../store-setup/SettingsPage";
import { useDraft } from "../store-setup/useDraft";
import { orgPath, useSend } from "./api";
import { companyMessages } from "./companyMessages";

const EDITABLE = [
	"name",
	"kind",
	"representativeName",
	"postalCode",
	"address",
	"contactEmail",
	"contactPhone",
	"invoiceRegistrationNumber",
] as const;
type Draft = Pick<OrganizationProfile, (typeof EDITABLE)[number] | "revision">;
const toDraft = (profile: OrganizationProfile) =>
	Object.fromEntries([...EDITABLE, "revision" as const].map((key) => [key, profile[key]])) as Draft;
const ERRORS = {
	name: "needName",
	postalCode: "badPostalCode",
	contactEmail: "badEmail",
	contactPhone: "badPhone",
	invoiceRegistrationNumber: "badInvoiceNumber",
} as const;

export function ProfileForm({
	organizationId,
	profile,
	canEdit,
	refetch,
}: {
	organizationId: string;
	profile: OrganizationProfile;
	canEdit: boolean;
	refetch: () => Promise<{ data?: OrganizationProfile }>;
}) {
	const t = useT(companyMessages);
	const { send, isBusy } = useSend();
	const saved = toDraft(profile);
	const { draft, set, accept, isDirty } = useDraft(saved);
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isConflict, setIsConflict] = useState(false);
	const parsed = organizationProfileInput.safeParse(draft);
	const bad = new Set(parsed.success ? [] : parsed.error.issues.map((issue) => String(issue.path[0])));
	const errorOf = (key: keyof typeof ERRORS) => (hasTried && bad.has(key) ? t(ERRORS[key]) : null);
	const save = async (revision = draft.revision) => {
		setHasTried(true);
		setError(null);
		if (!parsed.success) return;
		const result = await send("PUT", orgPath(organizationId, "/profile"), { ...parsed.data, revision });
		if (!result.ok) {
			setIsConflict(result.code === "EDITED_BY_OTHERS");
			return setError(result.code === "EDITED_BY_OTHERS" ? null : result.error);
		}
		// 全角や空白は API が整える。整えた後の値と、新しい revision を下書きの基準にする
		const latest = await refetch();
		if (latest.data) accept(toDraft(latest.data));
		setHasTried(false);
		setIsConflict(false);
		showToast({ message: t("saved") });
	};
	const text = (key: Exclude<keyof Draft, "kind" | "revision">) => ({
		value: draft[key] ?? "",
		readOnly: !canEdit,
		onChange: (event: { target: { value: string } }) =>
			set({ [key]: key === "name" ? event.target.value : event.target.value || null }),
	});
	return (
		<>
			{!canEdit && <Notice>{t("readOnly")}</Notice>}
			<FormError text={error} />
			{isConflict && (
				<ConflictNotice
					onTakeTheirs={() => {
						setIsConflict(false);
						accept(saved);
					}}
					onKeepMine={() => void save(profile.revision)}
				/>
			)}
			<Section title={t("profileTitle")}>
				<FormStack>
					<div className="flex flex-col gap-1.5">
						<p className="text-body font-semibold">{t("kind")}</p>
						{canEdit ? (
							<ChipGroup
								label={t("kind")}
								value={draft.kind}
								onChange={(kind) => set({ kind })}
								options={(["corporation", "sole_proprietor"] as const).map((value) => ({ value, label: t(value) }))}
							/>
						) : (
							<p>{t(draft.kind)}</p>
						)}
					</div>
					<Field
						label={t(draft.kind === "corporation" ? "name" : "nameSole")}
						isRequired={canEdit}
						error={errorOf("name")}>
						<Input {...text("name")} maxLength={200} autoComplete="organization" />
					</Field>
					<Field label={t("representative")}>
						<Input {...text("representativeName")} maxLength={100} />
					</Field>
					<Field label={t("postalCode")} error={errorOf("postalCode")} className="max-w-48">
						<Input {...text("postalCode")} inputMode="numeric" autoComplete="postal-code" />
					</Field>
					<Field label={t("address")}>
						<Textarea {...text("address")} maxLength={300} autoComplete="street-address" />
					</Field>
					<Field label={t("contactEmail")} hint={t("contactEmailHint")} error={errorOf("contactEmail")}>
						<Input {...text("contactEmail")} type="email" autoComplete="email" />
					</Field>
					<Field label={t("contactPhone")} error={errorOf("contactPhone")}>
						<Input {...text("contactPhone")} type="tel" autoComplete="tel" />
					</Field>
					<Field label={t("invoiceNumber")} hint={t("invoiceNumberHint")} error={errorOf("invoiceRegistrationNumber")}>
						<Input {...text("invoiceRegistrationNumber")} autoCapitalize="characters" />
					</Field>
				</FormStack>
			</Section>
			<SaveBar
				isDirty={canEdit && isDirty}
				isSaving={isBusy}
				errorCount={hasTried ? bad.size : 0}
				onSave={() => void save()}
				onDiscard={() => {
					setHasTried(false);
					accept(saved);
				}}
			/>
		</>
	);
}
