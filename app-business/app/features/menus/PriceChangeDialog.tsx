import type { MenuItemChange } from "@shared/contracts/menus";
import {
	changePrice,
	changeStorePrices,
	priceAt,
	SERVING_SLOTS,
	type MenuItem,
	type PriceChange,
	type ServingSlot,
} from "@shared/domain/menu";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, ChipGroup, Dialog, Field, List, Select } from "../../ui";
import { AmountInput } from "./AmountInput";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { shownPrices } from "./serving";
import { money } from "./text";
import { stopAtInvalidAmount } from "./wholeNumber";

const CHANNELS = {
	priceStore: "priceAmount",
	priceTakeout: "takeoutPriceAmount",
	priceDelivery: "deliveryPriceAmount",
} as const;
const HOWS = ["up", "down", "rateUp", "rateDown", "set"] as const;
type How = (typeof HOWS)[number];
const ROUNDS = ["1", "10", "50", "100"] as const;
const SHOWN = 5;

function toChange(how: How, value: number): PriceChange {
	switch (how) {
		case "up":
			return { kind: "add", amount: value };
		case "down":
			return { kind: "add", amount: -value };
		case "rateUp":
			return { kind: "rate", bp: value * 100 };
		case "rateDown":
			return { kind: "rate", bp: -value * 100 };
		case "set":
			return { kind: "set", amount: value };
	}
}

/** 一括の値上げ・値下げ。確定する前に、変更後の価格を実際の料理で表示する */
export function PriceChangeDialog({
	items,
	onClose,
	onApply,
}: {
	items: readonly MenuItem[];
	onClose: () => void;
	onApply: (setOf: (item: MenuItem) => MenuItemChange) => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const [channel, setChannel] = useState<keyof typeof CHANNELS>("priceStore");
	const [how, setHow] = useState<How>("up");
	const [value, setValue] = useState<number | null>(null);
	const [round, setRound] = useState<(typeof ROUNDS)[number]>("10");
	const field = CHANNELS[channel];
	const isRate = how === "rateUp" || how === "rateDown";
	const changeOf = (item: MenuItem): MenuItemChange => {
		if (value === null) return {};
		const change = toChange(how, value);
		const roundTo = isRate ? Number(round) : 1;
		// 店内の価格は、ランチの価格を別に登録している料理では、ランチとディナーの両方を変える
		return field === "priceAmount"
			? changeStorePrices(item, change, roundTo)
			: { [field]: changePrice(item[field], change, roundTo) };
	};
	const changing = items.filter((item) =>
		Object.entries(changeOf(item)).some(([key, next]) => next !== item[key as keyof MenuItem]),
	);
	/** 変更の前後の価格。ランチの価格を別に登録している料理では、ランチとディナーの両方を示す */
	const changesOf = (item: MenuItem): { slot: ServingSlot | null; before: number | null; after: number | null }[] => {
		const next = { ...item, ...changeOf(item) };
		if (field !== "priceAmount") return [{ slot: null, before: item[field], after: next[field] }];
		if (shownPrices(item).lunch === null)
			return [{ slot: null, before: shownPrices(item).amount, after: shownPrices(next).amount }];
		return SERVING_SLOTS.map((slot) => ({ slot, before: priceAt(item, slot), after: priceAt(next, slot) }));
	};
	const withLunch = changing.filter((item) => changesOf(item).length > 1).length;
	/** 店内の価格だけを変更し、持ち帰り・配達の価格が元のまま残る料理 */
	const keepingOthers =
		field !== "priceAmount"
			? 0
			: changing.filter((item) => item.takeoutPriceAmount !== null || item.deliveryPriceAmount !== null).length;
	const skipped = how === "set" ? 0 : items.filter((item) => item[field] === null).length;
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("priceChangeTitle", { n: items.length })}
			footer={
				<Button
					variant="primary"
					disabledReason={changing.length > 0 ? undefined : t(value === null ? "priceNeedValue" : "priceNoChange")}
					onClick={() => {
						if (stopAtInvalidAmount()) return;
						onApply(changeOf);
						onClose();
					}}>
					{t("priceApply", { n: changing.length || items.length })}
				</Button>
			}>
			<ChipGroup
				label={t("priceWhich")}
				options={(Object.keys(CHANNELS) as (keyof typeof CHANNELS)[]).map((key) => ({ value: key, label: t(key) }))}
				value={channel}
				onChange={setChannel}
			/>
			<div className="grid grid-cols-2 gap-3">
				<Field label={t("priceHow")}>
					<Select options={HOWS.map((key) => ({ value: key, label: t(`how_${key}`) }))} value={how} onChange={setHow} />
				</Field>
				<Field label={t(isRate ? "rate" : "amount")}>
					<AmountInput
						kind={isRate ? "rate" : how === "set" ? "price" : "amount"}
						unit={isRate ? "%" : common("yen")}
						max={isRate ? 100 : undefined}
						value={value}
						onChange={setValue}
					/>
				</Field>
			</div>
			{isRate && (
				<Field label={t("round")}>
					<Select
						options={ROUNDS.map((key) => ({ value: key, label: t("roundTo", { n: key }) }))}
						value={round}
						onChange={setRound}
					/>
				</Field>
			)}
			{changing.length > 0 && (
				<section className="flex flex-col gap-1">
					<h3 className="text-body font-semibold">{t("priceAfter")}</h3>
					{withLunch > 0 && <p className="text-note text-ink-2">{t("priceWithLunch", { n: withLunch })}</p>}
					{keepingOthers > 0 && <p className="text-note text-ink-2">{t("priceOthersKept", { n: keepingOthers })}</p>}
					<List>
						{changing.slice(0, SHOWN).map((item) => (
							<li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5 text-body">
								<span className="min-w-0 flex-1 basis-32 [overflow-wrap:anywhere]">{item.name}</span>
								<span className="flex shrink-0 flex-col items-end tabular-nums">
									{changesOf(item).map(({ slot, before, after }) => (
										<span key={slot}>
											{slot && <span className="text-note text-ink-3">{common(`slot_${slot}`)} </span>}
											<span className="text-ink-3">{before === null ? common("noPrice") : money(before)} → </span>
											<strong>{money(after ?? 0)}</strong>
										</span>
									))}
								</span>
							</li>
						))}
					</List>
					{changing.length > SHOWN && (
						<p className="text-note text-ink-3">{t("priceMore", { n: changing.length - SHOWN })}</p>
					)}
				</section>
			)}
			{skipped > 0 && <p className="text-note text-ink-3">{t("priceSkipped", { n: skipped })}</p>}
		</Dialog>
	);
}
