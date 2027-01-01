import { guestPrice, type TaxToday } from "@shared/domain/menu";
import { Minus, Plus } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { Button, ChipGroup, Field, Input } from "../../ui";
import { AmountInput } from "./AmountInput";
import { enterAmount, type ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";
import {
	amountKeyOf,
	lunchPriceOf,
	SERVE_CHOICES,
	servesBoth,
	shownPrices,
	type keptPriceOf,
	type LunchCheck,
} from "./serving";
import { SLOT_CHOICES, slotChoiceOf } from "./slots";
import { money } from "./text";

/** ランチの価格の追加と削除。文字の左端を、入力欄の左端にそろえる */
const LUNCH_BUTTON = "-ml-2 px-2!";

/** 提供する時間帯と店内の価格。ランチの価格は、ランチとディナーの両方に提供する料理だけに、必要な場合だけ追加する */
export function ServingField({
	draft,
	tax,
	error,
	lunchCheck,
	kept,
	onConfirmLunch,
	onChange,
}: {
	draft: ItemDraft;
	tax: TaxToday;
	error: string | null;
	/** 確認が済んでいないランチの価格 */
	lunchCheck: LunchCheck | null;
	/** 提供しない時間帯に残る、登録済みの価格 */
	kept: ReturnType<typeof keptPriceOf>;
	onConfirmLunch: () => void;
	onChange: (part: Partial<ItemDraft>) => void;
}) {
	const t = useT(menuMessages);
	const [errorId, guideId] = [useId(), useId()];
	const [isAdding, setIsAdding] = useState(false);
	const choice = slotChoiceOf(draft.servingSlots);
	const isBoth = servesBoth(draft);
	const { amount, lunch } = shownPrices(draft);
	const amountKey = amountKeyOf(draft);
	const hasInvalidAmount = Object.keys(draft.invalidAmounts).length > 0;
	// 登録できない金額を入力したままの欄には、AmountInput が理由を示す
	const isInvalid = error !== null && !lunchCheck && draft.invalidAmounts[amountKey] === undefined;
	/** 誤りの内容と、時価の場合の案内 */
	const [reason, guide] = (error ?? "").split("\n");
	// 以前のランチの価格は、店舗が選択するまで、決定した価格のように表示しない
	const isLeft = lunchCheck === "left";
	const hasLunchField = isBoth && draft.hasLunchPrice && !isLeft;
	const taxed = (value: number | null) =>
		value === null ? t("noPrice") : money(guestPrice(value, draft, "store", tax)!);
	const removeLunch = () => {
		setIsAdding(false);
		onChange({ lunchPriceAmount: null, hasLunchPrice: false });
	};
	/** 狭い幅では、価格が 1 つなら税の区分と並べ、2 つなら価格だけで 1 行を使う */
	const priceField = hasLunchField
		? "basis-[calc(50%-6px)] @min-[480px]:w-36 @min-[480px]:basis-auto"
		: "min-w-32 flex-1 @min-[480px]:w-36 @min-[480px]:flex-none";
	return (
		<section aria-label={t("serving")} className="@container flex flex-col gap-5">
			<div className="flex flex-col gap-1.5">
				<span className="text-body font-semibold">{t("servingSlots")}</span>
				<ChipGroup
					label={t("servingSlots")}
					options={SERVE_CHOICES.map((value) => ({ value, label: t(`serve_${value}`) }))}
					value={choice}
					onChange={(next) => onChange({ servingSlots: SLOT_CHOICES[next] })}
					className="grid! grid-cols-2 @min-[480px]:flex!"
				/>
				<p className="text-note text-ink-3">
					{kept
						? t(kept.slot === "dinner" ? "serveHint_lunchKept" : "serveHint_dinnerKept", { price: money(kept.amount) })
						: t(choice === "all" && lunch !== null && !isLeft ? "serveHint_allPrices" : `serveHint_${choice}`)}
				</p>
			</div>
			<div className="flex flex-wrap items-start gap-3">
				{hasLunchField && (
					// key は入力する先の価格。時間帯を変更して欄の位置が変わっても、同じ価格の入力途中の文字を残す
					<Field key="lunchPriceAmount" label={t("priceLunch")} className={priceField}>
						<AmountInput
							unit={t("yen")}
							value={lunch}
							invalidText={draft.invalidAmounts.lunchPriceAmount}
							autoFocus={isAdding && lunch === null}
							onChange={(...entered) => onChange(enterAmount(draft, "lunchPriceAmount", ...entered))}
						/>
					</Field>
				)}
				{!(isLeft && !isBoth) && (
					<Field key={amountKey} label={t(hasLunchField || isLeft ? "priceDinner" : "price")} className={priceField}>
						<AmountInput
							unit={t("yen")}
							value={amount}
							invalidText={draft.invalidAmounts[amountKey]}
							aria-invalid={isInvalid}
							aria-describedby={isInvalid ? `${errorId} ${guideId}` : undefined}
							onChange={(...entered) => onChange(enterAmount(draft, amountKey, ...entered))}
						/>
						{isInvalid && (
							<p id={errorId} className="text-note font-semibold text-danger">
								{reason}
							</p>
						)}
					</Field>
				)}
				{/* 税の区分は両方の価格に適用するため、ランチの価格だけの操作より先に、価格の欄の隣（狭い幅では直下）に置く */}
				<BesideField className={cx(hasLunchField && "@max-[480px]:hidden")}>
					<ChipGroup
						label={t("priceTax")}
						options={[
							{ value: "in", label: t("taxIncluded") },
							{ value: "out", label: t("taxExcluded") },
						]}
						value={draft.priceIncludesTax ? "in" : "out"}
						onChange={(value) => onChange({ priceIncludesTax: value === "in" })}
					/>
				</BesideField>
				{isBoth && !isLeft && !hasLunchField && (
					<BesideField className="@max-[560px]:hidden">
						<Button
							variant="quiet"
							icon={<Plus aria-hidden className="size-4" />}
							className={LUNCH_BUTTON}
							onClick={() => {
								setIsAdding(true);
								onChange({ hasLunchPrice: true });
							}}>
							{t("priceLunchAdd")}
						</Button>
					</BesideField>
				)}
				{isInvalid && (
					<p id={guideId} className="basis-full text-note text-ink-2">
						{guide}
					</p>
				)}
				{!isInvalid && !hasInvalidAmount && hasLunchField && lunch === null && (
					<p className="-mt-1 basis-full text-note text-ink-3">{t("priceLunchHint")}</p>
				)}
				{hasLunchField && (
					<div className="-my-2 basis-full">
						<Button
							variant="quiet"
							icon={<Minus aria-hidden className="size-4" />}
							className={LUNCH_BUTTON}
							onClick={removeLunch}>
							{t("priceLunchRemove")}
						</Button>
					</div>
				)}
				<div className="-mt-1 flex basis-full flex-col gap-2 text-note text-ink-3 empty:hidden">
					{lunchCheck && (
						<LunchQuestion
							draft={draft}
							check={lunchCheck}
							hasError={error !== null}
							onKeep={onConfirmLunch}
							onDrop={() => (draft.lunchPriceAmount === null ? onChange({ priceAmount: null }) : removeLunch())}
						/>
					)}
					{!draft.priceIncludesTax && amount !== null && !isLeft && !hasInvalidAmount && (
						<p>
							{lunch === null
								? t("guestSees", { price: taxed(amount) })
								: t("guestSeesLunch", { price: taxed(amount), lunch: taxed(lunch) })}
						</p>
					)}
				</div>
				<Field label={t("priceNote")} className="mt-2 basis-full">
					<Input
						value={draft.priceNote}
						maxLength={50}
						// ランチの価格がある料理は、時価では登録できない
						placeholder={t(hasLunchField ? "priceNoteHintFixed" : "priceNoteHint")}
						onChange={(event) => onChange({ priceNote: event.target.value })}
					/>
				</Field>
			</div>
		</section>
	);
}

/** 入力欄の隣に置く操作。欄の名前と同じ高さを空け、欄の下に文が出ても、操作の位置を変えない。className は、空けた行に付ける */
const BesideField = ({ className, children }: { className?: string; children: ReactNode }) => (
	<div className="flex flex-col gap-1.5">
		<span aria-hidden className={cx("text-body", className)}>
			&nbsp;
		</span>
		{children}
	</div>
);

/** ランチの価格の確認。確認が必要な理由と、選択した結果の価格を示す。選択するまで保存できないため、補足の説明の枠と区別する（Notice の warn と同じ色） */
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
	const lunch = text(lunchPriceOf(draft));
	const price = text(draft.priceAmount);
	const isBoth = servesBoth(draft);
	// 価格を 1 つだけ登録した料理には、代わりに使う価格が無い
	const isOnly = draft.lunchPriceAmount === null;
	const title = t(check === "left" ? "lunchQuestion" : "lunchZeroQuestion");
	return (
		<div
			role="group"
			aria-label={title}
			tabIndex={-1}
			data-invalid={hasError}
			aria-describedby={bodyId}
			className="flex flex-col gap-2 rounded-m border border-caution-line bg-warn-tint px-3.5 py-3 outline-none">
			<p
				role={hasError ? "alert" : undefined}
				className={cx("text-body font-bold", hasError ? "text-danger" : "text-ink")}>
				{hasError ? t(check === "left" ? "needLunchPrice" : "needLunchZero") : title}
			</p>
			<p id={bodyId} className="text-note text-ink-2">
				{t(check === "left" ? "lunchLeftBody" : "lunchZeroBody", { lunch })}
			</p>
			<div className="flex flex-wrap gap-2">
				<Button onClick={onKeep}>{t(isBoth ? "lunchKeepBoth" : "lunchKeep", { lunch, price })}</Button>
				<Button onClick={onDrop}>
					{isOnly ? t("lunchClear") : t(isBoth ? "lunchDropBoth" : "lunchKeep", { lunch: price, price })}
				</Button>
			</div>
		</div>
	);
}
