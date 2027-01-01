import { useT } from "../../../lib/i18n";
import { ChipGroup } from "../../../ui";
import { menuMessages } from "../messages";
import { pricesText, slotsText } from "../text";
import { readingMessages } from "./messages";
import type { Compared, RowChoice, RowPlan } from "./plan";

type CheckReason = Exclude<NonNullable<RowPlan["check"]>["reason"], "joined">;

/** 登録済みの料理・ほかの行との違いと、その扱い。変わる値だけを太字で示す */
export function RowTreatment({
	name,
	plan,
	onChoose,
}: {
	name: string;
	plan: RowPlan;
	onChoose: (choice: RowChoice) => void;
}) {
	const t = useT(readingMessages);
	const common = useT(menuMessages);
	const { check, kind, target, prices, changed } = plan;
	const priceOf = (item: Compared, other: Compared) => {
		const price = pricesText(item, common);
		// 税の区分が異なる場合だけ、区分を付ける
		const isTaxShown = item.priceIncludesTax !== null && other.priceIncludesTax === !item.priceIncludesTax;
		return isTaxShown
			? t("priceWithTax", { price, tax: common(item.priceIncludesTax ? "taxIncluded" : "taxExcluded") })
			: price;
	};
	const lines = (incoming: Compared, current: Compared) =>
		[
			{ key: "price", label: common("price"), from: priceOf(current, incoming), to: priceOf(incoming, current) },
			{
				key: "slots",
				label: common("servingSlots"),
				from: slotsText(current.servingSlots, common),
				to: slotsText(incoming.servingSlots, common),
			},
			{
				key: "section",
				label: common("section"),
				from: current.sectionName ?? t("noSection"),
				to: incoming.sectionName ?? t("noSection"),
			},
			{
				key: "description",
				label: common("description"),
				from: current.description ?? t("noDescription"),
				to: incoming.description ?? t("noDescription"),
			},
		].filter(({ key, from, to }) => {
			// 登録済みの料理の見出しは変えないため、見出しは、まとめる場合だけ比べる
			if (key === "section") return check?.reason === "section_differs";
			return key === "price" || from !== to;
		});
	const result =
		kind === "update"
			? changed.length === 1 && changed[0] === "price" && prices
				? t("resultPrice", { price: pricesText(prices, common) })
				: t("resultUpdate", {
						list: changed.map((field) => common(field)).join(t("listAnd")),
						price: prices ? t("resultWith", { price: pricesText(prices, common) }) : "",
					})
			: kind === "joined"
				? prices
					? t("resultJoined", { name: target ?? "", price: pricesText(prices, common) })
					: t("resultTwin")
				: kind === "create" && prices
					? t("resultLead", { price: pricesText(prices, common) })
					: kind === "create" && check?.value === "new"
						? t("resultNew")
						: kind === "skipped"
							? t("resultSkip")
							: null;
	const isNamesake = check?.reason === "same_name" && check.incoming.description === check.current.description;
	const reason = isNamesake ? "check_same_name_price" : (`check_${check?.reason as CheckReason}` as const);
	if (!check) return result ? <p className="text-note text-ink-2">{result}</p> : null;
	return (
		<div className="flex flex-col gap-2">
			{check.reason !== "joined" && (
				<>
					<p className="text-note font-semibold text-warn">{t(reason)}</p>
					<dl className="grid w-fit max-w-full grid-cols-[auto_auto_auto] gap-x-5 gap-y-0.5 text-note">
						<dt />
						<dd className="text-ink-3">{t(check.isRegistered ? "sideRegistered" : "sideOther")}</dd>
						<dd className="text-ink-3">{t("sideRead")}</dd>
						{lines(check.incoming, check.current).map(({ key, label, from, to }) => (
							<div key={key} className="contents">
								<dt className="text-ink-3">{label}</dt>
								<dd className="[overflow-wrap:anywhere] text-ink-2">{from}</dd>
								<dd className={from === to ? "text-ink-2" : "font-bold [overflow-wrap:anywhere] text-ink"}>{to}</dd>
							</div>
						))}
					</dl>
				</>
			)}
			<ChipGroup
				label={t("treatment", { name })}
				options={check.choices.map((choice) => ({ value: choice, label: t(`choice_${choice}`) }))}
				value={check.value}
				onChange={onChoose}
			/>
			{result && (
				<p role="status" className="text-note text-ink-2">
					{result}
				</p>
			)}
		</div>
	);
}
