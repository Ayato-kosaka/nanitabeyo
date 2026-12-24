import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useT } from "../../../lib/i18n";
import { toE164 } from "../../../lib/phone";
import { useMe } from "../../../lib/store";
import { Button, ChipGroup, Field, FormStack, Input, Notice, Page, Section, Select, Textarea } from "../../../ui";
import { useSettingsSend } from "../api";
import { FormError } from "../SettingsPage";
import type { Chosen } from "./FindStore";
import { findMessages } from "./messages";

const NEW = "new";
const isHttps = (text: string) => {
	try {
		return ["https:", "http:"].includes(new URL(text).protocol);
	} catch {
		return false;
	}
};

/** 選んだ店（または新しい店）で、会社と店を作る。会社がある人には聞かない */
export function RegisterForm({ chosen, onBack }: { chosen: Chosen; onBack: () => void }) {
	const t = useT(findMessages);
	const navigate = useNavigate();
	const client = useQueryClient();
	const me = useMe();
	const { sendTo, isBusy } = useSettingsSend();
	const organizations = (me.data?.organizations ?? []).filter((item) => item.permissions.includes("store:create"));
	const isNew = chosen.kind === "new";
	const startName =
		chosen.kind === "found" ? chosen.candidate.name : chosen.kind === "new" ? chosen.name : t("practiceName");
	const [organizationId, setOrganizationId] = useState(organizations[0]?.id ?? NEW);
	const [organization, setOrganization] = useState<string | null>(null);
	const [kind, setKind] = useState<"corporation" | "sole_proprietor">("sole_proprietor");
	const [memberName, setMemberName] = useState(me.data?.user.name ?? "");
	const [store, setStore] = useState({ name: startName, address: "", phone: "", website: "", note: "" });
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	/** 途中で切れて押し直しても、会社と店が 2 つできない（同じ id で送る。API は 2 回目を «もうある» として返す） */
	const ids = useRef({ organization: crypto.randomUUID(), store: crypto.randomUUID() });
	const organizationName = organization ?? (isNew ? store.name : startName);
	const needsOrganization = organizationId === NEW;
	const set = (patch: Partial<typeof store>) => setStore((current) => ({ ...current, ...patch }));
	const errors = {
		organization: needsOrganization && organizationName.trim() === "" ? t("required") : null,
		memberName: needsOrganization && memberName.trim() === "" ? t("required") : null,
		name: chosen.kind !== "found" && store.name.trim() === "" ? t("required") : null,
		address: isNew && store.address.trim() === "" ? t("required") : null,
		phone: !isNew ? null : store.phone.trim() === "" ? t("required") : toE164(store.phone) ? null : t("badPhone"),
		website: isNew && store.website.trim() !== "" && !isHttps(store.website.trim()) ? t("badWebsite") : null,
	};
	const shown = (key: keyof typeof errors) => (hasTried ? errors[key] : null);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setHasTried(true);
		if (Object.values(errors).some(Boolean)) {
			requestAnimationFrame(() => document.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
			return;
		}
		setError(null);
		const target = needsOrganization ? ids.current.organization : organizationId;
		if (needsOrganization) {
			const created = await sendTo("POST", "/v1/business/organizations", {
				id: target,
				name: organizationName.trim(),
				kind,
				memberName: memberName.trim(),
			});
			if (!created.ok && created.code !== "ALREADY_EXISTS") return setError(created.error);
		}
		const made = await sendTo("POST", `/v1/business/organizations/${target}/stores`, {
			id: ids.current.store,
			...(chosen.kind === "found"
				? { restaurantId: chosen.candidate.id }
				: { displayName: store.name.trim(), phone: isNew ? toE164(store.phone) : null }),
			isDemo: chosen.kind === "practice",
		});
		if (!made.ok && made.code !== "ALREADY_EXISTS") return setError(made.error);
		if (isNew) {
			const asked = await sendTo("POST", `/v1/business/stores/${ids.current.store}/new-restaurant`, {
				name: store.name.trim(),
				address: store.address.trim(),
				phone: toE164(store.phone),
				website: store.website.trim() || null,
				note: store.note,
			});
			if (!asked.ok && asked.code !== "CHANGE_REQUEST_PENDING") return setError(asked.error);
		}
		await client.invalidateQueries({ queryKey: ["me"] });
		void navigate(`/app/start?store=${ids.current.store}`, { replace: true });
	};
	return (
		<Page title={isNew ? t("newTitle") : t("confirmTitle")} lead={isNew ? t("newLead") : undefined} width="form">
			<form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-6">
				<FormError text={error} />
				{chosen.kind === "found" && (
					<div className="flex flex-wrap items-start justify-between gap-3 rounded-m border border-line-strong bg-surface p-4">
						<div className="min-w-0 flex-1 basis-60">
							<p className="text-section font-bold">{chosen.candidate.name}</p>
							<p className="text-body text-ink-3">{chosen.candidate.address}</p>
						</div>
						<Button onClick={onBack}>{t("change")}</Button>
					</div>
				)}
				{chosen.kind === "found" && chosen.candidate.isVerifiedByOther && (
					<Notice tone="warn" title={t("taken")}>
						{t("takenHint")}
					</Notice>
				)}
				<FormStack>
					{chosen.kind !== "found" && (
						<Field label={t("name")} error={shown("name")}>
							<Input value={store.name} maxLength={100} onChange={(event) => set({ name: event.target.value })} />
						</Field>
					)}
					{isNew && (
						<>
							<Field label={t("address")} hint={t("addressHint")} error={shown("address")}>
								<Input
									value={store.address}
									maxLength={300}
									autoComplete="street-address"
									onChange={(event) => set({ address: event.target.value })}
								/>
							</Field>
							<Field label={t("phone")} error={shown("phone")}>
								<Input
									type="tel"
									value={store.phone}
									maxLength={30}
									onChange={(event) => set({ phone: event.target.value })}
								/>
							</Field>
							<Field label={t("website")} hint={t("websiteHint")} error={shown("website")} showOptional>
								<Input
									type="url"
									value={store.website}
									maxLength={500}
									onChange={(event) => set({ website: event.target.value })}
								/>
							</Field>
							<Field label={t("note")} hint={t("noteHint")} showOptional>
								<Textarea value={store.note} maxLength={500} onChange={(event) => set({ note: event.target.value })} />
							</Field>
						</>
					)}
				</FormStack>
				<Section className="border-t border-line pt-5 !pb-0">
					<FormStack>
						{organizations.length > 0 && (
							<Field label={t("existing")}>
								<Select
									value={organizationId}
									onChange={setOrganizationId}
									options={[
										...organizations.map((item) => ({ value: item.id, label: item.name })),
										{ value: NEW, label: t("newOrganization") },
									]}
								/>
							</Field>
						)}
						{needsOrganization && (
							<>
								<Field label={t("organization")} hint={t("organizationHint")} error={shown("organization")}>
									<Input
										value={organizationName}
										maxLength={200}
										autoComplete="organization"
										onChange={(event) => setOrganization(event.target.value)}
									/>
								</Field>
								<Field label={t("kind")}>
									<ChipGroup
										label={t("kind")}
										value={kind}
										onChange={setKind}
										options={[
											{ value: "sole_proprietor", label: t("sole") },
											{ value: "corporation", label: t("corporation") },
										]}
									/>
								</Field>
								<Field label={t("me")} hint={t("meHint")} error={shown("memberName")}>
									<Input
										value={memberName}
										maxLength={100}
										autoComplete="name"
										onChange={(event) => setMemberName(event.target.value)}
									/>
								</Field>
							</>
						)}
					</FormStack>
				</Section>
				<div className="flex flex-wrap items-center gap-2">
					<Button type="submit" variant="primary" size="l" isBusy={isBusy}>
						{isNew ? t("apply") : t("begin")}
					</Button>
					{chosen.kind !== "found" && (
						<Button variant="quiet" onClick={onBack}>
							{t("change")}
						</Button>
					)}
				</div>
			</form>
		</Page>
	);
}
