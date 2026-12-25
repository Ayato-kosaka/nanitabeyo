import { MAX_ITEMS_PER_REQUEST, type MenuDetail, type NewMenuItem } from "@shared/contracts/menus";
import { parsePastedMenu } from "@shared/domain/menu";
import { useDeferredValue, useMemo, useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { Button, ChipGroup, Field, FormStack, Sheet, showToast, Textarea } from "../../ui";
import type { useMenuEditor } from "./api";
import { menuMessages } from "./messages";
import { money } from "./text";

/** いまのメニューの文字（表計算・注文サイト・メモ）を貼り付けて、まとめて品にする */
export function PasteSheet({
	detail,
	editor,
	onClose,
}: {
	detail: MenuDetail;
	editor: ReturnType<typeof useMenuEditor>;
	onClose: () => void;
}) {
	const t = useT(menuMessages);
	const [text, setText] = useState("");
	const [isTaxIncluded, setIsTaxIncluded] = useState(true);
	const [isAdding, setIsAdding] = useState(false);
	const pasted = useDeferredValue(text);
	const lines = useMemo(() => parsePastedMenu(pasted), [pasted]);
	const items = lines.filter((line) => line.kind === "item");
	const sectionCount = lines.length - items.length;
	const unpriced = items.filter((line) => line.price === null).length;

	const add = async () => {
		setIsAdding(true);
		const known = new Map(detail.sections.map((section) => [section.name, section.id]));
		let sectionId: string | null = null;
		const rows: NewMenuItem[] = [];
		for (const line of lines) {
			if (line.kind === "section") {
				if (!known.has(line.name)) {
					const created = await editor.sections.add(line.name);
					if (!created.ok) return setIsAdding(false);
					known.set(line.name, created.data.id);
				}
				sectionId = known.get(line.name) ?? null;
			} else {
				rows.push({
					id: crypto.randomUUID(),
					sectionId,
					name: line.name,
					priceAmount: line.price,
					priceIncludesTax: isTaxIncluded,
				});
			}
		}
		let hidden = new Set<string>();
		let result = await editor.addItems(rows, ["MENU_NEEDS_CATEGORY"]);
		// 公開中のメニューには、料理カテゴリの無い品目を出せない。設定できるまで非公開にしておく
		if (!result.ok && isApiError(result.error) && result.error.code === "MENU_NEEDS_CATEGORY") {
			hidden = new Set((result.error.details as { itemIds?: string[] } | null)?.itemIds);
			result = await editor.addItems(rows.map((row) => (hidden.has(row.id) ? { ...row, isHidden: true } : row)));
		}
		setIsAdding(false);
		if (!result.ok) return;
		showToast({
			message:
				hidden.size > 0
					? t("pasteDoneHidden", { n: rows.length, hidden: hidden.size })
					: t("pasteDone", { n: rows.length }),
		});
		onClose();
	};
	const isTooMany = items.length > MAX_ITEMS_PER_REQUEST;
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("pasteTitle")}
			footer={
				items.length > 0 && (
					<Button
						variant="primary"
						isBusy={isAdding}
						disabledReason={isTooMany ? t("pasteTooMany", { n: MAX_ITEMS_PER_REQUEST }) : null}
						onClick={() => void add()}>
						{t("pasteApply", { n: items.length })}
					</Button>
				)
			}>
			<FormStack>
				<Field label={t("pasteLabel")} hint={t("pasteHint")}>
					<Textarea
						className="max-h-[40dvh] min-h-40 overflow-y-auto"
						placeholder={t("pastePlaceholder")}
						value={text}
						onChange={(event) => setText(event.target.value)}
					/>
				</Field>
				<ChipGroup
					label={t("priceTax")}
					options={[
						{ value: "in", label: t("taxIncluded") },
						{ value: "out", label: t("taxExcluded") },
					]}
					value={isTaxIncluded ? "in" : "out"}
					onChange={(value) => setIsTaxIncluded(value === "in")}
				/>
				{items.length > 0 && (
					<section className="flex flex-col gap-1.5">
						<h3 className="text-body font-semibold">
							{t("pasteResult", { items: items.length, sections: sectionCount })}
						</h3>
						{unpriced > 0 && <p className="text-note text-warn">{t("pasteUnpriced", { n: unpriced })}</p>}
						<p className="text-note text-ink-3">{t("pasteAllergy")}</p>
						<ul className="divide-y divide-line border-y border-line">
							{lines.map((line, index) =>
								line.kind === "section" ? (
									<li key={index} className="bg-surface-2 px-2 py-1.5 text-body font-bold">
										{line.name}
									</li>
								) : (
									<li key={index} className="flex justify-between gap-3 px-2 py-1.5 text-body">
										<span>{line.name}</span>
										<span className={line.price === null ? "text-warn" : "tabular-nums"}>
											{line.price === null ? t("noPrice") : money(line.price)}
										</span>
									</li>
								),
							)}
						</ul>
					</section>
				)}
			</FormStack>
		</Sheet>
	);
}
