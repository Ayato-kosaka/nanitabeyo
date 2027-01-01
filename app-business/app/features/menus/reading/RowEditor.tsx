import type { DishCategoryChoice } from "@shared/contracts/menus";
import { IMPORT_FIELDS } from "@shared/domain/import";
import { Check, Pencil, X } from "lucide-react";
import { memo, useId, type ReactNode } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { Button, IconButton, Input, Select } from "../../../ui";
import { noteMessages } from "../../store-setup/import/messages";
import { AmountInput } from "../AmountInput";
import { menuMessages } from "../messages";
import { SERVE_CHOICES } from "../serving";
import { SLOT_CHOICES, slotChoiceOf } from "../slots";
import { confirmRow, editRow, isWaiting, lacksDinner, priceKeyOf, type DraftRow } from "./draft";
import { readingMessages } from "./messages";
import type { RowPlan } from "./plan";
import { RowTreatment } from "./RowTreatment";

/** 広い幅では列をそろえる。列の見出しと同じ幅を使う */
export const ROW_COLUMNS =
	"@min-[1000px]:grid-cols-[minmax(0,1fr)_184px_132px_150px_118px_118px_44px] @min-[1000px]:gap-x-2.5 @min-[1000px]:items-center";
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
type Props = {
	row: DraftRow;
	plan: RowPlan;
	/** 選択できる見出し（読み取ったものと登録済みのもの） */
	sections: readonly string[];
	suggestion: DishCategoryChoice | null;
	/** 照合できる写真の名前。写真がなければ null */
	photoLabel: string | null;
	actions: RowActions;
};

/** 確認の表の 1 行。確認が必要な行には、理由と «この内容で確定する» または扱いの選択肢を表示する */
export const RowEditor = memo(
	function RowEditor({ row, plan, sections, suggestion, photoLabel, actions }: Props) {
		const t = useT(readingMessages);
		const common = useT(menuMessages);
		const noteText = useT(noteMessages);
		const errorId = useId();
		const isNameless = row.name.trim() === "";
		const change = (next: DraftRow) => actions.change(next);
		const { category } = row;
		const { check } = plan;
		const isBoth = row.servingSlots.length !== 1;
		const isLacking = lacksDinner(row);
		const priceKey = priceKeyOf(row);
		/** 新しく登録する料理だけ、料理の種類を確定する。登録済みの料理は、料理の編集で変更する */
		const isNew = plan.kind === "create" || (plan.kind === "held" && (!check || check.value === "new"));
		const waiting = isWaiting(row);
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
					className="col-span-2 row-start-3 flex min-w-0 items-center gap-1 empty:hidden @min-[1000px]:col-span-1 @min-[1000px]:row-start-auto @min-[1000px]:empty:flex"
					role="group"
					aria-label={t("category", { name: row.name })}>
					{plan.category !== undefined ? (
						<>
							<span aria-hidden className="text-sub text-ink-3 @min-[1000px]:hidden">
								{t("columnCategory")}
							</span>
							<span className="min-w-0 truncate text-body text-ink-2">{plan.category ?? t("categoryUndecided")}</span>
						</>
					) : !isNew ? null : category ? (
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
				<div className="col-span-2 row-start-2 grid grid-cols-2 gap-2 @min-[640px]:grid-cols-4 @min-[1000px]:contents">
					<Labeled label={t("columnSection")}>
						<Select
							aria-label={t("section", { name: row.name })}
							value={row.section?.trim() || NO_SECTION}
							options={[
								{ value: NO_SECTION, label: t("noSection") },
								...sections.map((name) => ({ value: name, label: name })),
							]}
							onChange={(value) => change(editRow(row, { section: value === NO_SECTION ? null : value }))}
						/>
					</Labeled>
					<Labeled label={t("columnSlots")}>
						<Select
							aria-label={t("slotsOf", { name: row.name })}
							value={slotChoiceOf(row.servingSlots)}
							options={SERVE_CHOICES.map((key) => ({ value: key, label: common(`serve_${key}`) }))}
							onChange={(key) => change(editRow(row, { servingSlots: SLOT_CHOICES[key] }))}
						/>
					</Labeled>
					{isBoth ? (
						<Labeled label={t("columnLunchPrice")}>
							<AmountInput
								aria-label={t("lunchPrice", { name: row.name })}
								unit={t("yen")}
								placeholder={plan.keptLunch === null ? t("lunchPriceSame") : plan.keptLunch.toLocaleString("ja-JP")}
								value={row.lunchPrice}
								onChange={(lunchPrice) => change(editRow(row, { lunchPrice }))}
							/>
						</Labeled>
					) : (
						<span className="@max-[1000px]:hidden" />
					)}
					<Labeled label={t("columnPrice")}>
						<AmountInput
							aria-label={t("price", { name: row.name })}
							aria-invalid={isLacking || undefined}
							aria-describedby={isLacking ? errorId : undefined}
							unit={t("yen")}
							value={row[priceKey]}
							onChange={(amount) => change(editRow(row, { [priceKey]: amount }))}
						/>
					</Labeled>
				</div>
				<IconButton
					label={t("remove", { name: row.name })}
					className="col-start-2 row-start-1 @min-[1000px]:col-start-auto @min-[1000px]:row-start-auto"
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
					{isLacking && (
						<p id={errorId} className="text-note font-semibold text-danger">
							{t("needDinner")}
						</p>
					)}
					{(waiting || row.place === "check") && (
						<div className="flex flex-wrap items-center gap-x-3 gap-y-1 empty:hidden">
							{waiting ? (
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
									{!check && (
										<Button className="max-md:!px-3" onClick={() => change(confirmRow(row))}>
											{t("confirm")}
										</Button>
									)}
								</>
							) : (
								!check &&
								plan.kind !== "held" && (
									<span className="flex flex-1 items-center gap-1 text-note font-semibold text-ok">
										<Check aria-hidden className="size-4" />
										{t("confirmed")}
									</span>
								)
							)}
							{photoLabel && (
								<Button variant="quiet" className="!px-2 xl:hidden" onClick={() => actions.showSource(row)}>
									{t("seePhoto", { name: photoLabel })}
								</Button>
							)}
						</div>
					)}
					<RowTreatment
						name={row.name}
						plan={plan}
						onChoose={(choice) => change({ ...confirmRow(row), choice: choice === "join" ? null : choice })}
						onAnswer={(answer) => change({ ...row, answers: { ...row.answers, ...answer } })}
					/>
				</div>
			</li>
		);
	},
	// 1 文字の入力ごとに全体を判定し直すため、判定の結果が同じ行は描画を省略する
	(before, after) =>
		before.row === after.row &&
		before.sections === after.sections &&
		before.suggestion === after.suggestion &&
		before.photoLabel === after.photoLabel &&
		before.actions === after.actions &&
		JSON.stringify(before.plan) === JSON.stringify(after.plan),
);

/** 列の見出しを表示しない幅では、欄の上に名前を付ける。読み上げの名前は、料理名を含む aria-label とする */
function Labeled({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex min-w-0 flex-col gap-0.5">
			<span aria-hidden className="text-sub text-ink-3 @min-[1000px]:hidden">
				{label}
			</span>
			{children}
		</div>
	);
}
