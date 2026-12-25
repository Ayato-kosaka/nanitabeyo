import { TicketPercent } from "lucide-react-native";
import React, { useState } from "react";
import { type LayoutRectangle, StyleSheet, Text, View } from "react-native";
import Svg, { Line, Path } from "react-native-svg";
import { ProseText } from "@/components/BalancedText";
import { ForwardIcon } from "@/components/ForwardIcon";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps, withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

const RADIUS = 8;
/** 上下の半円の切り欠き */
const NOTCH = 5;

/**
 * クーポン券。左に種別（「クーポン」）、右に受け取れる内容と利用の条件を書く。
 *
 * #2234 / #2235 【設計】内容だけの 1 行では、クーポンであることが伝わらない。券の形・色・種別の語を、店舗提案と店舗詳細で同じにする。
 * 内容は 2 行まで表示する。押す操作は、置く側が持つ。
 */
export function CouponTicket({
	headline,
	note,
	more,
	isOnMedia = false,
	isPressable = true,
}: {
	headline: string;
	/** 利用の条件と期限 */
	note?: string | null;
	/** 「ほか1件」 */
	more?: string;
	/** 写真の上に置く。幅を内容に合わせ、色をテーマで変えない */
	isOnMedia?: boolean;
	/** 押せる場合だけ、右端に矢印を付ける */
	isPressable?: boolean;
}) {
	const themed = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const [size, setSize] = useState<LayoutRectangle | null>(null);
	const [stubWidth, setStubWidth] = useState(0);
	const isRtl = isRtlLocale(i18n.locale);
	const muted = isOnMedia ? styles.mutedOnMedia : themed.muted;
	return (
		<View {...withWritingDirection(isRtl ? "rtl" : "ltr", [styles.ticket, isOnMedia && styles.ticketOnMedia])}>
			<View
				style={[StyleSheet.absoluteFill, isRtl && styles.mirrored]}
				pointerEvents="none"
				onLayout={({ nativeEvent }) => setSize(nativeEvent.layout)}>
				{size && stubWidth > 0 ? (
					<Shape
						width={size.width}
						height={size.height}
						edge={stubWidth}
						tint={isOnMedia ? FixedColors.couponTintOnMedia : colors.couponTint}
					/>
				) : null}
			</View>
			<View
				style={[styles.stub, isOnMedia && styles.stubOnMedia]}
				onLayout={({ nativeEvent }) => setStubWidth(nativeEvent.layout.width)}>
				<TicketPercent size={isOnMedia ? 14 : 15} color={FixedColors.onCoupon} strokeWidth={2.25} />
				<Text style={styles.kind}>{i18n.t("Booking.coupon.title")}</Text>
			</View>
			<View style={[styles.body, isOnMedia && styles.bodyOnMedia]}>
				<View style={styles.headlineRow}>
					<ProseText
						{...localeTextProps(i18n.locale, [isOnMedia ? styles.headlineOnMedia : themed.headline, styles.shrink])}
						// 条件の行が無い場合は、その分をクーポン名に使う
						numberOfLines={note ? 2 : 3}>
						{headline}
					</ProseText>
					{more ? <Text style={[styles.note, muted]}>{more}</Text> : null}
				</View>
				{note ? (
					<ProseText {...localeTextProps(i18n.locale, [styles.note, muted])} numberOfLines={2}>
						{note}
					</ProseText>
				) : null}
			</View>
			{isPressable ? (
				// View で包まないと、ブラウザーでは絶対配置の券の形の下に隠れる
				<View>
					<ForwardIcon size={14} color={isOnMedia ? FixedColors.onCouponMuted : colors.textSecondaryAlt} />
				</View>
			) : null}
		</View>
	);
}

/** 券の形。左右の境（edge）に、上下の切り欠きと破線を置く */
function Shape({ width: w, height: h, edge: x, tint }: { width: number; height: number; edge: number; tint: string }) {
	const r = RADIUS;
	const n = NOTCH;
	return (
		<Svg width={w} height={h}>
			<Path
				fill={FixedColors.couponFill}
				d={`M${r} 0H${x - n}A${n} ${n} 0 0 0 ${x} ${n}V${h - n}A${n} ${n} 0 0 0 ${x - n} ${h}H${r}A${r} ${r} 0 0 1 0 ${h - r}V${r}A${r} ${r} 0 0 1 ${r} 0Z`}
			/>
			<Path
				fill={tint}
				d={`M${x} ${n}A${n} ${n} 0 0 0 ${x + n} 0H${w - r}A${r} ${r} 0 0 1 ${w} ${r}V${h - r}A${r} ${r} 0 0 1 ${w - r} ${h}H${x + n}A${n} ${n} 0 0 0 ${x} ${h - n}Z`}
			/>
			<Line
				x1={x}
				x2={x}
				y1={n + 2}
				y2={h - n - 2}
				stroke={FixedColors.couponDash}
				strokeWidth={1}
				strokeDasharray="3 3"
			/>
		</Svg>
	);
}

const styles = StyleSheet.create({
	ticket: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, paddingEnd: 10 },
	ticketOnMedia: { alignSelf: "flex-start", maxWidth: "100%", minHeight: 36, gap: 4, paddingEnd: 8 },
	mirrored: { transform: [{ scaleX: -1 }] },
	stub: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "center",
		gap: 4,
		minWidth: 88,
		paddingHorizontal: 10,
	},
	stubOnMedia: { minWidth: 0 },
	kind: { fontSize: 12, lineHeight: 16, fontWeight: "700", color: FixedColors.onCoupon },
	body: { flex: 1, paddingVertical: 5, paddingStart: 6 },
	bodyOnMedia: { flexGrow: 0, flexShrink: 1, flexBasis: "auto" },
	headlineRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
	shrink: { flexShrink: 1 },
	headlineOnMedia: { fontSize: 15, lineHeight: 21, fontWeight: "700", color: FixedColors.onCoupon },
	mutedOnMedia: { color: FixedColors.onCouponMuted },
	note: { fontSize: 11, lineHeight: 16 },
});

const createStyles = (c: Palette) =>
	StyleSheet.create({
		headline: { fontSize: 15, lineHeight: 21, fontWeight: "700", color: c.textPrimaryAlt },
		muted: { color: c.textSecondaryAlt },
	});
