import { guestPrice, type TaxToday } from "@shared/domain/menu";
import { Plus } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { Button, ChipGroup, Field, Input, Notice } from "../../ui";
import { AmountInput } from "./AmountInput";
import type { ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";
import { Panel } from "./Panel";
import { SERVE_CHOICES, serveChoiceOf, shownPrices, slotsFor, withAmount, type LunchCheck } from "./serving";
import { money } from "./text";

/** 提供する時間帯と店内の価格。昼の価格は、昼と夜の両方に提供する料理だけに、必要な場合だけ追加する */
export function ServingField({
	draft,
	saved,
	tax,
	error,
	lunchCheck,
	onConfirmLunch,
	onChange,
}: {
	draft: ItemDraft;
	/** 画面を開いた時点の値 */
	saved: ItemDraft;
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
	const choice = serveChoiceOf(draft);
	const { amount, lunch } = shownPrices(draft);
	const isInvalid = error !== null && !lunchCheck;
	const hasLunchField = choice === "both" && (lunch !== null || isAdding);
	const taxed = (value: number) => money(guestPrice(value, draft, "store", tax)!);
	const removeLunch = () => {
		setIsAdding(false);
		onChange({ lunchPriceAmount: null });
	};
	return (
		<Panel title={t("serving")}>
			<div className="flex flex-col gap-5">
				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap items-start gap-x-4 gap-y-5">
						<Labelled label={t("servingSlots")}>
							<ChipGroup
								label={t("servingSlots")}
								options={SERVE_CHOICES.map((value) => ({ value, label: t(`serve_${value}`) }))}
								value={choice}
								onChange={(next) => onChange({ servingSlots: slotsFor(next, saved) })}
								className="[&>button]:px-3"
							/>
						</Labelled>
						<div className="flex max-w-full flex-col gap-1.5">
							<div className="flex items-end gap-3">
								<Field label={t(hasLunchField ? "priceMain" : "price")} className="w-36 min-w-0">
									<AmountInput
										unit={t("yen")}
										value={amount}
										aria-invalid={isInvalid}
										aria-describedby={isInvalid ? errorId : undefined}
										onChange={(value) => onChange(withAmount(draft, value))}
									/>
								</Field>
								{hasLunchField ? (
									<Field
										label={t("priceLunch")}
										className="w-36 min-w-0"
										aside={
											!lunchCheck && (
												<Button
													variant="quiet"
													aria-label={t("priceLunchRemove")}
													// 項目名の行の高さを変えずに、押す範囲を 44px とする
													className="-my-3 -mr-2.5 !px-2.5 !text-note !text-link"
													onClick={removeLunch}>
													{t("priceLunchRemoveShort")}
												</Button>
											)
										}>
										<AmountInput
											unit={t("yen")}
											value={lunch}
											autoFocus={isAdding && lunch === null}
											placeholder={amount?.toLocaleString("ja-JP")}
											onChange={(lunchPriceAmount) => {
												// 空欄にしても、欄は «取り消す» を押すまで残す
												setIsAdding(true);
												onChange({ lunchPriceAmount });
											}}
										/>
									</Field>
								) : (
									choice === "both" && (
										<Button
											icon={<Plus aria-hidden className="size-4" />}
											className="shrink-0 !px-3"
											onClick={() => setIsAdding(true)}>
											{t("priceLunchAdd")}
										</Button>
									)
								)}
							</div>
							{isInvalid ? (
								<p id={errorId} className="max-w-80 text-note font-semibold text-danger">
									{error}
								</p>
							) : (
								hasLunchField &&
								lunch === null && <p className="max-w-80 text-note text-ink-3">{t("priceLunchHint")}</p>
							)}
						</div>
					</div>
					{lunchCheck && draft.lunchPriceAmount !== null && (
						<div
							role="alert"
							tabIndex={-1}
							data-invalid={error !== null}
							aria-describedby={errorId}
							className="outline-none">
							<Notice
								tone="warn"
								title={t(lunchCheck === "left" ? "lunchLeft" : "lunchZero", { lunch: money(draft.lunchPriceAmount) })}>
								<p id={errorId} className={cx(error && "font-semibold text-danger")}>
									{t(lunchCheck === "left" ? "lunchLeftBody" : "lunchZeroBody")}
								</p>
								<div className="flex flex-wrap gap-2 pt-2">
									<Button onClick={onConfirmLunch}>
										{lunchCheck === "left"
											? t("lunchLeftKeep", { lunch: money(draft.lunchPriceAmount) })
											: t("lunchZeroKeep")}
									</Button>
									<Button onClick={removeLunch}>
										{lunchCheck === "left" && draft.priceAmount !== null
											? t("lunchLeftDrop", { price: money(draft.priceAmount) })
											: t("priceLunchRemove")}
									</Button>
								</div>
							</Notice>
						</div>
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
					{!draft.priceIncludesTax && amount !== null && (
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

const Labelled = ({ label, children }: { label: string; children: ReactNode }) => (
	<div className="flex flex-col gap-1.5">
		<span className="text-body font-semibold">{label}</span>
		{children}
	</div>
);
