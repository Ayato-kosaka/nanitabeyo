import { Image } from "expo-image";
import React, { useMemo, type ReactNode } from "react";
import { StyleSheet, Text, View, type StyleProp, type TextProps, type TextStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DeletedMediaTombstone } from "@/components/DeletedMediaTombstone";
import { PrimaryButton } from "@/components/PrimaryButton";
import { RowDivider } from "@/components/Section";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useLocale } from "@/hooks/useLocale";
import { getCacheKeyForImage } from "@/lib/image";
import { isRtlLocale } from "@/lib/rtlLocales";

/** 報酬の画面だけで使う小さな部品。どれも面・枠・影を持たず、区画（Section）の中に直接置く */

type Tone = "strong" | "body" | "note";

/** 言語の向きにそろえた文字。大きさは、ここの 4 段階だけを使う */
export function Txt({
	tone = "body",
	isEnd,
	style,
	...props
}: TextProps & {
	tone?: Tone | "amount";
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

/** 名前と値の行。2 行目からは、間に罫線を引く */
export function FactRows({ items }: { items: readonly { label: string; value: string }[] }) {
	const styles = useThemedStyles(createStyles);
	return (
		<>
			{items.map(({ label, value }, index) => (
				<React.Fragment key={label}>
					{index > 0 ? <RowDivider /> : null}
					<View style={styles.fact} accessible accessibilityLabel={`${label} ${value}`}>
						<Txt style={styles.factLabel}>{label}</Txt>
						<Txt isEnd style={styles.factValue}>
							{value}
						</Txt>
					</View>
				</React.Fragment>
			))}
		</>
	);
}

/** 罫線だけの表。1 列目は左、ほかの列は右に寄せる */
export function DataTable({
	head,
	rows,
	total,
	testID,
}: {
	head: readonly string[];
	/** note は、1 列目の下に小さく添える */
	rows: readonly { cells: readonly string[]; note?: string }[];
	total?: readonly string[];
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const line = (cells: readonly string[], tone: Tone, note?: string) =>
		cells.map((cell, index) =>
			index === 0 ? (
				<View key="name" style={cells.length > 3 ? styles.cellNameOfFour : styles.cellName}>
					<Txt tone={tone}>{cell}</Txt>
					{note ? <Txt tone="note">{note}</Txt> : null}
				</View>
			) : (
				<Txt key={index} tone={tone} isEnd style={styles.cell}>
					{cell}
				</Txt>
			),
		);
	return (
		<View testID={testID}>
			<View style={[styles.line, styles.lineHead]}>{line(head, "note")}</View>
			{rows.map(({ cells, note }, index) => (
				<View
					key={cells[0]}
					// 最後の行の下には、罫線を引かない（区画の罫線と 2 本並ぶため）
					style={[styles.line, !total && index === rows.length - 1 && styles.lineLast]}
					accessible
					accessibilityLabel={cells.join(" ")}>
					{line(cells, "body", note)}
				</View>
			))}
			{total ? (
				<View style={[styles.line, styles.lineLast]} accessible accessibilityLabel={total.join(" ")}>
					{line(total, "strong")}
				</View>
			) : null}
		</View>
	);
}

/** 左に縦長の写真、右に題名と補足 */
export function PhotoRow({
	thumbnailUrl,
	title,
	children,
}: {
	thumbnailUrl: string | null;
	title: string;
	children: ReactNode;
}) {
	const styles = useThemedStyles(createStyles);
	const source = useMemo(
		() => (thumbnailUrl ? { uri: thumbnailUrl, cacheKey: getCacheKeyForImage(thumbnailUrl) } : null),
		[thumbnailUrl],
	);
	return (
		<View style={styles.photoRow}>
			<View style={styles.photo} testID="dish-media-visual">
				{source ? (
					// 題名が隣にあるため、読み上げでは飾りとして扱う
					<Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" transition={100} alt="" />
				) : (
					<DeletedMediaTombstone variant="pin" style={StyleSheet.absoluteFill} />
				)}
			</View>
			<View style={styles.photoText}>
				<Txt tone="strong" numberOfLines={2}>
					{title}
				</Txt>
				{children}
			</View>
		</View>
	);
}

/** 画面の下に固定する、主要な操作 */
export function BottomAction(props: { label: string; onPress: () => void; isBusy?: boolean; testID: string }) {
	const styles = useThemedStyles(createStyles);
	const insets = useSafeAreaInsets();
	return (
		<View style={[styles.bottom, { paddingBottom: 12 + insets.bottom }]}>
			<PrimaryButton
				label={props.label}
				onPress={props.onPress}
				loading={props.isBusy}
				style={styles.bottomButton}
				testID={props.testID}
			/>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		amount: { fontSize: 22, lineHeight: 30, fontWeight: "700", color: c.textPrimaryAlt },
		strong: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		body: { fontSize: 14, lineHeight: 20, color: c.textPrimaryAlt },
		note: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
		fact: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
		factLabel: { flexShrink: 0, maxWidth: "50%", color: c.textSecondary },
		factValue: { flex: 1 },
		line: {
			flexDirection: "row",
			alignItems: "center",
			gap: 8,
			minHeight: 44,
			paddingVertical: 10,
			borderBottomWidth: 1,
			borderBottomColor: c.borderMuted,
		},
		lineHead: { minHeight: 0, paddingTop: 0, paddingBottom: 8, alignItems: "flex-end" },
		lineLast: { minHeight: 0, borderBottomWidth: 0, paddingBottom: 0 },
		cellName: { flex: 1.2 },
		cellNameOfFour: { flex: 1.5 },
		cell: { flex: 1 },
		photoRow: { flexDirection: "row", alignItems: "center", gap: 12 },
		photo: { width: 48, height: 64, borderRadius: 8, overflow: "hidden", backgroundColor: c.surfaceSubtle },
		photoText: { flex: 1, gap: 2 },
		bottom: { paddingTop: 12, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.surface },
		bottomButton: { marginHorizontal: 16 },
	});
