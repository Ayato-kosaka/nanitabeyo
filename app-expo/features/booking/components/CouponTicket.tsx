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
 * クーポンの券。左に種別（「クーポン」）、右に受け取れる内容と、利用の条件・期限を書く。
 *
 * #2404 【設計】内容だけの 1 行では、クーポンであることが伝わらない。必要な会計額と期限は、省略せずに表示する。
 * 幅が足りない場合は、条件と期限の間だけで改行する。押す操作は、置く側が持つ。
 */
export function CouponTicket({
	headline,
	notes,
	more,
}: {
	headline: string;
	/** 条件と期限 */
	notes: readonly string[];
	/** 「ほか1件」 */
	more?: string;
}) {
	const themed = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const [size, setSize] = useState<LayoutRectangle | null>(null);
	const [stubWidth, setStubWidth] = useState(0);
	const isRtl = isRtlLocale(i18n.locale);
	return (
		<View {...withWritingDirection(isRtl ? "rtl" : "ltr", styles.ticket)}>
			<View
				style={[StyleSheet.absoluteFill, isRtl && styles.mirrored]}
				pointerEvents="none"
				onLayout={({ nativeEvent }) => setSize(nativeEvent.layout)}>
				{size && stubWidth > 0 ? (
					<Shape width={size.width} height={size.height} edge={stubWidth} tint={colors.couponTint} />
				) : null}
			</View>
			<View style={styles.stub} onLayout={({ nativeEvent }) => setStubWidth(nativeEvent.layout.width)}>
				<TicketPercent size={15} color={FixedColors.onCoupon} strokeWidth={2.25} />
				<Text style={styles.kind}>{i18n.t("Booking.coupon.title")}</Text>
			</View>
			<View style={styles.body}>
				<View style={styles.headlineRow}>
					<ProseText {...localeTextProps(i18n.locale, themed.headline)} numberOfLines={2}>
						{headline}
					</ProseText>
					{more ? <Text style={[styles.note, styles.more, themed.muted]}>{more}</Text> : null}
				</View>
				<View style={styles.notes}>
					{notes.map((note, index) => (
						<Text key={note} {...localeTextProps(i18n.locale, [styles.note, themed.muted])}>
							{note}
							{index < notes.length - 1 ? i18n.t("Booking.coupon.termSeparator") : null}
						</Text>
					))}
				</View>
			</View>
			{/* View で包まないと、ブラウザーでは絶対配置の券の形の下に隠れる */}
			<View>
				<ForwardIcon size={14} color={colors.textSecondaryAlt} />
			</View>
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
				strokeWidth={1.5}
				strokeDasharray="3 3"
			/>
		</Svg>
	);
}

const styles = StyleSheet.create({
	ticket: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 48, paddingEnd: 10 },
	mirrored: { transform: [{ scaleX: -1 }] },
	stub: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "center",
		gap: 4,
		minWidth: 88,
		maxWidth: 120,
		paddingHorizontal: 8,
	},
	kind: { flexShrink: 1, fontSize: 12, lineHeight: 16, fontWeight: "700", color: FixedColors.onCoupon },
	body: { flex: 1, paddingVertical: 6, paddingStart: 6 },
	headlineRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
	notes: { flexDirection: "row", flexWrap: "wrap" },
	note: { fontSize: 11, lineHeight: 16 },
	more: { flexShrink: 0 },
});

const createStyles = (c: Palette) =>
	StyleSheet.create({
		headline: { flexShrink: 1, fontSize: 15, lineHeight: 21, fontWeight: "700", color: c.textPrimaryAlt },
		muted: { color: c.textSecondaryAlt },
	});
