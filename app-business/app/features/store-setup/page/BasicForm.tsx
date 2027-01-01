import { useState } from "react";
import {
	AMENITIES,
	PAYMENT_METHODS,
	SMOKING_RULES,
	type PageBasic,
	type PageBasicInput,
	type SourcedLink,
	type StorePage,
} from "@shared/contracts/stores";
import { useLocale, useT } from "../../../lib/i18n";
import { formatPhone, toE164 } from "../../../lib/phone";
import { useStore } from "../../../lib/store";
import { formatDate } from "../../../lib/time";
import {
	Button,
	ChipGroup,
	ChipMultiGroup,
	ConfirmDialog,
	Facts,
	Field,
	FormStack,
	Input,
	InputWithUnit,
	LinkButton,
	List,
	Notice,
	SaveBar,
	Section,
	Select,
	showToast,
	Textarea,
} from "../../../ui";
import { Accounts } from "../../videos/Accounts";
import { useStoreSend } from "../api";
import { ConflictNotice } from "../ConflictNotice";
import { dateOf } from "../dates";
import { sourceMessages } from "../messages";
import { FormError } from "../SettingsPage";
import { useDraft } from "../useDraft";
import { useRevisedSave } from "../useRevisedSave";
import { amenityNames, basicMessages, pageMessages, paymentNames, smokingNames } from "./messages";

/** 打っている途中の形。電話は国内の書き方、金額は字のまま持つ */
type Draft = Omit<PageBasic, "lockNo" | "phone" | "website" | "budgetLunchAmount" | "budgetDinnerAmount"> & {
	revision: string;
	phone: string;
	website: string;
	budgetLunch: string;
	budgetDinner: string;
};
type Flag = "hasPrivateRoom" | "canPrivateHire" | "hasParking" | "welcomesChildren";

export const toBasicDraft = ({ basic }: StorePage): Draft => {
	const { lockNo, phone, website, budgetLunchAmount, budgetDinnerAmount, ...rest } = basic;
	return {
		...rest,
		revision: String(lockNo),
		phone: phone ? formatPhone(phone) : "",
		website: website ?? "",
		budgetLunch: budgetLunchAmount === null ? "" : String(budgetLunchAmount),
		budgetDinner: budgetDinnerAmount === null ? "" : String(budgetDinnerAmount),
	};
};
/** «1,000»・全角も数として読む。空なら null、読めなければ undefined */
export function toAmount(text: string): number | null | undefined {
	const digits = text.normalize("NFKC").replace(/[,\s円]/g, "");
	if (digits === "") return null;
	return /^\d{1,7}$/.test(digits) && Number(digits) <= 1_000_000 ? Number(digits) : undefined;
}
export const toBasicInput = ({
	revision,
	phone,
	website,
	budgetLunch,
	budgetDinner,
	...rest
}: Draft): PageBasicInput => ({
	...rest,
	lockNo: Number(revision),
	phone: phone.trim() === "" ? null : toE164(phone),
	website: website.trim() || null,
	budgetLunchAmount: toAmount(budgetLunch) ?? null,
	budgetDinnerAmount: toAmount(budgetDinner) ?? null,
});
const isUrl = (text: string) => /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(text);

