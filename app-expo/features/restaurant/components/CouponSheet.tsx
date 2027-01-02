import type { PublicCoupon } from "@shared/contracts/coupons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { BottomSheet } from "@/components/BottomSheet";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { CouponCard } from "@/features/booking/components/Coupons";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";

/** #2404 店舗詳細の券を押して開く、クーポンの全件と条件の全文。利用の選択は、予約の手続きの中で行う */
export function CouponSheet({ coupons, onClose }: { coupons: readonly PublicCoupon[]; onClose: () => void }) {
	const styles = useThemedStyles(createStyles);
	return (
		<BottomSheet title={i18n.t("Booking.coupon.title")} onClose={onClose} testID="restaurant-detail-coupon-sheet">
			<View style={styles.list}>
				{coupons.map((coupon) => (
					<CouponCard key={coupon.id} coupon={coupon} />
				))}
				<Text {...localeTextProps(i18n.locale, styles.how)}>{i18n.t("Booking.coupon.how")}</Text>
			</View>
		</BottomSheet>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		list: { gap: 12, paddingHorizontal: 16 },
		how: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
	});
