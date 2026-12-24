import type { PublicCoupon, PublicCouponList, ReservationCoupon } from "@shared/contracts/coupons";
import { useQuery } from "@tanstack/react-query";
import { useT } from "../../lib/i18n";
import { RadioList } from "../../ui";
import { tokenPathOf, useGuestApi } from "../guest/api";
import { Block } from "../guest/Block";
import { CouponCard } from "./CouponCard";
import { couponTextMessages } from "./guestMessages";
import { useCouponText } from "./text";

const NONE = "none";

/** その来店日に使えるクーポン。取れなくても予約は進められるので、失敗は画面に出さない */
export function useStoreCoupons(storeKey: string, date: string | null): readonly PublicCoupon[] {
	const call = useGuestApi();
	const { data } = useQuery({
		queryKey: ["guest", "coupons", storeKey],
		queryFn: ({ signal }) =>
			call<PublicCouponList>(`/v1/restaurants/${encodeURIComponent(storeKey)}/coupons`, { signal }),
		enabled: date !== null,
		staleTime: 5 * 60_000,
	});
	return date === null
		? []
		: (data?.items ?? []).filter((coupon) => coupon.validFrom <= date && date <= coupon.validUntil);
}

/** 予約で使う 1 枚を選ぶ。はじめは «利用しない»（条件のあるものを、知らないうちに付けない） */
export function CouponPicker({
	coupons,
	value,
	onChange,
}: {
	coupons: readonly PublicCoupon[];
	value: string | null;
	onChange: (id: string | null) => void;
}) {
	const t = useT(couponTextMessages);
	const text = useCouponText();
	return (
		<Block title={t("title")}>
			<p className="text-note text-ink-2">{t("lead")}</p>
			<RadioList
				label={t("title")}
				options={[
					{ value: NONE, label: t("noCoupon") },
					...coupons.map((coupon) => ({
						value: coupon.id,
						label: coupon.title,
						description: [text.benefit(coupon), ...text.conditions(coupon), text.period(coupon)].join(" ／ "),
					})),
				]}
				value={value ?? NONE}
				onChange={(next) => onChange(next === NONE ? null : next)}
			/>
		</Block>
	);
}

/** 予約に付いているクーポン。取り消した予約など、使う機会の無くなったものは出さない */
export function AttachedCoupon({ token, version }: { token: string; version: string }) {
	const t = useT(couponTextMessages);
	const call = useGuestApi();
	const { data } = useQuery({
		queryKey: ["guest", "attached-coupon", token, version],
		queryFn: ({ signal }) => call<ReservationCoupon>(tokenPathOf(token, "/coupon"), { signal }),
	});
	const coupon = data?.coupon;
	if (!coupon) return null;
	const note = coupon.state === "reserved" ? "attachedNote" : coupon.reason === "out_of_period" ? "outOfPeriod" : null;
	if (note === null && coupon.state !== "used") return null;
	return (
		<Block title={t(coupon.state === "used" ? "used" : "attached")}>
			<CouponCard coupon={coupon} />
			{note && <p className="text-note text-ink-2">{t(note)}</p>}
		</Block>
	);
}