export function BasicForm({ page }: { page: StorePage }) {
	const t = useT(basicMessages);
	const payment = useT(paymentNames);
	const amenity = useT(amenityNames);
	const smoking = useT(smokingNames);
	const label = useT(pageMessages);
	const { store, can } = useStore();
	const saved = toBasicDraft(page);
	const form = useDraft(saved);
	const { draft, set } = form;
	const [hasTried, setHasTried] = useState(false);
	const writer = useRevisedSave<Draft, StorePage>(store.id, "/page", form, saved, toBasicInput, toBasicDraft);
	const errors = {
		phone: draft.phone.trim() !== "" && !toE164(draft.phone) ? t("badPhone") : null,
		website: draft.website.trim() !== "" && !isUrl(draft.website.trim()) ? t("badWebsite") : null,
		lunch: toAmount(draft.budgetLunch) === undefined ? t("badAmount") : null,
		dinner: toAmount(draft.budgetDinner) === undefined ? t("badAmount") : null,
	};
	const errorCount = Object.values(errors).filter(Boolean).length;
	const shown = (key: keyof typeof errors) => (hasTried ? errors[key] : null);
	const save = async () => {
		setHasTried(true);
		if (errorCount === 0 && (await writer.save())) setHasTried(false);
	};
	const text = (key: "displayName" | "nameKana" | "shortName" | "nameEn" | "headline", max: number) => (
		<Input value={draft[key] ?? ""} maxLength={max} onChange={(event) => set({ [key]: event.target.value || null })} />
	);
	const flag = (key: Flag, name: string, yes: string, no: string) => (
		<Field label={name}>
			<ChipGroup
				label={name}
				value={draft[key] === null ? "unset" : draft[key] ? "yes" : "no"}
				onChange={(value) => set({ [key]: value === "unset" ? null : value === "yes" })}
				options={[
					{ value: "yes", label: yes },
					{ value: "no", label: no },
					{ value: "unset", label: t("unset") },
				]}
			/>
		</Field>
	);
	return (
		<>
			{writer.isConflict && <ConflictNotice onTakeTheirs={writer.takeTheirs} onKeepMine={writer.keepMine} />}
			<FormError text={writer.errorText} />
			{!page.isVerified && (
				<div>
					<Notice>{page.isDemo ? t("demo") : t("notPublic")}</Notice>
				</div>
			)}
			<Section title={t("names")}>
				<Facts items={[{ label: label("name"), value: page.master.name }]} />
				<p className="text-note text-ink-3">{t("changeAtPage")}</p>
				<LinkButton className="self-start" to={`/app/${store.id}/page`}>
					{t("openPage")}
				</LinkButton>
				<FormStack>
					<Field label={t("displayName")} hint={t("displayNameHint")} showOptional>
						{text("displayName", 100)}
					</Field>
					<Field label={t("nameKana")} showOptional>
						{text("nameKana", 100)}
					</Field>
					<Field label={t("shortName")} hint={t("shortNameHint")} showOptional>
						{text("shortName", 20)}
					</Field>
					<Field label={t("nameEn")} showOptional>
						{text("nameEn", 100)}
					</Field>
				</FormStack>
			</Section>
			<Section title={t("contact")}>
				<FormStack>
					<Field
						label={t("phone")}
						error={shown("phone")}
						hint={<SourceLine links={page.links} kind="phone" value={page.basic.phone} />}>
						<Input
							type="tel"
							value={draft.phone}
							maxLength={30}
							onChange={(event) => set({ phone: event.target.value })}
						/>
					</Field>
					<Field
						label={t("website")}
						error={shown("website")}
						hint={<SourceLine links={page.links} kind="website" value={page.basic.website} />}>
						<Input
							type="url"
							value={draft.website}
							maxLength={500}
							onChange={(event) => set({ website: event.target.value })}
						/>
					</Field>
				</FormStack>
				{page.isVerified && <HiddenLinks links={page.links} />}
				{/* 店舗マスターに結び付いていない店舗は、リンクを表示する店舗ページが無い。読み取りと変更の権限は、投稿と同じ */}
				{page.publicPath && can("menu:write") && <Accounts />}
			</Section>
			<Section title={t("intro")}>
				<FormStack>
					<Field label={t("headline")} hint={t("headlineHint")}>
						{text("headline", 60)}
					</Field>
					<Field label={t("description")}>
						<Textarea
							rows={5}
							maxLength={2000}
							value={draft.description ?? ""}
							onChange={(event) => set({ description: event.target.value || null })}
						/>
					</Field>
					<Field label={t("accessNote")} hint={t("accessHint")}>
						<Textarea
							maxLength={500}
							value={draft.accessNote ?? ""}
							onChange={(event) => set({ accessNote: event.target.value || null })}
						/>
					</Field>
				</FormStack>
			</Section>
			<Section title={t("payment")}>
				<ChipMultiGroup
					label={t("payment")}
					value={draft.paymentMethods}
					onChange={(paymentMethods) => set({ paymentMethods })}
					options={PAYMENT_METHODS.map((key) => ({ value: key, label: payment(key) }))}
				/>
			</Section>
			<Section title={t("budget")}>
				<div className="grid grid-cols-2 gap-3 sm:max-w-80">
					<Field label={t("lunch")} error={shown("lunch")}>
						<InputWithUnit
							unit={t("yen")}
							inputMode="numeric"
							value={draft.budgetLunch}
							maxLength={10}
							onChange={(event) => set({ budgetLunch: event.target.value })}
						/>
					</Field>
					<Field label={t("dinner")} error={shown("dinner")}>
						<InputWithUnit
							unit={t("yen")}
							inputMode="numeric"
							value={draft.budgetDinner}
							maxLength={10}
							onChange={(event) => set({ budgetDinner: event.target.value })}
						/>
					</Field>
				</div>
			</Section>
			<Section title={t("conditions")}>
				<FormStack>
					{flag("hasPrivateRoom", t("privateRoom"), t("yes"), t("no"))}
					{flag("canPrivateHire", t("privateHire"), t("can"), t("cannot"))}
					{flag("hasParking", t("parking"), t("yes"), t("no"))}
					{flag("welcomesChildren", t("children"), t("welcome"), t("notWelcome"))}
					<Field label={t("smoking")} className="max-w-80">
						<Select
							value={draft.smoking ?? ""}
							onChange={(value) => set({ smoking: (value || null) as PageBasic["smoking"] })}
							options={[
								{ value: "", label: t("unset") },
								...SMOKING_RULES.map((key) => ({ value: key as string, label: smoking(key) })),
							]}
						/>
					</Field>
					<Field label={t("amenities")}>
						<ChipMultiGroup
							label={t("amenities")}
							value={draft.amenities}
							onChange={(amenities) => set({ amenities })}
							options={AMENITIES.map((key) => ({ value: key, label: amenity(key) }))}
						/>
					</Field>
				</FormStack>
			</Section>
			<SaveBar
				isDirty={form.isDirty}
				isSaving={writer.isBusy}
				errorCount={hasTried ? errorCount : 0}
				onSave={() => void save()}
				onDiscard={() => {
					form.accept(saved);
					setHasTried(false);
					writer.clearError();
				}}
			/>
		</>
	);
}

