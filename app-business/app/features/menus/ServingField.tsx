import { guestPrice, type TaxToday } from "@shared/domain/menu";
import { Plus } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { Button, ChipGroup, Field, Input } from "../../ui";
import { AmountInput } from "./AmountInput";
import type { ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";
import { Panel } from "./Panel";
import { SERVE_CHOICES, servesBoth, shownPrices, withAmount, type LunchCheck } from "./serving";
import { SLOT_CHOICES, slotChoiceOf } from "./slots";
import { money } from "./text";

/** 提供する時間帯と店内の価格。昼の価格は、昼と夜の両方に提供する料理だけに、必要な場合だけ追加する */
export function ServingField({
	draft,
	isSaved,
	tax,
	error,
	lunchCheck,
	onConfirmLunch,
	onChange,
}: {
	draft: ItemDraft;
	/** 登録済みの料理か。登録済みの料理には、販売状況の欄がある */
	isSaved: boolean;
	tax: TaxToday;
	error: string | null;
	/** 確認が済んでいない昼の価格 */
	lunchCheck: LunchCheck | null;
	onConfirmLunch: () => void;
	onChange: (part: Partial<ItemDraft>) => void;
}) {
	const t = useT(menuMessages);
	const errorId = useId();
	const [isAdding, setIsAdding] = useState(false);
	const choice = slotChoiceOf(draft.servingSlots);
	const isBoth = servesBoth(draft);
	const { amount, lunch } = shownPrices(draft);
	const isInvalid = error !== null && !lunchCheck;
	// 以前の昼の価格は、店舗が選択するまで、決定した価格のように表示しない
	const isLeft = lunchCheck === "left";
	const hasLunchField = isBoth && draft.hasLunchPrice && !isLeft;
	const taxed = (value: number | null) =>
		value === null ? t("noPrice") : money(guestPrice(value, draft, "store", tax)!);
	const removeLunch = () => {
		setIsAdding(false);
		onChange({ lunchPriceAmount: null, hasLunchPrice: false });
	};
	return (
		<Panel title={t("serving")}>
			<div className="@container flex flex-col gap-5">
				<Labelled label={t("servingSlots")}>
					<ChipGroup
						label={t("servingSlots")}
						options={SERVE_CHOICES.map((value) => ({ value, label: t(`serve_${value}`) }))}
						value={choice}
						onChange={(next) => onChange({ servingSlots: SLOT_CHOICES[next] })}
						className="[&>button]:px-3"
					/>
					<p className="text-note text-ink-3">
						{t(`serveHint_${choice}`)}
						{isSaved && t("serveHintToday")}
					</p>
				</Labelled>
				<div className="flex flex-col gap-2">
					{!(isLeft && !isBoth) && (
						<div className="flex flex-wrap items-end gap-3">
							{hasLunchField && (
								<Field label={t("priceLunch")} className="min-w-0 flex-1 @min-[480px]:w-36 @min-[480px]:flex-none">
									<AmountInput
										unit={t("yen")}
										value={lunch}
										autoFocus={isAdding && lunch === null}
										placeholder={amount?.toLocaleString("ja-JP")}
										onChange={(lunchPriceAmount) => onChange({ lunchPriceAmount })}
									/>
								</Field>
							)}
							<Field
								label={t(hasLunchField || isLeft ? "priceDinner" : "price")}
								className="min-w-0 flex-1 @min-[480px]:w-36 @min-[480px]:flex-none">
								<AmountInput
									unit={t("yen")}
									value={amount}
									aria-invalid={isInvalid}
									aria-describedby={isInvalid ? errorId : undefined}
									onChange={(value) => onChange(withAmount(draft, value))}
								/>
							</Field>
							{isBoth && !isLeft && (
								<Button
									icon={!hasLunchField && <Plus aria-hidden className="size-4" />}
									className={cx("shrink-0 !px-3", hasLunchField && "@max-[480px]:w-full")}
									onClick={() => {
										if (hasLunchField) return removeLunch();
										setIsAdding(true);
										onChange({ hasLunchPrice: true });
									}}>
									{t(hasLunchField ? "priceLunchRemove" : "priceLunchAdd")}
								</Button>
							)}
						</div>
					)}
					{isInvalid ? (
						<p id={errorId} className="text-note font-semibold text-danger">
							{error}
						</p>
					) : (
						hasLunchField && lunch === null && <p className="text-note text-ink-3">{t("priceLunchHint")}</p>
					)}
					{lunchCheck && (
						<LunchQuestion
							draft={draft}
							check={lunchCheck}
							hasError={error !== null}
							onKeep={onConfirmLunch}
							onDrop={removeLunch}
						/>
					)}
				</div>
				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap items-end gap-x-4 gap-y-5">
						<Labelled label={t("priceTax")}>
							<ChipGroup
								label={t("priceTax")}
								options={[
									{ value: "in", label: t("taxIncluded") },
									{ value: "out", label: t("taxExcluded") },
								]}
								value={draft.priceIncludesTax ? "in" : "out"}
								onChange={(value) => onChange({ priceIncludesTax: value === "in" })}
							/>
						</Labelled>
						<Field label={t("priceNote")} className="min-w-48 flex-1">
							<Input
								value={draft.priceNote}
								maxLength={50}
								placeholder={t("priceNoteHint")}
								onChange={(event) => onChange({ priceNote: event.target.value })}
							/>
						</Field>
					</div>
					{!draft.priceIncludesTax && amount !== null && !isLeft && (
						<p className="text-note text-ink-3">
							{lunch === null
								? t("guestSees", { price: taxed(amount) })
								: t("guestSeesLunch", { price: taxed(amount), lunch: taxed(lunch) })}
						</p>
					)}
				</div>
			</div>
		</Panel>
	);
}

/** 昼の価格の確認。現在のお客様への表示と、選択した結果の価格を示す */
function LunchQuestion({
	draft,
	check,
	hasError,
	onKeep,
	onDrop,
}: {
	draft: ItemDraft;
	check: LunchCheck;
	/** 選択しないまま保存の操作を行った */
	hasError: boolean;
	onKeep: () => void;
	onDrop: () => void;
}) {
	const t = useT(menuMessages);
	const bodyId = useId();
	const text = (value: number | null) => (value === null ? t("noPrice") : money(value));
	const lunch = text(draft.lunchPriceAmount);
	const price = text(draft.priceAmount);
	const isBoth = servesBoth(draft);
	return (
		<div
			role="group"
			aria-label={t("lunchQuestion")}
			tabIndex={-1}
			data-invalid={hasError}
			aria-describedby={bodyId}
			className="flex flex-col gap-2 rounded-m bg-surface-2 px-3.5 py-3 outline-none">
			<p className="text-body font-bold">{t("lunchQuestion")}</p>
			<p id={bodyId} className="text-note text-ink-2">
				{t(check === "left" ? "lunchLeftBody" : "lunchZeroBody", { lunch, price })}
			</p>
			{hasError && (
				<p role="alert" className="text-note font-semibold text-danger">
					{t("needLunchCheck")}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				<Button onClick={onKeep}>{t(isBoth ? "lunchKeepBoth" : "lunchKeep", { lunch, price })}</Button>
				<Button onClick={onDrop}>{t(isBoth ? "lunchDropBoth" : "lunchKeep", { lunch: price, price })}</Button>
			</div>
		</div>
	);
}

const Labelled = ({ label, children }: { label: string; children: ReactNode }) => (
	<div className="flex flex-col gap-1.5">
		<span className="text-body font-semibold">{label}</span>
		{children}
	</div>
);
