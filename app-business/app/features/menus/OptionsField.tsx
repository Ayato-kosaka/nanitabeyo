import { Plus, X } from "lucide-react";
import { useT } from "../../lib/i18n";
import { Button, IconButton, Input, Select } from "../../ui";
import { AmountInput } from "./AmountInput";
import type { ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";

type Row = ItemDraft["options"][number];

/** 大きさ（大盛り・小）と追加（味玉・チーズ）。値段は «品の値段との差» で持つ */
export function OptionsField({ options, onChange }: { options: readonly Row[]; onChange: (options: Row[]) => void }) {
	const t = useT(menuMessages);
	const update = (index: number, part: Partial<Row>) =>
		onChange(options.map((row, at) => (at === index ? { ...row, ...part } : row)));
	return (
		<div role="group" aria-label={t("options")} className="flex flex-col gap-2">
			<span className="text-body font-semibold">{t("options")}</span>
			<p className="-mt-1 text-note text-ink-3">{t("optionsHint")}</p>
			{options.map((row, index) => {
				const n = index + 1;
				const isLower = (row.priceDelta ?? 0) < 0;
				return (
					<div key={index} className="flex flex-col gap-2 border-t border-line pt-2">
						<div className="flex gap-2">
							<Select
								aria-label={t("optionKind", { n })}
								className="w-28 shrink-0"
								options={[
									{ value: "size", label: t("option_size") },
									{ value: "addition", label: t("option_addition") },
								]}
								value={row.kind}
								onChange={(kind) => update(index, { kind })}
							/>
							<Input
								aria-label={t("optionName", { n })}
								value={row.name}
								maxLength={50}
								onChange={(event) => update(index, { name: event.target.value })}
							/>
							<IconButton
								label={t("optionRemove", { n })}
								onClick={() => onChange(options.filter((_, at) => at !== index))}>
								<X aria-hidden className="size-5" />
							</IconButton>
						</div>
						<div className="flex gap-2">
							<Select
								aria-label={t("optionSign", { n })}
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
								aria-label={t("optionDelta", { n })}
								unit={t("yen")}
								className="w-36"
								value={row.priceDelta === null ? null : Math.abs(row.priceDelta)}
								onChange={(amount) =>
									update(index, { priceDelta: amount === null ? null : isLower ? -amount : amount })
								}
							/>
						</div>
					</div>
				);
			})}
			{options.length < 30 && (
				<Button
					variant="quiet"
					icon={<Plus aria-hidden className="size-5" />}
					className="w-fit"
					onClick={() => onChange([...options, { kind: "size", name: "", priceDelta: null }])}>
					{t("optionAdd")}
				</Button>
			)}
		</div>
	);
}
