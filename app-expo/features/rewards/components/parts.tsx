import { Image } from "expo-image";
import { ChevronRight } from "lucide-react-native";
import React, { useMemo, type ReactNode } from "react";
import {
	Pressable,
	StyleSheet,
	Text,
	View,
	type StyleProp,
	type TextProps,
	type TextStyle,
	type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DeletedMediaTombstone } from "@/components/DeletedMediaTombstone";
import { RowDivider } from "@/components/Section";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useLocale } from "@/hooks/useLocale";
import { getCacheKeyForImage } from "@/lib/image";
import { isRtlLocale } from "@/lib/rtlLocales";

/** 応援と報酬の画面で使う小さな部品。どれも面・枠・影を持たず、画面の地か区画（Section）に直接置く */

type Tone = "strong" | "body" | "note";

/** 言語の向きにそろえた文字。大きさは、ここの 4 段階だけを使う */
export function Txt({
	tone = "body",
	isEnd,
	style,
	...props
}: TextProps & {
	tone?: Tone | "large";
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

export type Fact = {
	label: string;
	value: string;
	/** 合計の行。上に罫線を引き、太字にする */
	isTotal?: boolean;
	testID?: string;
};

/**
 * 名前と値の行。
 *
 * @param isCompact 続けて読む内訳。行の間の罫線と左右の余白を置かず、行を詰める
 */
export function FactRows({ items, isCompact = false }: { items: readonly Fact[]; isCompact?: boolean }) {
	const styles = useThemedStyles(createStyles);
	return (
		<>
			{items.map(({ label, value, isTotal = false, testID }, index) => {
				const tone = isTotal ? "strong" : "body";
				return (
					<React.Fragment key={label}>
						{index > 0 && !isCompact ? <RowDivider /> : null}
						<View
							style={[styles.fact, isCompact ? styles.factCompact : styles.factInset, isTotal && styles.factTotal]}
							accessible
							accessibilityLabel={`${label} ${value}`}
							testID={testID}>
							<Txt
								tone={tone}
								style={[isCompact ? styles.factLabelCompact : styles.factLabel, !isTotal && styles.factLabelMuted]}>
								{label}
							</Txt>
							<Txt tone={tone} isEnd style={isCompact ? undefined : styles.factValue}>
								{value}
							</Txt>
						</View>
					</React.Fragment>
				);
			})}
		</>
	);
}

/** 罫線だけの表。1 列目は左、ほかの列は右に寄せる */
export function DataTable({
	head,
	rows,
	total,
	mainColumn,
	testID,
}: {
	head: readonly string[];
	/** note は、1 列目の下に小さく添える */
	rows: readonly { cells: readonly string[]; note?: string }[];
	total?: readonly string[];
	/** 太字にする列。比べる 2 つの値のうち、先に読む方を示す */
	mainColumn?: number;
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
				<Txt key={index} tone={tone === "body" && index === mainColumn ? "strong" : tone} isEnd style={styles.cell}>
					{cell}
				</Txt>
			),
		);
	/** 読み上げでは、値の前に列の名前を付ける */
	const read = (cells: readonly string[]) =>
		cells.map((cell, index) => (index > 0 && cell ? `${head[index]} ${cell}` : cell)).join(" ");
	return (
		<View testID={testID}>
			<View style={[styles.line, styles.lineHead]}>{line(head, "note")}</View>
			{rows.map(({ cells, note }, index) => (
				<View
					key={cells[0]}
					// 最後の行の下には、罫線を引かない（区画の罫線と 2 本並ぶため）
					style={[styles.line, !total && index === rows.length - 1 && styles.lineLast]}
					accessible
					accessibilityLabel={read(cells)}>
					{line(cells, "body", note)}
				</View>
			))}
			{total ? (
				<View style={[styles.line, styles.lineLast]} accessible accessibilityLabel={read(total)}>
					{line(total, "strong")}
				</View>
			) : null}
		</View>
	);
}

/**
 * 料理の写真。
 *
 * @param isDeleted 写真が無い理由が、投稿の削除か。投稿の無い店舗では、灰色の面のままにする
 */
export function DishPhoto({
	url,
	isDeleted = false,
	style,
}: {
	url: string | null;
	isDeleted?: boolean;
	style?: StyleProp<ViewStyle>;
}) {
	const styles = useThemedStyles(createStyles);
	const source = useMemo(() => (url ? { uri: url, cacheKey: getCacheKeyForImage(url) } : null), [url]);
	return (
		<View style={[styles.dishPhoto, style]} testID="dish-media-visual">
			{source ? (
				// 名前が隣にあるため、読み上げでは飾りとして扱う
				<Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" transition={100} alt="" />
			) : isDeleted ? (
				<DeletedMediaTombstone variant="pin" style={StyleSheet.absoluteFill} />
			) : null}
		</View>
	);
}

/** 左に縦長の写真、右に題名と補足 */
export function PhotoRow({
	thumbnailUrl,
	isDeleted,
	title,
	children,
}: {
	thumbnailUrl: string | null;
	isDeleted?: boolean;
	title: string;
	children: ReactNode;
}) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.photoRow}>
			<DishPhoto url={thumbnailUrl} isDeleted={isDeleted} style={styles.photo} />
			<View style={styles.photoText}>
				<Txt tone="strong" numberOfLines={2}>
					{title}
				</Txt>
				{children}
			</View>
		</View>
	);
}

