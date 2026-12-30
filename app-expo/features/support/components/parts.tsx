import { Image } from "expo-image";
import { BarChart3, Camera, MapPin, type LucideIcon } from "lucide-react-native";
import React, { useMemo, type ReactNode } from "react";
import { StyleSheet, Text, View, type StyleProp, type TextProps, type TextStyle, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";
import { getCacheKeyForImage } from "@/lib/image";
import { isRtlLocale } from "@/lib/rtlLocales";

/** 応援の画面だけで使う小さな部品。どれも面・枠・影を持たず、画面の地に直接置く */

/** 言語の向きにそろえた文字。大きさは、ここの 4 段階だけを使う */
export function Txt({
	tone = "body",
	isEnd,
	style,
	...props
}: TextProps & {
	tone?: "large" | "strong" | "body" | "note";
	/** 行の終わりの側へ寄せる（金額・人数） */
	isEnd?: boolean;
	style?: StyleProp<TextStyle>;
}) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	if (isEnd) {
		return <Text {...props} style={[styles[tone], { textAlign: isRtlLocale(locale) ? "left" : "right" }, style]} />;
	}
	return <Text {...props} {...localeTextProps(locale, [styles[tone], style])} />;
}

/** 店舗の料理の写真。投稿の無い店舗では、写真の場所を灰色の面のままにする */
export function DishPhoto({ url, style }: { url: string | null; style?: StyleProp<ViewStyle> }) {
	const styles = useThemedStyles(createStyles);
	const source = useMemo(() => (url ? { uri: url, cacheKey: getCacheKeyForImage(url) } : null), [url]);
	return (
		<View style={[styles.photo, style]} testID="dish-media-visual">
			{/* 店舗名が隣にあるため、読み上げでは飾りとして扱う */}
			{source ? (
				<Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" transition={100} alt="" />
			) : null}
		</View>
	);
}

/** 左に縦長の写真、右に店舗名と補足 */
export function StoreRow({ photoUrl, name, children }: { photoUrl: string | null; name: string; children: ReactNode }) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.storeRow}>
			<DishPhoto url={photoUrl} style={styles.storePhoto} />
			<View style={styles.storeText}>
				<Txt tone="strong" numberOfLines={2}>
					{name}
				</Txt>
				{children}
			</View>
		</View>
	);
}

/** 名前と値の行。値は行の終わりにそろえる */
export function FactRow({
	label,
	value,
	isTotal,
	testID,
}: {
	label: string;
	value: string;
	isTotal?: boolean;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	return (
		<View
			style={[styles.fact, isTotal && styles.factTotal]}
			accessible
			accessibilityLabel={`${label} ${value}`}
			testID={testID}>
			<Txt tone={isTotal ? "strong" : "body"} style={[styles.factLabel, !isTotal && styles.factLabelMuted]}>
				{label}
			</Txt>
			<Txt tone={isTotal ? "strong" : "body"} isEnd>
				{value}
			</Txt>
		</View>
	);
}

const HOW: readonly { icon: LucideIcon; key: "howReward" | "howCount" | "howShare" }[] = [
	{ icon: Camera, key: "howReward" },
	{ icon: MapPin, key: "howCount" },
	{ icon: BarChart3, key: "howShare" },
];

/** 応援と報酬の仕組み。店舗詳細のシートと、まだ応援の無い「店舗を応援する」で同じものを使う */
export function SupportHow() {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	return (
		<View style={styles.how} testID="support-how">
			{HOW.map(({ icon: Icon, key }) => (
				<View key={key} style={styles.howRow}>
					<Icon size={20} color={colors.textSecondary} style={styles.howIcon} />
					<Txt style={styles.howText}>{i18n.t(`Support.${key}`)}</Txt>
				</View>
			))}
		</View>
	);
}

/** 画面の下に固定する、主要な操作の置き場所 */
export function BottomArea({ children }: { children: ReactNode }) {
	const styles = useThemedStyles(createStyles);
	const insets = useSafeAreaInsets();
	return <View style={[styles.bottom, { paddingBottom: 12 + insets.bottom }]}>{children}</View>;
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		large: { fontSize: 22, lineHeight: 30, fontWeight: "700", color: c.textPrimaryAlt },
		strong: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		body: { fontSize: 14, lineHeight: 20, color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		photo: { overflow: "hidden", backgroundColor: c.surfaceSubtle },
		storeRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
		storePhoto: { width: 48, height: 64, borderRadius: 8 },
		storeText: { flex: 1, gap: 2 },
		fact: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 36 },
		factTotal: { minHeight: 44, borderTopWidth: 1, borderTopColor: c.borderMuted },
		factLabel: { flex: 1 },
		factLabelMuted: { color: c.textSecondary },
		how: { gap: 14 },
		howRow: { flexDirection: "row", gap: 12 },
		howIcon: { marginTop: 1 },
		howText: { flex: 1, lineHeight: 21 },
		bottom: {
			gap: 8,
			paddingTop: 12,
			paddingHorizontal: 16,
			borderTopWidth: 1,
			borderTopColor: c.border,
			backgroundColor: c.surface,
		},
	});
