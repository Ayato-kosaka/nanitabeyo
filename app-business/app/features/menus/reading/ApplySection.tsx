import { MAX_ITEMS_PER_REQUEST, type MenuDetail, type MenuSummary } from "@shared/contracts/menus";
import { MENU_KINDS, type MenuKind, type MenuSection } from "@shared/domain/menu";
import { useState } from "react";
import { useNavigate } from "react-router";
import { apiFetch, storePath } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Button, ChipGroup, Field, Input, RadioList, Section, showToast } from "../../../ui";
import { failureText } from "../../photos/failure";
import { failureMessages } from "../../photos/messages";
import { useMenuActions } from "../api";
import { menuMessages } from "../messages";
import { isWaiting, sectionsOf, toNewItems } from "./draft";
import { readingMessages } from "./messages";
import type { Reading } from "./useReading";

/** 確認が済んだ品目を、下書きのメニューに入れる。公開中のメニューには直接入れない */
export function ApplySection({
	reading,
	drafts,
	initialTarget,
}: {
	reading: Reading;
	drafts: readonly MenuSummary[];
	initialTarget: string | null;
}) {
	const t = useT(readingMessages);
	const kindText = useT(menuMessages);
	const failure = useT(failureMessages);
	const { store } = useStore();
	const navigate = useNavigate();
	const { send, refresh } = useMenuActions();
	const { rows, menuId } = reading;
	const [target, setTarget] = useState(drafts.some((menu) => menu.id === initialTarget) ? initialTarget! : "new");
	const [kind, setKind] = useState<MenuKind>("regular");
	const [name, setName] = useState<string | null>(null);
	const [isApplying, setIsApplying] = useState(false);
	const shownName = name ?? kindText(`kind_${kind}`);
	const isNew = target === "new";
	const waiting = rows.filter(isWaiting).length;
	const nameless = rows.filter((row) => row.name.trim() === "").length;
	const isMenuNameMissing = isNew && shownName.trim() === "";

	/** どこで切れても、もう一度押せば続きから入る（どの ID も画面が決めている） */
	const apply = async (): Promise<boolean> => {
		const names = sectionsOf(rows);
		const id = isNew ? menuId : target;
		if (isNew && !(await send("POST", "/menus", { id, name: shownName.trim(), kind, sections: names })).ok)
			return false;
		const { sections } = await apiFetch<MenuDetail>(storePath(store.id, `/menus/${id}`));
		const known = new Map(sections.map((section) => [section.name, section.id]));
		for (const section of names) {
			if (known.has(section)) continue;
			const created = await send<MenuSection>("POST", `/menus/${id}/sections`, {
				id: crypto.randomUUID(),
				name: section,
			});
			if (!created.ok) return false;
			known.set(section, created.data.id);
		}
		const items = toNewItems(rows, known);
		for (let from = 0; from < items.length; from += MAX_ITEMS_PER_REQUEST) {
			const chunk = items.slice(from, from + MAX_ITEMS_PER_REQUEST);
			if (!(await send("POST", `/menus/${id}/items`, { items: chunk })).ok) return false;
		}
		showToast({ message: t("applied", { n: items.length }) });
		reading.reset();
		void navigate(`/app/${store.id}/menus/${id}`);
		return true;
	};
	const submit = async () => {
		setIsApplying(true);
		try {
			await apply();
		} catch (error) {
			showToast({ message: failureText(error, failure), tone: "failed" });
		} finally {
			setIsApplying(false);
			refresh();
		}
	};
	const blocked =
		waiting > 0
			? t("applyBlocked", { n: waiting })
			: nameless > 0
				? t("applyNames", { n: nameless })
				: isMenuNameMissing
					? t("needMenuName")
					: null;
	return (
		<Section title={t("targetTitle")} description={t("applyHint")} className="max-w-[640px]">
			{drafts.length > 0 && (
				<RadioList
					label={t("targetTitle")}
					value={target}
					onChange={setTarget}
					options={[
						{ value: "new", label: t("targetNew") },
						...drafts.map((menu) => ({
							value: menu.id,
							label: t("targetDraft", { name: menu.name }),
							description: `${kindText(`kind_${menu.kind}`)} ${kindText("items", { n: menu.itemCount })}`,
						})),
					]}
				/>
			)}
			{isNew && (
				<>
					<div className="flex flex-col gap-1.5">
						<span className="text-body font-semibold">{t("menuKind")}</span>
						<ChipGroup
							label={t("menuKind")}
							options={MENU_KINDS.map((value) => ({ value, label: kindText(`kind_${value}`) }))}
							value={kind}
							onChange={setKind}
						/>
					</div>
					<Field label={t("menuName")} hint={t("menuNameHint")} error={isMenuNameMissing ? t("needMenuName") : null}>
						<Input value={shownName} maxLength={100} onChange={(event) => setName(event.target.value)} />
					</Field>
				</>
			)}
			<p className="text-note text-ink-3">{t("allergy")}</p>
			<Button
				variant="primary"
				size="l"
				className="w-fit max-sm:w-full"
				isBusy={isApplying}
				disabledReason={blocked}
				onClick={() => void submit()}>
				{t("apply", { n: rows.length })}
			</Button>
		</Section>
	);
}
