import type { MenuDetail } from "@shared/contracts/menus";
import { MENU_KINDS } from "@shared/domain/menu";
import { useState } from "react";
import { focusFirstInvalid } from "../../lib/focusInvalid";
import { useT } from "../../lib/i18n";
import { Button, Checkbox, DateField, Field, FormStack, Input, Select, Sheet, showToast, Textarea } from "../../ui";
import { useMenuActions } from "./api";
import { menuMessages } from "./messages";
import { TranslationsField } from "./TranslationsField";

/** メニューそのものの名前・種類・説明・出す期間・ほかの言葉 */
export function MenuInfoSheet({ detail, onClose }: { detail: MenuDetail; onClose: () => void }) {
	const t = useT(menuMessages);
	const { menu, serviceDate } = detail;
	const { send, isBusy } = useMenuActions();
	const [draft, setDraft] = useState({
		name: menu.name,
		kind: menu.kind,
		description: menu.description ?? "",
		validFrom: menu.validFrom,
		validUntil: menu.validUntil,
		translations: menu.translations,
	});
	const [hasTried, setHasTried] = useState(false);
	const set = (part: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...part }));
	const { name, validFrom, validUntil } = draft;
	const isNameMissing = name.trim() === "";
	const isReversed = validFrom !== null && validUntil !== null && validFrom > validUntil;
	const save = async () => {
		setHasTried(true);
		if (isNameMissing || isReversed) return focusFirstInvalid("[role=dialog]");
		const { kind, ...rest } = draft;
		const result = await send("PATCH", `/menus/${menu.id}`, {
			...rest,
			...(kind !== menu.kind && { kind }),
			lockNo: menu.lockNo,
		});
		if (!result.ok) return;
		showToast({ message: t("infoSaved") });
		onClose();
	};
	const day = (key: "validFrom" | "validUntil", label: "infoFrom" | "infoUntil") => (
		<div>
			<Checkbox
				label={t(label)}
				checked={draft[key] !== null}
				onChange={(isSet) => set({ [key]: isSet ? serviceDate : null })}
			/>
			{draft[key] !== null && (
				<DateField value={draft[key]} today={serviceDate} onChange={(date) => set({ [key]: date })} />
			)}
		</div>
	);
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("infoTitle")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void save()}>
					{t("save")}
				</Button>
			}>
			<FormStack>
				<Field
					label={t("createName")}
					hint={t("createNameHint")}
					isRequired
					error={hasTried && isNameMissing ? t("needName") : null}>
					<Input value={name} maxLength={100} onChange={(event) => set({ name: event.target.value })} />
				</Field>
				<Field label={t("createKind")} hint={menu.status === "published" ? t("infoKindLocked") : undefined}>
					<Select
						options={MENU_KINDS.map((value) => ({ value, label: t(`kind_${value}`) }))}
						value={draft.kind}
						disabled={menu.status === "published"}
						onChange={(kind) => set({ kind })}
					/>
				</Field>
				<Field label={t("infoDescription")}>
					<Textarea
						value={draft.description}
						maxLength={1000}
						onChange={(event) => set({ description: event.target.value })}
					/>
				</Field>
				<div
					role="group"
					aria-label={t("infoPeriod")}
					tabIndex={-1}
					data-invalid={isReversed}
					className="flex flex-col gap-1 outline-none">
					<span className="text-body font-semibold">{t("infoPeriod")}</span>
					<p className="text-note text-ink-3">{t("infoPeriodHint")}</p>
					{day("validFrom", "infoFrom")}
					{day("validUntil", "infoUntil")}
					{isReversed && (
						<p role="alert" className="text-note font-semibold text-danger">
							{t("infoDateOrder")}
						</p>
					)}
				</div>
				<TranslationsField
					value={draft.translations}
					onChange={(translations) => set({ translations })}
					source={draft}
				/>
			</FormStack>
		</Sheet>
	);
}
