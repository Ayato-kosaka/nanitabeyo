import type { PublicCoupon, ReservationCoupon } from "@shared/contracts/coupons";
import { Gift } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Block, FieldError } from "@/features/booking/components/parts";
import { couponText } from "@/features/booking/lib/coupon";
import { useBookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

type Terms = Omit<PublicCoupon, "id">;

/** 特典の内容・名称・条件。条件を確認する画面と選ぶ画面で、同じ項目を同じ順に表示する */
function CouponTerms({ coupon }: { coupon: Terms }) {
	const styles = useThemedStyles(createStyles);
	const { headline, name, conditions } = couponText(coupon, useBookingFormat());
	return (
		<View style={styles.terms}>
			<Text {...localeTextProps(i18n.locale, styles.headline)}>{headline}</Text>
			{name ? <Text {...localeTextProps(i18n.locale, styles.name)}>{name}</Text> : null}
			{conditions.map((line) => (
				<Text key={line} {...localeTextProps(i18n.locale, styles.note)}>
					{line}
				</Text>
			))}
		</View>
	);
}

/** クーポン 1 枚。店舗詳細と予約の確認で同じものを使う */
export function CouponCard({
	coupon,
	onBook,
}: {
	coupon: Terms;
	/** この特典を選んだ状態で予約へ進む */ onBook?: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { lightImpact } = useHaptics();
	return (
		<View style={[styles.card, styles.cardBody]} testID="coupon-card">
			<CouponTerms coupon={coupon} />
			{onBook ? (
				<Pressable
					onPress={() => {
						lightImpact();
						onBook();
					}}
					accessibilityRole="button"
					style={({ pressed }) => [styles.book, pressed && styles.pressed]}
					testID="coupon-book">
					<Text style={styles.bookLabel}>{i18n.t("Booking.coupon.book")}</Text>
				</Pressable>
			) : null}
		</View>
	);
}

/**
 * 予約で使う 1 枚を選ぶ。
 *
 * 【設計】選ぶまでは、どれも選択されていない状態で表示する。「利用しない」を最初から選んでおくと、
 * 特典があることに気付かないまま予約が確定する。
 */
export function CouponPicker({
	coupons,
	couponId,
	hasError,
	onCoupon,
	onLayout,
}: {
	/** その来店日に使えるものだけ */
	coupons: readonly PublicCoupon[];
	/** undefined は、まだ選んでいない。null は「利用しない」 */
	couponId: string | null | undefined;
	hasError?: boolean;
	onCoupon: (id: string | null) => void;
	onLayout?: (event: LayoutChangeEvent) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { selectionChanged } = useHaptics();
	if (coupons.length === 0) return null;
	const option = (id: string | null, label: string, content: React.ReactNode) => (
		<Pressable
			key={id ?? "none"}
			onPress={() => {
				selectionChanged();
				onCoupon(id);
			}}
			accessibilityRole="radio"
			aria-checked={couponId === id}
			accessibilityLabel={label}
			testID={`booking-coupon-${id ?? "none"}`}
			style={({ pressed }) => [styles.option, id !== null && styles.optionLine, pressed && styles.pressed]}>
			<View style={[styles.radio, couponId === id && styles.radioOn]}>
				{couponId === id ? <View style={styles.radioDot} /> : null}
			</View>
			<View style={styles.optionText}>{content}</View>
		</Pressable>
	);
	return (
		<Block icon={Gift} title={i18n.t("Booking.coupon.title")} onLayout={onLayout} testID="booking-coupons">
			<View
				style={[styles.card, hasError && styles.cardError]}
				accessibilityRole="radiogroup"
				accessibilityLabel={i18n.t("Booking.coupon.title")}>
				{coupons.map((coupon) => option(coupon.id, coupon.title, <CouponTerms coupon={coupon} />))}
				{option(
					null,
					i18n.t("Booking.coupon.none"),
					<Text {...localeTextProps(i18n.locale, styles.none)}>{i18n.t("Booking.coupon.none")}</Text>,
				)}
			</View>
			{hasError ? <FieldError>{i18n.t("Booking.coupon.choose")}</FieldError> : null}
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
		card: { borderRadius: 16, borderWidth: 1, borderColor: c.borderFaint, backgroundColor: c.surface },
		cardBody: { gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
		cardError: { borderColor: c.dangerEmphasis },
		terms: { gap: 2 },
		headline: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimary },
		name: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		none: { fontSize: 15, lineHeight: 22, color: c.textPrimary },
		pressed: { opacity: 0.6 },
		book: {
			minHeight: 44,
			alignItems: "center",
			justifyContent: "center",
			paddingHorizontal: 16,
			borderRadius: 8,
			backgroundColor: c.ctaBackground,
		},
		bookLabel: { fontSize: 15, fontWeight: "700", color: c.ctaLabel },
		option: { flexDirection: "row", gap: 12, minHeight: 48, marginHorizontal: 14, paddingVertical: 13 },
		optionText: { flex: 1 },
		optionLine: { borderBottomWidth: 1, borderBottomColor: c.divider },
		radio: {
			width: 22,
			height: 22,
			borderRadius: 11,
			borderWidth: 1.5,
			borderColor: c.textSecondary,
			alignItems: "center",
			justifyContent: "center",
		},
		radioOn: { borderColor: c.borderContrast, backgroundColor: c.borderContrast },
		radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.surface },
	});
