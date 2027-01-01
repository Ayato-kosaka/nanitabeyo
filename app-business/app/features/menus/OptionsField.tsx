import type { ServingSlot } from "@shared/domain/menu";
import { Plus, X } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { Button, IconButton, Input, Select } from "../../ui";
import { AmountInput } from "./AmountInput";
import { blankOption, lacksOptionName, type DraftOption } from "./itemDraft";
import { menuMessages } from "./messages";
import { optionSlotsOf } from "./serving";

/** サイズ（大盛り・小）と追加（味玉・チーズ）。金額は «料理の価格との差» で持つ */
export function OptionsField({
	options,
	servingSlots,
	error,
	onChange,
}: {
	options: readonly DraftOption[];
	/** 料理を提供する時間帯。«ランチだけのご飯セット» のように、選択できる時間帯を行ごとに指定できる */
	servingSlots: readonly ServingSlot[];
	/** 名前が無く、金額だけを入力した行に示す文 */
	error: string | null;
	onChange: (options: DraftOption[]) => void;
}) {
	const t = useT(menuMessages);
	const update = (index: number, part: Partial<DraftOption>) =>
		onChange(options.map((row, at) => (at === index ? { ...row, ...part } : row)));
	return (
		<div role="group" aria-label={t("options")} className="flex flex-col gap-3">
			<p className="text-note text-ink-3">{t("optionsHint")}</p>
			{options.map((row, index) => {
				const nameOf = (label: string) => t("optionN", { label, n: index + 1 });
				const isLower = (row.priceDelta ?? 0) < 0;
				const served = optionSlotsOf(servingSlots, row.servingSlot);
				const isNameless = error !== null && lacksOptionName(row);
				const errorId = `${row.key}-error`;
				return (
					<div key={row.key} className="flex flex-wrap items-end gap-x-2 gap-y-2.5 border-t border-line pt-2.5">
						<div className="flex basis-full items-end gap-2">
							<Cell label={t("optionKind")} className="w-28 shrink-0">
								<Select
									aria-label={nameOf(t("optionKind"))}
									options={[
										{ value: "size", label: t("option_size") },
										{ value: "addition", label: t("option_addition") },
									]}
									value={row.kind}
									onChange={(kind) => update(index, { kind })}
								/>
							</Cell>
							<Cell label={t("optionName")} className="min-w-0 flex-1">
								<Input
									aria-label={nameOf(t("optionName"))}
									value={row.name}
									maxLength={50}
									aria-invalid={isNameless || undefined}
									aria-describedby={isNameless ? errorId : undefined}
									onChange={(event) => update(index, { name: event.target.value })}
								/>
							</Cell>
							<IconButton
								label={t("optionRemove", { n: index + 1 })}
								onClick={() => onChange(options.filter((_, at) => at !== index))}>
								<X aria-hidden className="size-5" />
							</IconButton>
						</div>
						{isNameless && (
							<p id={errorId} className="-mt-1 basis-full text-note font-semibold text-danger">
								{error}
							</p>
						)}
						<Cell label={t("optionDelta")}>
							<div className="flex gap-2">
								<Select
									aria-label={nameOf(t("optionSign"))}
									className="w-28 shrink-0"
									options={[
										{ value: "up", label: t("optionUp") },
										{ value: "down", label: t("optionDown") },
									]}
									value={isLower ? "down" : "up"}
									onChange={(sign) =>
										update(index, { priceDelta: Math.abs(row.priceDelta ?? 0) * (sign === "down" ? -1 : 1) })
									}
								/>
								<AmountInput
									aria-label={nameOf(t("optionDelta"))}
									kind="amount"
									unit={t("yen")}
									className="w-32"
									value={row.priceDelta === null ? null : Math.abs(row.priceDelta)}
									onChange={(amount, isAmountInvalid) =>
										update(index, { priceDelta: amount === null ? null : isLower ? -amount : amount, isAmountInvalid })
									}
								/>
							</div>
						</Cell>
						{served && (
							<Cell label={t("servingSlots")} className="w-44 shrink-0">
								<Select
									aria-label={nameOf(t("servingSlots"))}
									options={served.choices.map((value) => ({ value, label: t(`serve_${value}`) }))}
									value={served.value}
									onChange={(value) =>
										update(index, { servingSlot: value === "lunch" || value === "dinner" ? value : null })
									}
								/>
							</Cell>
						)}
					</div>
				);
			})}
			{options.length < 30 && (
				<Button
					variant="quiet"
					icon={<Plus aria-hidden className="size-5" />}
					className="-ml-3.5 w-fit"
					onClick={() => onChange([...options, blankOption()])}>
					{t("optionAdd")}
				</Button>
			)}
		</div>
	);
}

/** 項目名と入力欄。読み上げには、何行目かを含む名前（aria-label）を使う */
const Cell = ({ label, className, children }: { label: string; className?: string; children: ReactNode }) => (
	<div className={cx("flex flex-col gap-1", className)}>
		<span aria-hidden className="text-sub text-ink-3">
			{label}
		</span>
		{children}
	</div>
);
