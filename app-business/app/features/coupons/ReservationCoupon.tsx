import type { Reservation } from "@shared/domain/ledger/types";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Section } from "../../ui";
import { CheckButtons } from "./CheckButtons";
import { CouponCard } from "./CouponCard";
import { USE_TONES } from "./CouponUsesList";
import { couponMessages } from "./messages";
import { useReservationCoupon } from "./useCoupons";

/** 予約の詳細に置く、設定されたクーポン。無い予約では何も出さない */
export function ReservationCoupon({
	row,
}: {
	row: Pick<Reservation, "id" | "status" | "serviceDate" | "billAmount" | "source">;
}) {
	const t = useT(couponMessages);
	const locale = useLocale();
	const { isDemo } = useStore();
	const version = `${row.status}:${row.serviceDate}:${row.billAmount}`;
	// クーポンは来店客が予約の画面で選ぶ。店舗が受けた予約には付かないので、聞きに行かない
	const { data } = useReservationCoupon(row.id, version, !isDemo && isBookedByGuest(row.source));
	const coupon = data?.coupon;
	if (!coupon) return null;
	const reason = coupon.state === "not_used" && coupon.reason === null ? "staffDecided" : coupon.reason;
	return (
		<Section title={t("title")}>
			<CouponCard coupon={coupon} aside={<Badge tone={USE_TONES[coupon.state]}>{t(coupon.state)}</Badge>} />
			{coupon.state === "check" ? (
				<CheckButtons useId={coupon.useId} minSpend={formatMoney(coupon.minSpendMinor, coupon.currency, locale)} />
			) : (
				reason && <p className="text-note text-ink-3">{t(reason)}</p>
			)}
		</Section>
	);
}

const isBookedByGuest = (source: Reservation["source"]) =>
	source === "store_page" || source === "store_site" || source === "ai_chat";
