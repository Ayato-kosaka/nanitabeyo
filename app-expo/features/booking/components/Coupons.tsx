import type { PublicCoupon, ReservationCoupon } from "@shared/contracts/coupons";
import { TicketPercent } from "lucide-react-native";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { RowDivider } from "@/components/Section";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { ChoiceRow } from "@/features/booking/components/ChoiceRow";
import { Block } from "@/features/booking/components/parts";
import { couponText } from "@/features/booking/lib/coupon";
import { useBookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";

/** クーポン 1 枚。上の罫線から下が 1 枚分。店のページと予約の確認で同じものを使う */
export function CouponCard({ coupon }: { coupon: Omit<PublicCoupon, "id"> }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { benefit, conditions } = couponText(coupon, useBookingFormat());
	return (
		<View style={styles.card} testID="coupon-card">
			<TicketPercent size={20} color={colors.textPrimaryAlt} />
			<View style={styles.text}>
				<Text {...localeTextProps(i18n.locale, styles.title)}>{coupon.title}</Text>
				<Text {...localeTextProps(i18n.locale, styles.benefit)}>{benefit}</Text>
				{conditions.map((line) => (
					<Text key={line} {...localeTextProps(i18n.locale, styles.note)}>
						{line}
					</Text>
				))}
			</View>
		</View>
	);
}

/** 予約で使う 1 枚を選ぶ。使わないのが最初の値（期間の外の来店日で消える 1 枚を、知らないうちに選ばせない） */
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
		<Block title={i18n.t("Booking.coupon.title")} testID="booking-coupons">
			<Text {...localeTextProps(i18n.locale, styles.note)}>{i18n.t("Booking.coupon.lead")}</Text>
			<View accessibilityRole="radiogroup" accessibilityLabel={i18n.t("Booking.coupon.title")}>
				<ChoiceRow
					name={i18n.t("Booking.coupon.none")}
					isSelected={couponId === null}
					onPress={() => onCoupon(null)}
					testID="booking-coupon-none"
				/>
				{coupons.map((coupon, index) => {
					const { benefit, conditions } = couponText(coupon, format);
					return (
						<ChoiceRow
							key={coupon.id}
							name={coupon.title}
							note={benefit}
							description={conditions.join("\n")}
							isSelected={couponId === coupon.id}
							isLast={index === coupons.length - 1}
							onPress={() => onCoupon(coupon.id)}
							testID={`booking-coupon-${coupon.id}`}
						/>
					);
				})}
			</View>
		</Block>
	);
}

/** 予約に付いているクーポン。取り消した予約など、使う機会の無くなったものは出さない */
export function AttachedCoupon({ coupon }: ReservationCoupon) {
	const styles = useThemedStyles(createStyles);
	if (!coupon) return null;
	const { state, reason } = coupon;
	const note = state === "reserved" ? "attachedNote" : reason === "out_of_period" ? "outOfPeriod" : null;
	if (note === null && state !== "used") return null;
	return (
		<Block title={i18n.t(state === "used" ? "Booking.coupon.used" : "Booking.coupon.attached")} testID="booking-coupon">
			<CouponCard coupon={coupon} />
			<RowDivider inset={false} />
			{note ? <Text {...localeTextProps(i18n.locale, styles.note)}>{i18n.t(`Booking.coupon.${note}`)}</Text> : null}
		</Block>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		card: {
			flexDirection: "row",
			alignItems: "flex-start",
			gap: 12,
			paddingTop: 12,
			paddingBottom: 2,
			borderTopWidth: 1,
			borderTopColor: c.borderMuted,
		},
		text: { flex: 1, gap: 3 },
		title: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		benefit: { fontSize: 14, lineHeight: 21, color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
	});