/** 店舗の一覧の 1 行。補足は 2 行まで。押せる行だけ、右端に記号を付ける */
export function StoreRow({
	thumbnailUrl,
	name,
	lines: [first, second],
	onPress,
	hasDivider = true,
	testID,
}: {
	thumbnailUrl: string | null;
	name: string;
	lines: readonly [first: string, second?: string];
	onPress?: () => void;
	hasDivider?: boolean;
	testID: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const rowStyle = [styles.storeRow, hasDivider && styles.divided];
	const accessibilityLabel = [name, first, second].filter(Boolean).join(" ");
	const content = (
		<View style={styles.storeContent}>
			<PhotoRow thumbnailUrl={thumbnailUrl} title={name}>
				<Txt>{first}</Txt>
				{second ? <Txt tone="note">{second}</Txt> : null}
			</PhotoRow>
		</View>
	);
	if (!onPress) {
		return (
			<View style={rowStyle} accessible accessibilityLabel={accessibilityLabel} testID={testID}>
				{content}
			</View>
		);
	}
	return (
		<Pressable
			onPress={onPress}
			accessibilityRole="link"
			accessibilityLabel={accessibilityLabel}
			style={({ pressed }) => [rowStyle, pressed && styles.pressed]}
			testID={testID}>
			{content}
			<ChevronRight size={20} color={colors.textTertiary} />
		</Pressable>
	);
}

/** 画面の下に固定する、主要な操作 */
export function BottomAction({
	problem,
	problemTestID,
	...button
}: {
	label: string;
	onPress: () => void;
	isBusy?: boolean;
	isDisabled?: boolean;
	/** 押せない理由、または押した後の失敗。ボタンの上に書く */
	problem?: string | null;
	problemTestID?: string;
	testID: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const insets = useSafeAreaInsets();
	return (
		<View style={[styles.bottom, { paddingBottom: 12 + insets.bottom }]}>
			{problem ? (
				<Txt tone="note" style={styles.problem} accessibilityLiveRegion="polite" testID={problemTestID}>
					{problem}
				</Txt>
			) : null}
			<SubmitButton
				{...button}
				// 押せない間は、食べたを記録と同じ灰色にする
				colors={button.isDisabled ? [colors.ctaBackgroundDisabled, colors.ctaBackgroundDisabled] : undefined}
			/>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		large: { fontSize: 22, lineHeight: 30, fontWeight: "700", color: c.textPrimaryAlt },
		strong: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		body: { fontSize: 14, lineHeight: 20, color: c.textPrimaryAlt },
		note: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
		fact: { flexDirection: "row", alignItems: "center", gap: 12 },
		factInset: { paddingHorizontal: 16, paddingVertical: 14 },
		factCompact: { minHeight: 36, paddingVertical: 4 },
		factTotal: { minHeight: 44, borderTopWidth: 1, borderTopColor: c.borderMuted },
		factLabel: { flexShrink: 0, maxWidth: "50%" },
		factLabelCompact: { flex: 1 },
		factLabelMuted: { color: c.textSecondary },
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
		dishPhoto: { overflow: "hidden", backgroundColor: c.surfaceSubtle },
		photoRow: { flexDirection: "row", alignItems: "center", gap: 12 },
		photo: { width: 48, height: 64, borderRadius: 8 },
		photoText: { flex: 1, gap: 2 },
		storeRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
		storeContent: { flex: 1 },
		divided: { borderBottomWidth: 1, borderBottomColor: c.borderMuted },
		pressed: { opacity: 0.6 },
		bottom: {
			gap: 8,
			paddingTop: 12,
			paddingHorizontal: 16,
			borderTopWidth: 1,
			borderTopColor: c.border,
			backgroundColor: c.surface,
		},
		problem: { color: c.dangerEmphasis },
	});
