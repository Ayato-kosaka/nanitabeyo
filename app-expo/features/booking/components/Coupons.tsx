import type { PublicCoupon, ReservationCoupon } from "@shared/contracts/coupons";
import { Gift } from "lucide-react-native";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { ChoiceRow } from "@/features/booking/components/ChoiceRow";
import { Block } from "@/features/booking/components/parts";
import { couponHeadline, couponText } from "@/features/booking/lib/coupon";
import { useBookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";

/** クーポン 1 枚。店舗詳細と予約の確認で同じものを使う。受け取れる内容を先に、条件を後に書く */
export function CouponCard({ coupon }: { coupon: Omit<PublicCoupon, "id"> }) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const headline = couponHeadline(coupon, format);
	const { benefit, conditions } = couponText(coupon, format);
	return (
		<View style={styles.card} testID="coupon-card">
			<Text {...localeTextProps(i18n.locale, styles.title)}>{headline}</Text>
			{coupon.benefitKind === "item" ? (
				<Text {...localeTextProps(i18n.locale, styles.benefit)}>{benefit}</Text>
			) : (
				<Text {...localeTextProps(i18n.locale, styles.benefit)}>{coupon.title}</Text>
			)}
			{conditions.map((line) => (
				<Text key={line} {...localeTextProps(i18n.locale, styles.note)}>
					{line}
				</Text>
			))}
		</View>
	);
}

/** 予約で使う 1 枚を選ぶ。初期値は「利用しない」（利用者が気付かないうちにクーポンを使わせない） */
export function CouponPicker({
	coupons,
	couponId,
	onCoupon,
}: {
	/** その来店日に使えるものだけ */
	coupons: readonly PublicCoupon[];
	couponId: string | null;
	onCoupon: (id: string | null) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	if (coupons.length === 0) return null;
	return (
		<Block icon={Gift} title={i18n.t("Booking.coupon.title")} testID="booking-coupons">
			<View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel={i18n.t("Booking.coupon.title")}>
				{coupons.map((coupon) => (
					<ChoiceRow
						key={coupon.id}
						name={couponHeadline(coupon, format)}
						description={couponText(coupon, format).conditions.join("\n")}
						isSelected={couponId === coupon.id}
						onPress={() => onCoupon(coupon.id)}
						testID={`booking-coupon-${coupon.id}`}
					/>
				))}
				<ChoiceRow
					name={i18n.t("Booking.coupon.none")}
					isSelected={couponId === null}
					onPress={() => onCoupon(null)}
					testID="booking-coupon-none"
				/>
			</View>
		</Block>
	);
}

/** 予約に付いているクーポン。キャンセルした予約など、使う機会の無いものは表示しない */
export function AttachedCoupon({ coupon }: ReservationCoupon) {
	const styles = useThemedStyles(createStyles);
	if (!coupon) return null;
	const { state, reason } = coupon;
	const note = state === "reserved" ? "attachedNote" : reason === "out_of_period" ? "outOfPeriod" : null;
	if (note === null && state !== "used") return null;
	return (
		<Block
			icon={Gift}
			title={i18n.t(state === "used" ? "Booking.coupon.used" : "Booking.coupon.attached")}
			testID="booking-coupon">
			<CouponCard coupon={coupon} />
			{note ? <Text {...localeTextProps(i18n.locale, styles.note)}>{i18n.t(`Booking.coupon.${note}`)}</Text> : null}
		</Block>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		choices: { gap: 12 },
		card: {
			gap: 3,
			paddingHorizontal: 14,
			paddingVertical: 12,
			borderRadius: 16,
			borderWidth: 2,
			borderColor: c.borderFaint,
			backgroundColor: c.surface,
		},
		title: { fontSize: 16, lineHeight: 23, fontWeight: "700", color: c.textPrimary },
		benefit: { fontSize: 14, lineHeight: 21, color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
	});
