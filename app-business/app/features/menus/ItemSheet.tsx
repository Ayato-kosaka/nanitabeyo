import type { MenuDetail, NewMenuItem } from "@shared/contracts/menus";
import { guestPrice, MENU_LABELS, STOCK_STATES, type MenuItem } from "@shared/domain/menu";
import { useRef, useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import {
	Button,
	Checkbox,
	ChipGroup,
	ChipMultiGroup,
	ConfirmDialog,
	Field,
	FormStack,
	Input,
	Select,
	Sheet,
	showToast,
	Textarea,
} from "../../ui";
import { AllergyField } from "./AllergyField";
import { AmountInput } from "./AmountInput";
import type { useMenuEditor } from "./api";
import { CategoryField } from "./CategoryField";
import { ConflictNotice } from "./ConflictNotice";
import { Disclosure } from "./Disclosure";
import { changedFields, changeOf, draftOf, emptyDraft, problemsOf, type DraftField, type ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";
import { OptionsField } from "./OptionsField";
import { PhotosField } from "./PhotosField";
import { ServeTimeField } from "./ServeTimeField";
import { money } from "./text";
import { TranslationsField } from "./TranslationsField";

const NO_SECTION = "none";

/** 1 品を足す・直す面。よく使う順に上から並べ、たまにしか使わない項目はたたむ */
export function ItemSheet({
	detail,
	item,
	sectionId,
	editor,
	onClose,
}: {
	detail: MenuDetail;
	/** null なら新しい品 */
	item: MenuItem | null;
	/** 新しい品を入れる区分 */
	sectionId: string | null;
	editor: ReturnType<typeof useMenuEditor>;
	onClose: () => void;
}) {
	const t = useT(menuMessages);
	const [before, setBefore] = useState<ItemDraft>(() => (item ? draftOf(item) : emptyDraft(sectionId)));
	const [draft, setDraft] = useState(before);
	/** 直し始めたときの版。ほかの人の保存で一覧が新しくなっても、これは動かさない */
	const lockNo = useRef(item?.lockNo ?? 0);
	const newId = useRef(crypto.randomUUID());
	const nameRef = useRef<HTMLInputElement>(null);
	const [hasTried, setHasTried] = useState(false);
	const [isLeaving, setIsLeaving] = useState(false);
	const [conflict, setConflict] = useState<{ theirs: ItemDraft; lockNo: number; fields: DraftField[] } | null>(null);
	const set = (part: Partial<ItemDraft>) => setDraft((current) => ({ ...current, ...part }));
	const problems = problemsOf(draft);
	const errorOf = (field: DraftField) => (hasTried && problems[field] ? t(problems[field]) : null);
	const fields = changedFields(before, draft);
	const isSending = draft.photos.some((photo) => !photo.input);
	const close = () => (fields.length > 0 || isSending ? setIsLeaving(true) : onClose());
	const isValid = () => {
		setHasTried(true);
		if (Object.keys(problems).length === 0) return true;
		requestAnimationFrame(() => document.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
		return false;
	};

	const add = async (isLast: boolean) => {
		if (!isValid()) return;
		const values = changeOf(draft, changedFields(emptyDraft(null), draft));
		const row = { ...values, id: newId.current, name: draft.name.trim() } as NewMenuItem;
		if (!(await editor.addItems([row])).ok) return;
		showToast({ message: t("added", { name: draft.name.trim() }) });
		if (isLast) return onClose();
		const next = emptyDraft(draft.sectionId, draft);
		newId.current = crypto.randomUUID();
		setHasTried(false);
		setBefore(next);
		setDraft(next);
		nameRef.current?.focus();
	};
	const save = async (current: MenuItem, version = lockNo.current): Promise<void> => {
		if (!isValid()) return;
		if (fields.length === 0) return onClose();
		const edit = { item: { ...current, lockNo: version }, set: changeOf(draft, fields) };
		const result = await editor.saveItems([edit], t("saved", { name: draft.name.trim() }), ["EDITED_BY_OTHERS"]);
		if (result.ok) return onClose();
		if (!isApiError(result.error) || result.error.code !== "EDITED_BY_OTHERS") return;
		const latest = await editor.latest(current.id);
		if (!latest) return onClose();
		const theirs = draftOf(latest);
		const clashing = changedFields(before, theirs).filter((field) => fields.includes(field));
		// 別々の所を直しただけなら、聞かずに両方を残す
		if (clashing.length === 0) return save(latest, latest.lockNo);
		setConflict({ theirs, lockNo: latest.lockNo, fields: clashing });
	};

	const sees =
		!draft.priceIncludesTax && draft.priceAmount !== null
			? t("guestSees", { price: money(guestPrice(draft.priceAmount, draft, "store", detail.tax)!) })
			: draft.priceAmount === null && draft.priceNote.trim() === ""
				? t("noPriceHint")
				: undefined;
	return (
		<>
			<Sheet
				isOpen
				onClose={close}
				title={item ? t("editItem") : t("newItem")}
				footer={
					item ? (
						<>
							<Button
								variant="quiet"
								className="mr-auto !text-danger"
								onClick={() => {
									void editor.saveItems([{ item, set: { isDeleted: true } }], t("itemRemoved", { name: item.name }));
									onClose();
								}}>
								{t("remove")}
							</Button>
							<Button variant="primary" isBusy={editor.isBusy} onClick={() => void save(item)}>
								{t("save")}
							</Button>
						</>
					) : (
						<>
							<Button isBusy={editor.isBusy} onClick={() => void add(true)}>
								{t("add")}
							</Button>
							<Button variant="primary" isBusy={editor.isBusy} onClick={() => void add(false)}>
								{t("addAndNext")}
							</Button>
						</>
					)
				}>
				<FormStack>
					{conflict && item && (
						<ConflictNotice
							fields={conflict.fields}
							theirs={conflict.theirs}
							mine={draft}
							onKeepTheirs={() => {
								// ぶつかっていない自分の直しは残す
								const rest = fields.filter((field) => !conflict.fields.includes(field));
								const merged = { ...conflict.theirs };
								for (const field of rest) Object.assign(merged, pick(draft, field));
								lockNo.current = conflict.lockNo;
								setBefore(conflict.theirs);
								setDraft(merged);
								setConflict(null);
							}}
							onKeepMine={() => {
								lockNo.current = conflict.lockNo;
								setConflict(null);
								void save(item, conflict.lockNo);
							}}
						/>
					)}
					<Field label={t("name")} isRequired error={errorOf("name")}>
						<Input
							ref={nameRef}
							value={draft.name}
							maxLength={100}
							onChange={(event) => set({ name: event.target.value })}
						/>
					</Field>
					<CategoryField
						name={draft.name}
						value={draft.dishCategory}
						error={errorOf("category")}
						onChange={(dishCategory) => set({ dishCategory })}
					/>
					<PhotosField
						photos={draft.photos}
						error={errorOf("photo")}
						onChange={(update) => setDraft((current) => ({ ...current, photos: update(current.photos) }))}
					/>
					<div className="flex flex-col gap-2">
						<div className="flex flex-wrap items-end gap-3">
							<Field label={t("price")} className="w-40">
								<AmountInput
									unit={t("yen")}
									value={draft.priceAmount}
									onChange={(priceAmount) => set({ priceAmount })}
								/>
							</Field>
							<ChipGroup
								label={t("priceTax")}
								options={[
									{ value: "in", label: t("taxIncluded") },
									{ value: "out", label: t("taxExcluded") },
								]}
								value={draft.priceIncludesTax ? "in" : "out"}
								onChange={(value) => set({ priceIncludesTax: value === "in" })}
							/>
						</div>
						{sees && <p className="text-note text-ink-3">{sees}</p>}
					</div>
					<Field label={t("priceNote")} hint={t("priceNoteHint")}>
						<Input
							value={draft.priceNote}
							maxLength={50}
							onChange={(event) => set({ priceNote: event.target.value })}
						/>
					</Field>
					{detail.sections.length > 0 && (
						<Field label={t("section")}>
							<Select
								options={[
									{ value: NO_SECTION, label: t("noSection") },
									...detail.sections.map((section) => ({ value: section.id, label: section.name })),
								]}
								value={draft.sectionId ?? NO_SECTION}
								onChange={(value) => set({ sectionId: value === NO_SECTION ? null : value })}
							/>
						</Field>
					)}
					{item && (
						<div className="flex flex-col gap-1.5">
							<span className="text-body font-semibold">{t("stockField")}</span>
							<ChipGroup
								label={t("stockField")}
								options={STOCK_STATES.map((value) => ({ value, label: t(`stock_${value}`) }))}
								value={item.stock}
								onChange={(state) => void editor.setStock([item], state)}
							/>
							<p className="text-note text-ink-3">{t("stockHint")}</p>
						</div>
					)}
					<Field label={t("description")} hint={t("descriptionHint")}>
						<Textarea
							value={draft.description}
							maxLength={1000}
							onChange={(event) => set({ description: event.target.value })}
						/>
					</Field>
					<AllergyField
						draft={draft}
						checkedMs={item?.allergenCheckedMs ?? null}
						onChange={set}
						error={errorOf("allergy")}
					/>
					<div>
						<Disclosure
							title={t("details")}
							summary={[t("takeoutPrice"), t("options"), t("labels"), t("serveTime")].join("・")}>
							<div className="grid grid-cols-2 gap-3">
								<Field label={t("takeoutPrice")}>
									<AmountInput
										unit={t("yen")}
										value={draft.takeoutPriceAmount}
										onChange={(takeoutPriceAmount) => set({ takeoutPriceAmount })}
									/>
								</Field>
								<Field label={t("deliveryPrice")}>
									<AmountInput
										unit={t("yen")}
										value={draft.deliveryPriceAmount}
										onChange={(deliveryPriceAmount) => set({ deliveryPriceAmount })}
									/>
								</Field>
								<p className="col-span-2 -mt-1 text-note text-ink-3">{t("notSoldThere")}</p>
							</div>
							<Checkbox
								label={t("alcohol")}
								description={t("alcoholBody")}
								checked={draft.isAlcohol}
								onChange={(isAlcohol) => set({ isAlcohol })}
							/>
							<OptionsField options={draft.options} onChange={(options) => set({ options })} />
							<div className="flex flex-col gap-1.5">
								<span className="text-body font-semibold">{t("labels")}</span>
								<ChipMultiGroup
									label={t("labels")}
									options={MENU_LABELS.map((value) => ({ value, label: t(`label_${value}`) }))}
									value={draft.labels}
									onChange={(labels) => set({ labels })}
								/>
							</div>
							<Checkbox
								label={t("signature")}
								description={t("signatureBody")}
								checked={draft.isSignature}
								onChange={(isSignature) => set({ isSignature })}
							/>
							<ServeTimeField
								from={draft.serveFromMinute}
								until={draft.serveUntilMinute}
								error={errorOf("serveTime")}
								onChange={(serveFromMinute, serveUntilMinute) => set({ serveFromMinute, serveUntilMinute })}
							/>
							<Checkbox
								label={t("visible")}
								description={t("visibleBody")}
								checked={!draft.isHidden}
								onChange={(isVisible) => set({ isHidden: !isVisible })}
							/>
						</Disclosure>
						<TranslationsField
							value={draft.translations}
							onChange={(translations) => set({ translations })}
							source={draft}
						/>
					</div>
				</FormStack>
			</Sheet>
			<ConfirmDialog
				isOpen={isLeaving}
				onClose={() => setIsLeaving(false)}
				onConfirm={onClose}
				title={t("unsavedTitle")}
				body={t("unsavedBody")}
				confirmLabel={t("discard")}
			/>
		</>
	);
}

/** 直した項目 1 つが、入力のどの欄に当たるか */
const FIELD_KEYS: Readonly<Record<DraftField, readonly (keyof ItemDraft)[]>> = {
	sectionId: ["sectionId"],
	name: ["name"],
	description: ["description"],
	price: ["priceAmount"],
	takeoutPrice: ["takeoutPriceAmount"],
	deliveryPrice: ["deliveryPriceAmount"],
	priceTax: ["priceIncludesTax"],
	alcohol: ["isAlcohol"],
	priceNote: ["priceNote"],
	photo: ["photos"],
	allergy: ["allergenStatus", "allergens", "mayContain"],
	labels: ["labels"],
	signature: ["isSignature"],
	visible: ["isHidden"],
	serveTime: ["serveFromMinute", "serveUntilMinute"],
	languages: ["translations"],
	category: ["dishCategory"],
	options: ["options"],
};
const pick = (draft: ItemDraft, field: DraftField): Partial<ItemDraft> =>
	Object.fromEntries(FIELD_KEYS[field].map((key) => [key, draft[key]]));
