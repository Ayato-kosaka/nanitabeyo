import type { MenuSection } from "@shared/domain/menu";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Dialog, Field, Input, showToast } from "../../ui";
import type { useMenuEditor } from "./api";
import { menuMessages } from "./messages";
import { TranslationsField } from "./TranslationsField";

/** 見出し（区分）を足す・直す */
export function SectionDialog({
	section,
	editor,
	onClose,
}: {
	/** null なら新しく足す */
	section: MenuSection | null;
	editor: ReturnType<typeof useMenuEditor>;
	onClose: () => void;
}) {
	const t = useT(menuMessages);
	const [name, setName] = useState(section?.name ?? "");
	const [translations, setTranslations] = useState(section?.translations ?? {});
	const [hasTried, setHasTried] = useState(false);
	const save = async () => {
		setHasTried(true);
		if (name.trim() === "") return;
		const result = section
			? await editor.sections.update(section.id, { name, translations })
			: await editor.sections.add(name);
		if (!result.ok) return;
		if (!section) showToast({ message: t("sectionAdded", { name: name.trim() }) });
		onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t(section ? "sectionEdit" : "addSection")}
			footer={
				<Button variant="primary" isBusy={editor.isBusy} onClick={() => void save()}>
					{t(section ? "save" : "add")}
				</Button>
			}>
			<Field label={t("sectionName")} error={hasTried && name.trim() === "" ? t("needName") : null}>
				<Input
					value={name}
					maxLength={100}
					placeholder={t("sectionNamePlaceholder")}
					onChange={(event) => setName(event.target.value)}
					onKeyDown={(event) => {
						// 日本語の変換を決める Enter で保存しない
						if (event.key === "Enter" && !event.nativeEvent.isComposing) void save();
					}}
				/>
			</Field>
			{section && (
				<TranslationsField value={translations} onChange={setTranslations} source={{ name }} hasDescription={false} />
			)}
		</Dialog>
	);
}
