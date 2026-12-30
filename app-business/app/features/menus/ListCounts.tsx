import type { BillingOverview } from "@shared/contracts/billing";
import type { MenuItem } from "@shared/domain/menu";
import { Link } from "react-router";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { billingPath } from "../billing/words";
import { usePaymentsQuery } from "../payments/api";
import { countsOf } from "./catalog";
import { listMessages } from "./listMessages";
import { PANEL } from "./Panel";
import { LINK_TEXT } from "./tone";

/**
 * 登録の状況。公開中の料理と写真の現在の数と、割引の条件に必要な数を表示する。
 *
 * 【設計】写真は 1 品ごとには必須とせず、店舗全体の枚数を条件にする（#2286）。必要な数は料金の版にあり、
 * 契約の内容を確認できる利用者にだけ表示する（権限の無い利用者には現在の数だけを表示する）。
 */
export function ListCounts({ items }: { items: readonly MenuItem[] }) {
	const t = useT(listMessages);
	const { store, can, isDemo } = useStore();
	const canSeeBilling = can("billing:read") && !isDemo;
	const { data } = usePaymentsQuery<BillingOverview>(billingPath(store.organizationId), { isEnabled: canSeeBilling });
	const checks = data?.stores
		.find(({ storeId }) => storeId === store.id)
		?.contract?.rules.flatMap((rule) => rule.checks);
	const needOf = (key: "menu_items" | "photos") => checks?.find(({ check }) => check === key)?.need ?? null;
	const counts = countsOf(items);
	const cells = [
		{ key: "countPriced", current: counts.priced, need: needOf("menu_items"), unit: "countItems" },
		{ key: "countPhotos", current: counts.photos, need: needOf("photos"), unit: "countShots" },
	] as const;
	const hasNeed = cells.some(({ need }) => need !== null);
	return (
		<section className={cx(PANEL, "flex flex-wrap items-center gap-x-8 gap-y-3 px-[18px] py-3 max-md:px-4")}>
			<Cell label={t("countPublished")} value={t("countItems", { n: counts.published })} />
			{cells.map(({ key, current, need, unit }) => {
				const isMet = need !== null && current >= need;
				return (
					<Cell
						key={key}
						label={t(key)}
						value={
							need === null || isMet
								? t(unit, { n: current })
								: t("countOf", { n: current, need: t(unit, { n: need }) })
						}
						note={
							need === null
								? undefined
								: isMet
									? t("countMet", { need: t(unit, { n: need }) })
									: t("countLeft", { left: t(unit, { n: need - current }) })
						}
						isMet={isMet}
					/>
				);
			})}
			{hasNeed && (
				<p className="flex-1 text-note text-ink-3 md:min-w-48">
					{/* 幅の狭い画面では、料理の一覧を先に表示するため、説明を省略する */}
					<span className="max-md:hidden">{t("countNote")} </span>
					<Link to="/app/org/billing" className={cx(LINK_TEXT, "font-semibold whitespace-nowrap")}>
						{t("toBilling")}
					</Link>
				</p>
			)}
		</section>
	);
}
function Cell({ label, value, note, isMet }: { label: string; value: string; note?: string; isMet?: boolean }) {
	return (
		<div className="flex flex-col">
			<span className="text-sub text-ink-3">{label}</span>
			<span className="flex items-baseline gap-2">
				<strong className="text-section tabular-nums">{value}</strong>
				{note && <span className={cx("text-note font-semibold", isMet ? "text-ok" : "text-warn")}>{note}</span>}
			</span>
		</div>
	);
}
