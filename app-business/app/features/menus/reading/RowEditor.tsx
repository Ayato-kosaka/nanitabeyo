import { Check, X } from "lucide-react";
import { useT } from "../../../lib/i18n";
import { Button, IconButton, Input } from "../../../ui";
import { AmountInput } from "../AmountInput";
import { confirmRow, editRow, isWaiting, type DraftRow } from "./draft";
import { readingMessages } from "./messages";

/** 読み取った 1 行。確認が要る行には、理由と «この内容で確定する» が付く */
export function RowEditor({
	row,
	onChange,
	onRemove,
	onFocus,
	onShowPhoto,
	photoClassName,
}: {
	row: DraftRow;
	onChange: (row: DraftRow) => void;
	onRemove: () => void;
	onFocus: () => void;
	onShowPhoto?: () => void;
	photoClassName?: string;
}) {
	const t = useT(readingMessages);
	const isNameless = row.name.trim() === "";
	return (
		<li className="flex flex-col gap-1.5 py-3" onFocus={onFocus}>
			{row.isDoubted && <span className="text-note text-ink-3">{row.section || t("noSection")}</span>}
			<div className="flex items-start gap-2 max-sm:flex-wrap">
				<Input
					aria-label={t("name")}
					aria-invalid={isNameless || undefined}
					className="min-w-0 flex-1 max-sm:basis-full"
					maxLength={200}
					value={row.name}
					onChange={(event) => onChange(editRow(row, { name: event.target.value }))}
				/>
				<div className="w-36 max-sm:flex-1">
					<AmountInput
						aria-label={t("price", { name: row.name })}
						unit={t("yen")}
						value={row.price}
						onChange={(price) => onChange(editRow(row, { price }))}
					/>
				</div>
				<IconButton label={t("remove", { name: row.name })} onClick={onRemove}>
					<X aria-hidden className="size-5" />
				</IconButton>
			</div>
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
							<ul className="min-w-[min(100%,14rem)] flex-1 text-note font-semibold text-warn">
								{row.issues.map((issue) => (
									<li key={issue}>{t(`issue_${issue}`)}</li>
								))}
							</ul>
							<Button onClick={() => onChange(confirmRow(row))}>{t("confirm")}</Button>
						</>
					) : (
						<span className="flex flex-1 items-center gap-1 text-note font-semibold text-ok">
							<Check aria-hidden className="size-4" />
							{t("confirmed")}
						</span>
					)}
					{onShowPhoto && (
						<Button variant="quiet" className={photoClassName} onClick={onShowPhoto}>
							{t("seePhoto", { n: row.page + 1 })}
						</Button>
					)}
				</div>
			)}
		</li>
	);
}
