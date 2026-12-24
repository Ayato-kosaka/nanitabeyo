import type { CouponUseView } from "@shared/contracts/coupons";
import type { CouponUseState } from "@shared/domain/coupon";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { useState } from "react";
import { Link } from "react-router";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button, ChipGroup, EmptyState, ErrorState, SkeletonRows, type BadgeTone } from "../../ui";
import { useMoment } from "../payments/money";
import { CheckButtons } from "./CheckButtons";
import { couponMessages } from "./messages";
import { useCouponUses } from "./useCoupons";

export const USE_TONES: Record<CouponUseState, BadgeTone> = {
	reserved: "neutral",
	check: "warn",
	used: "ok",
	not_used: "neutral",
	released: "neutral",
};
const FILTERS = ["all", "check", "reserved", "used"] as const;
type Filter = (typeof FILTERS)[number];

/** どの予約でクーポンが使われるか・使われたか。会計額が分からないものは、ここで店舗が決める */
export function CouponUsesList() {
	const t = useT(couponMessages);
	const [filter, setFilter] = useState<Filter>("all");
	const uses = useCouponUses(filter === "all" ? null : filter);
	const rows = uses.data?.pages.flatMap((page) => page.items) ?? [];
	return (
		<div className="flex flex-col gap-3">
			<ChipGroup
				label={t("filter")}
				options={FILTERS.map((value) => ({ value, label: t(`filter_${value}`) }))}
				value={filter}
				onChange={setFilter}
			/>
			{uses.error && !uses.data ? (
				<ErrorState error={uses.error} onRetry={() => void uses.refetch()} />
			) : !uses.data ? (
				<SkeletonRows />
			) : rows.length === 0 ? (
				filter === "all" ? (
					<EmptyState title={t("usesEmptyTitle")} body={t("usesEmptyBody")} />
				) : (
					<EmptyState title={t("usesNoneInFilter")} />
				)
			) : (
				<>
					<ul className="divide-y divide-line border-y border-line">
						{rows.map((use) => (
							<UseRow key={use.id} use={use} />
						))}
					</ul>
					{uses.hasNextPage && (
						<Button className="self-center" isBusy={uses.isFetchingNextPage} onClick={() => void uses.fetchNextPage()}>
							{t("showMore")}
						</Button>
					)}
				</>
			)}
		</div>
	);
}

function UseRow({ use }: { use: CouponUseView }) {
	const t = useT(couponMessages);
	const locale = useLocale();
	const { store } = useStore();
	const moment = useMoment(store);
	const name = use.guestName ?? t("noName");
	const reason = use.state === "not_used" && use.reason === null ? "staffDecided" : use.reason;
	return (
		<li className="flex flex-col gap-2 pt-1 pb-3">
			<div className="flex flex-col gap-0.5">
				<div className="flex items-center justify-between gap-3">
					<Link
						to={`/app/${store.id}/reservations/${use.reservationId}`}
						aria-label={t("openReservation", { name })}
						className="inline-flex min-h-tap min-w-0 flex-wrap items-center gap-x-3 text-section font-bold underline-offset-4 hover-fine:underline">
						<span className="min-w-0 break-words">{name}</span>
						<span className="text-body font-normal text-ink-2">{t("people", { n: use.partySize })}</span>
					</Link>
					<Badge tone={USE_TONES[use.state]}>{t(use.state)}</Badge>
				</div>
				<span className="text-body">
					{moment.visit(use.startMs)}
					{use.billMinor !== null && ` ／ ${t("bill", { amount: formatMoney(use.billMinor, use.currency, locale) })}`}
				</span>
				<span className="text-note text-ink-3">{use.title}</span>
				{reason && use.state !== "check" && <span className="text-note text-ink-3">{t(reason)}</span>}
			</div>
			{use.state === "check" && (
				<CheckButtons useId={use.id} minSpend={formatMoney(use.minSpendMinor, use.currency, locale)} />
			)}
		</li>
	);
}
