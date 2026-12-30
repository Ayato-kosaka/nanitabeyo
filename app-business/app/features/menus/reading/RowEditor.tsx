import type { DishCategoryChoice } from "@shared/contracts/menus";
import { IMPORT_FIELDS } from "@shared/domain/import";
import { Check, Pencil, X } from "lucide-react";
import { memo } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { Button, IconButton, Input, Select } from "../../../ui";
import { noteMessages } from "../../store-setup/import/messages";
import { AmountInput } from "../AmountInput";
import { confirmRow, editRow, isWaiting, type DraftRow } from "./draft";
import { readingMessages } from "./messages";

/** 広い幅では列をそろえる。列の見出しと同じ幅を使う */
export const ROW_COLUMNS =
	"@min-[820px]:grid-cols-[minmax(0,1fr)_252px_140px_116px_44px] @min-[820px]:gap-x-3 @min-[820px]:items-center";
const NO_SECTION = "-";
const FIELD_NAMES = new Map(IMPORT_FIELDS.menus.map(({ id, label }) => [id, label]));

export type RowActions = {
	change: (row: DraftRow) => void;
	remove: (row: DraftRow) => void;
	/** 料理の種類を検索して選択する */
	pickCategory: (row: DraftRow) => void;
	focus: (row: DraftRow) => void;
	showSource: (row: DraftRow) => void;
};

/** 確認の表の 1 行。確認が必要な行には、理由と «この内容で確定する» を表示する */
export const RowEditor = memo(function RowEditor({
	row,
	sections,
	suggestion,
	photoLabel,
	actions,
}: {
	row: DraftRow;
	/** 選択できる見出し（読み取ったものと登録済みのもの） */
	sections: readonly string[];
	suggestion: DishCategoryChoice | null;
	/** 照合できる写真の名前。写真がなければ null */
	photoLabel: string | null;
	actions: RowActions;
}) {
	const t = useT(readingMessages);
	const noteText = useT(noteMessages);
	const isNameless = row.name.trim() === "";
	const change = (next: DraftRow) => actions.change(next);
	const { category } = row;
	return (
		<li
			className={cx(
				"grid grid-cols-[minmax(0,1fr)_44px] gap-x-2 gap-y-2 border-t border-line px-[18px] py-3 [contain-intrinsic-size:auto_72px] [content-visibility:auto] first:border-t-0 max-md:px-4",
				ROW_COLUMNS,
			)}
			onFocus={() => actions.focus(row)}>
			<Input
				aria-label={t("name")}
				aria-invalid={isNameless || undefined}
				maxLength={100}
				value={row.name}
				onChange={(event) => change(editRow(row, { name: event.target.value }))}
			/>
			<div
				className="col-span-2 row-start-3 flex min-w-0 items-center gap-1 @min-[820px]:col-span-1 @min-[820px]:row-start-auto"
				role="group"
				aria-label={t("category", { name: row.name })}>
				{category ? (
					<>
						<Check aria-hidden className="size-4 shrink-0 text-ok" />
						<span className="min-w-0 truncate text-body font-semibold">{category.name}</span>
						<IconButton label={t("categoryChange")} onClick={() => actions.pickCategory(row)}>
							<Pencil aria-hidden className="size-4" />
						</IconButton>
					</>
				) : suggestion ? (
					<>
						<Button
							className="min-w-0 shrink !px-2.5 !text-note"
							onClick={() => change({ ...row, category: suggestion })}>
							<span className="truncate">{t("categorySet", { category: suggestion.name })}</span>
						</Button>
						<IconButton label={t("categoryPick")} onClick={() => actions.pickCategory(row)}>
							<Pencil aria-hidden className="size-4" />
						</IconButton>
					</>
				) : (
					<Button onClick={() => actions.pickCategory(row)}>{t("categoryPick")}</Button>
				)}
			</div>
			<div className="col-span-2 row-start-2 grid grid-cols-2 gap-2 @min-[820px]:contents">
				<Select
					aria-label={t("section", { name: row.name })}
					value={row.section?.trim() || NO_SECTION}
					options={[
						{ value: NO_SECTION, label: t("noSection") },
						...sections.map((name) => ({ value: name, label: name })),
					]}
					onChange={(value) => change(editRow(row, { section: value === NO_SECTION ? null : value }))}
				/>
				<AmountInput
					aria-label={t("price", { name: row.name })}
					unit={t("yen")}
					value={row.price}
					onChange={(price) => change(editRow(row, { price }))}
				/>
			</div>
			<IconButton
				label={t("remove", { name: row.name })}
				className="col-start-2 row-start-1 @min-[820px]:col-start-auto @min-[820px]:row-start-auto"
				onClick={() => actions.remove(row)}>
				<X aria-hidden className="size-5" />
			</IconButton>
			<div className="col-span-full flex flex-col gap-1.5 empty:hidden">
				{(row.description || row.priceNote) && (
					<p className="text-note [overflow-wrap:anywhere] text-ink-3">
						{[row.priceNote, row.description].filter(Boolean).join(" ／ ")}
					</p>
				)}
				{isNameless && <p className="text-note font-semibold text-danger">{t("needName")}</p>}
				{row.isDoubted && (
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
						{isWaiting(row) ? (
							<>
								<ul className="min-w-[min(100%,14rem)] flex-1 text-note font-semibold [overflow-wrap:anywhere] text-warn">
									{row.issues.map((issue) => (
										<li key={issue}>{t(`issue_${issue}`)}</li>
									))}
									{row.notes.map(({ field, code, before }) => {
										const note = noteText(code as Parameters<typeof noteText>[0]);
										const name = FIELD_NAMES.get(field);
										return (
											<li key={`${field}-${code}`}>
												{name && before ? t("noteOf", { field: name, before, note }) : note}
											</li>
										);
									})}
								</ul>
								<Button className="max-md:!px-3" onClick={() => change(confirmRow(row))}>
									{t("confirm")}
								</Button>
							</>
						) : (
							<span className="flex flex-1 items-center gap-1 text-note font-semibold text-ok">
								<Check aria-hidden className="size-4" />
								{t("confirmed")}
							</span>
						)}
						{photoLabel && (
							<Button variant="quiet" className="!px-2 xl:hidden" onClick={() => actions.showSource(row)}>
								{t("seePhoto", { name: photoLabel })}
							</Button>
						)}
					</div>
				)}
			</div>
		</li>
	);
});
