import type { BillingStoreLines, BillingTax } from "@shared/contracts/billing";
import { useState } from "react";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { Button } from "../../ui";
import { useMoney } from "../payments/money";
import { billingMessages } from "./messages";
import { unitMinor } from "./words";

/** 明細。見込みと請求書で同じ形を使う。割引・還元は負の行で見せる */
export function Breakdown({
	stores,
	taxes,
	subtotalMinor,
	totalMinor,
	currency,
	isFoldable = false,
}: {
	stores: readonly BillingStoreLines[];
	taxes: readonly BillingTax[];
	subtotalMinor: number;
	totalMinor: number;
	currency: string;
	/** 店舗が多いときは、明細を閉じて店舗ごとの小計から見せる */
	isFoldable?: boolean;
}) {
	const t = useT(billingMessages);
	const locale = useLocale();
	const money = useMoney(currency);
	const canFold = isFoldable && stores.length > 1;
	const [isOpen, setIsOpen] = useState(!canFold);
	const row = "px-0 py-1.5 align-top";
	return (
		<>
			{canFold && (
				<Button className="self-start" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
					{t(isOpen ? "hideLines" : "showLines")}
				</Button>
			)}
			<table className="w-full border-collapse text-body">
				<caption className="sr-only">{t("breakdown")}</caption>
				<thead>
					<tr className="border-b border-line-strong text-note text-ink-3">
						<th scope="col" className="py-1.5 text-left font-semibold">
							{t("item")}
						</th>
						<th scope="col" className="py-1.5 text-right font-semibold whitespace-nowrap">
							{t("amount")}
						</th>
					</tr>
				</thead>
				{stores.map((store) => (
					<tbody key={store.storeId} className="border-b border-line">
						<tr>
							<th scope="rowgroup" className={cx("pt-3 pr-3 text-left font-bold", isOpen ? "pb-1" : "pb-3")}>
								{store.name}
							</th>
							<td className={cx("pt-3 text-right font-bold tabular-nums", isOpen ? "pb-1" : "pb-3")}>
								{money(store.subtotalMinor)}
							</td>
						</tr>
						{isOpen &&
							store.lines.map((line, index) => (
								<tr key={`${line.item}:${line.rule ?? ""}:${index}`} className="last:[&>td]:pb-3">
									<td className={cx(row, "pr-3 pl-3 text-ink-2")}>
										{line.name}
										{line.unitMilli !== null && (
											<span className="block text-note text-ink-3">
												{t("quantity", {
													n: line.quantity.toLocaleString(locale),
													price: money(unitMinor(line.unitMilli)),
												})}
											</span>
										)}
									</td>
									<td className={cx(row, "text-right whitespace-nowrap text-ink-2 tabular-nums")}>
										{money(line.amountMinor)}
									</td>
								</tr>
							))}
					</tbody>
				))}
				<tfoot>
					<tr>
						<td className={cx(row, "pt-3 pr-3")}>{t("subtotal")}</td>
						<td className={cx(row, "pt-3 text-right tabular-nums")}>{money(subtotalMinor)}</td>
					</tr>
					{taxes.map((tax) => (
						<tr key={tax.rateBp}>
							<td className={cx(row, "pr-3")}>
								{t("tax", { rate: tax.rateBp / 100, amount: money(tax.taxableMinor) })}
							</td>
							<td className={cx(row, "text-right tabular-nums")}>{money(tax.taxMinor)}</td>
						</tr>
					))}
					<tr className="border-t border-line-strong font-bold">
						<td className={cx(row, "pr-3")}>{t("total")}</td>
						<td className={cx(row, "text-right tabular-nums")}>{money(totalMinor)}</td>
					</tr>
				</tfoot>
			</table>
		</>
	);
}