/** いまの値が、どこから・いつ来たか */
function SourceLine({
	links,
	kind,
	value,
}: {
	links: readonly SourcedLink[];
	kind: SourcedLink["kind"];
	value: string | null;
}) {
	const t = useT(basicMessages);
	const source = useT(sourceMessages);
	const locale = useLocale();
	const { store } = useStore();
	const link = links.find((item) => item.kind === kind && item.value === value && !item.isHidden);
	if (!link || link.source === "none") return null;
	return t("from", {
		source: source(link.source),
		date: formatDate(dateOf(link.fetchedAt, store.timeZone), locale),
	});
}

/** 取り込んだ値の «うちの店では違う» と、その取り消し */
function HiddenLinks({ links }: { links: readonly SourcedLink[] }) {
	const t = useT(basicMessages);
	const source = useT(sourceMessages);
	const { store } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const [target, setTarget] = useState<SourcedLink | null>(null);
	const [error, setError] = useState<string | null>(null);
	const imported = links.filter((link) => link.source !== "owner");
	const textOf = (link: SourcedLink) => (link.kind === "phone" ? formatPhone(link.value) : link.value);
	const setHidden = async ({ kind, value }: SourcedLink, isHidden: boolean) => {
		setError(null);
		const result = await send("PUT", "/page/links/visibility", { kind, value, isHidden });
		setTarget(null);
		if (!result.ok) setError(result.error);
		else if (isHidden) showToast({ message: t("hidden") });
	};
	if (imported.length === 0) return null;
	return (
		<>
			<FormError text={error} />
			<div className="flex flex-col gap-0.5">
				<h3 className="text-body font-semibold">{t("imported")}</h3>
				<p className="text-note text-ink-3">{t("importedHint")}</p>
			</div>
			<List>
				{imported.map((link) => (
					<li key={`${link.kind}-${link.value}`} className="flex flex-wrap items-center justify-between gap-x-3 py-1.5">
						<span className="min-w-0 flex-1 basis-52 text-body break-all">
							{textOf(link)}
							<span className="block text-note text-ink-3">
								{source(link.source)}
								{link.isHidden && `・${t("hiddenValues")}`}
							</span>
						</span>
						<Button
							variant="quiet"
							isBusy={isBusy}
							onClick={() => (link.isHidden ? void setHidden(link, false) : setTarget(link))}>
							{link.isHidden ? t("restore") : t("wrong")}
						</Button>
					</li>
				))}
			</List>
			<ConfirmDialog
				isOpen={target !== null}
				onClose={() => setTarget(null)}
				onConfirm={() => target && void setHidden(target, true)}
				title={t("wrongTitle")}
				body={target && t("wrongBody", { value: textOf(target) })}
				confirmLabel={t("wrong")}
				isBusy={isBusy}
			/>
		</>
	);
}
