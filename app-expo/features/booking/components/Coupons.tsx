import type { AttachedCoupon, PublicCoupon } from "@shared/contracts/coupons";
import { CalendarCheck, Gift } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { ProseText } from "@/components/BalancedText";
import { BottomSheet } from "@/components/BottomSheet";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Block, type Fact, FieldError, Required } from "@/features/booking/components/parts";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { couponText } from "@/features/booking/lib/coupon";
import { type BookingFormat, useBookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/** 特典の内容・名称・条件・利用できる来店日。店舗詳細と予約の画面で、同じ項目を同じ順に表示する */
function CouponLines({ coupon, isLarge }: { coupon: PublicCoupon; isLarge?: boolean }) {
	const styles = useThemedStyles(createStyles);
	const { headline, name, terms, period } = couponText(coupon, useBookingFormat());
	return (
		<View style={styles.lines}>
			<Text {...localeTextProps(i18n.locale, [styles.headline, isLarge && styles.headlineLarge])}>{headline}</Text>
			{name ? <Text {...localeTextProps(i18n.locale, styles.name)}>{name}</Text> : null}
			{terms ? <ProseText {...localeTextProps(i18n.locale, styles.note)}>{terms}</ProseText> : null}
			<Text {...localeTextProps(i18n.locale, styles.note)}>{period}</Text>
		</View>
	);
}

/** 読み上げの文。行の中の文字と同じ順 */
const spokenOf = (coupon: PublicCoupon, format: BookingFormat): string => {
	const { headline, name, terms, period } = couponText(coupon, format);
	return [headline, name, terms, period].filter(Boolean).join(" ");
};

/** 1 枚だけ選ぶ一覧の行。右から左の言語でも、選択欄は文の先頭側に置く */
function CouponOption({
	label,
	isSelected,
	isLast,
	onPress,
	testID,
	children,
}: {
	label: string;
	isSelected: boolean;
	isLast: boolean;
	onPress: () => void;
	testID: string;
	children: React.ReactNode;
}) {
	const styles = useThemedStyles(createStyles);
	const { selectionChanged } = useHaptics();
	return (
		<Pressable
			onPress={() => {
				selectionChanged();
				onPress();
			}}
			accessibilityRole="radio"
			aria-checked={isSelected}
			accessibilityLabel={label}
			testID={testID}
			style={({ pressed }) => [styles.option, !isLast && styles.optionLine, pressed && styles.pressed]}>
			<View style={[styles.radio, isSelected && styles.radioOn]}>
				{isSelected ? <View style={styles.radioDot} /> : null}
			</View>
			<View style={styles.optionText}>{children}</View>
		</Pressable>
	);
}

/**
 * 店舗詳細から開く、クーポンの一覧。
 *
 * #2235 【設計】黒いボタンは画面の下端に 1 つだけ置く。クーポンごとに置くと、どれを押すべきかが分からない。
 * 1 件目を選択済みで開くため、選び直さない人は 1 回押すだけで予約へ進める。
 * 1 件だけの店舗と、ネット予約を受けていない店舗（onBook が無い）では、選択欄を出さない。
 */
export function CouponSheet({
	coupons,
	onBook,
	onClose,
}: {
	coupons: readonly PublicCoupon[];
	/** この 1 枚を選んだ状態で予約へ進む */
	onBook?: (couponId: string) => void;
	onClose: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const [chosenId, setChosenId] = useState(coupons[0]?.id);
	const canChoose = onBook !== undefined && coupons.length > 1;
	return (
		<BottomSheet
			title={i18n.t("Booking.coupon.title")}
			onClose={onClose}
			testID="restaurant-detail-coupons-sheet"
			footer={
				onBook && chosenId ? (
					<SubmitButton
						label={i18n.t("Booking.coupon.book")}
						icon={CalendarCheck}
						onPress={() => onBook(chosenId)}
						testID="coupon-book"
					/>
				) : undefined
			}>
			<View
				style={styles.sheet}
				accessibilityRole={canChoose ? "radiogroup" : undefined}
				accessibilityLabel={canChoose ? i18n.t("Booking.coupon.title") : undefined}>
				{coupons.map((coupon, index) => {
					const isLast = index === coupons.length - 1;
					return canChoose ? (
						<CouponOption
							key={coupon.id}
							label={spokenOf(coupon, format)}
							isSelected={coupon.id === chosenId}
							isLast={isLast}
							onPress={() => setChosenId(coupon.id)}
							testID={`coupon-option-${coupon.id}`}>
							<CouponLines coupon={coupon} isLarge />
						</CouponOption>
					) : (
						<View key={coupon.id} style={[styles.option, !isLast && styles.optionLine]} testID="coupon-card">
							<CouponLines coupon={coupon} isLarge />
						</View>
					);
				})}
			</View>
		</BottomSheet>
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
	const format = useBookingFormat();
	if (coupons.length === 0) return null;
	return (
		<Block
			icon={Gift}
			title={i18n.t("Booking.coupon.title")}
			aside={<Required value="required" />}
			onLayout={onLayout}
			testID="booking-coupons">
			<View
				style={[styles.card, hasError && styles.cardError]}
				accessibilityRole="radiogroup"
				accessibilityLabel={i18n.t("Booking.coupon.title")}>
				{coupons.map((coupon) => (
					<CouponOption
						key={coupon.id}
						label={spokenOf(coupon, format)}
						isSelected={couponId === coupon.id}
						isLast={false}
						onPress={() => onCoupon(coupon.id)}
						testID={`booking-coupon-${coupon.id}`}>
						<CouponLines coupon={coupon} />
					</CouponOption>
				))}
				<CouponOption
					label={i18n.t("Booking.coupon.none")}
					isSelected={couponId === null}
					isLast
					onPress={() => onCoupon(null)}
					testID="booking-coupon-none">
					<Text {...localeTextProps(i18n.locale, styles.none)}>{i18n.t("Booking.coupon.none")}</Text>
				</CouponOption>
			</View>
			{hasError ? <FieldError>{i18n.t("Booking.coupon.choose")}</FieldError> : null}
		</Block>
	);
}

/**
 * 予約の詳細のカードに書く、予約に付いているクーポン。キャンセルした予約など、使う機会の無いものは空。
 *
 * #2236 【設計】来店日の期間は書かない。日時は決まっており、期間の外になった場合は利用できないことだけを伝える。
 */
export function attachedCouponFact(coupon: AttachedCoupon | null | undefined, format: BookingFormat): Fact[] {
	if (!coupon) return [];
	const { state, reason } = coupon;
	const isOutOfPeriod = state !== "used" && reason === "out_of_period";
	if (state !== "reserved" && state !== "used" && !isOutOfPeriod) return [];
	const { headline, name, terms } = couponText(coupon, format);
	const t = (key: string) => i18n.t(`Booking.coupon.${key}`);
	const note = isOutOfPeriod
		? t("outOfPeriod")
		: state === "used"
			? t("used")
			: [terms, t("attachedNote")].filter(Boolean).join(t("termSeparator"));
	return [
		{
			label: t("title"),
			value: headline,
			note: [name, note].filter(Boolean).join("\n"),
			isBold: true,
			testID: "booking-coupon",
		},
	];
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		card: { paddingHorizontal: 14, borderRadius: 16, borderWidth: 1, borderColor: c.borderFaint },
		cardError: { borderColor: c.dangerEmphasis },
		sheet: { paddingHorizontal: 16 },
		lines: { gap: 2 },
		headline: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimary },
		headlineLarge: { fontSize: 17, lineHeight: 24 },
		name: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		none: { fontSize: 15, lineHeight: 22, color: c.textPrimary },
		pressed: { opacity: 0.6 },
		option: { flexDirection: "row", gap: 12, minHeight: 50, paddingVertical: 14 },
		optionLine: { borderBottomWidth: 1, borderBottomColor: c.borderFaint },
		optionText: { flex: 1 },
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
