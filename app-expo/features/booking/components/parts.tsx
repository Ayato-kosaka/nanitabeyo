import { Check, CircleCheck, type LucideIcon } from "lucide-react-native";
import React, { type ReactNode } from "react";
import {
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
	type LayoutChangeEvent,
	type StyleProp,
	type TextInputProps,
	type ViewStyle,
} from "react-native";
import { ProseText } from "@/components/BalancedText";
import { Card } from "@/components/Card";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/**
 * #2236 予約の画面だけで使う小さな部品。
 *
 * 【設計】検索画面（`app/[locale]/(tabs)/search/index.tsx`）と同じ様式にそろえる。
 * 見出しはブランド色のアイコンと太字、必須は右端の表示、選択中は黒い枠とチェック、入力欄は白地に角丸。
 * 強調する色は各画面の主ボタン 1 つだけに使う（docs/design-guidelines.md §1）。
 */

/** 選択中を示すチェック。`SelectableChip`・`SelectableGridItem` と同じ形 */
export function CheckBadge({ size = 16 }: { size?: 16 | 20 }) {
	return (
		<View style={[fixed.badge, { width: size, height: size, borderRadius: size / 2 }]} pointerEvents="none">
			<Check size={size === 16 ? 10 : 12} color={FixedColors.checkMark} strokeWidth={3} />
		</View>
	);
}

/** either は、同じ表示のある項目のどれか 1 つを入力すればよい */
type Requirement = "required" | "either";
export function Required({ value }: { value: Requirement }) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.required}>
			<Text style={styles.requiredText}>{i18n.t(`Booking.${value === "either" ? "requiredEither" : "required"}`)}</Text>
		</View>
	);
}

/** 入力欄・選択肢の下に出す、直すべき内容 */
export function FieldError({ children }: { children: string }) {
	const styles = useThemedStyles(createStyles);
	return (
		<ProseText style={styles.fieldError} accessibilityLiveRegion="polite" accessibilityRole="alert">
			{children}
		</ProseText>
	);
}

/** 1 まとまり。見出しは消さない */
export function Block({
	icon: Icon,
	title,
	aside,
	note,
	children,
	onLayout,
	testID,
}: {
	icon?: LucideIcon;
	title: string;
	/** 見出しの右端に置く補足、または操作 */
	aside?: ReactNode;
	/** 見出しの直下に書く説明 */
	note?: string;
	children: ReactNode;
	onLayout?: (event: LayoutChangeEvent) => void;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { locale } = useLocale();
	return (
		<View style={styles.block} onLayout={onLayout} testID={testID}>
			<View style={styles.blockHeader}>
				{Icon ? <Icon size={20} color={colors.brand} /> : null}
				<Text {...localeTextProps(locale, styles.blockTitle)} accessibilityRole="header">
					{title}
				</Text>
				{typeof aside === "string" ? <Text style={styles.aside}>{aside}</Text> : aside}
			</View>
			{note ? <ProseText {...localeTextProps(locale, styles.blockNote)}>{note}</ProseText> : null}
			{children}
		</View>
	);
}

/** 予約の内容をまとめるカード。店舗詳細のカードと同じ形 */
export function Panel({ children, testID }: { children: ReactNode; testID?: string }) {
	return (
		// Card は外側に 16 の余白を持つ。画面の余白と二重にならないように打ち消す
		<View style={fixed.panel}>
			<Card style={fixed.panelBody} testID={testID}>
				{children}
			</Card>
		</View>
	);
}

/** 押すと決まる・選べるもの。検索画面のチップと同じ見た目で、押せる高さを 44 にする */
export function Chip({
	label,
	note,
	isNoteStrong,
	onPress,
	isSelected,
	isDisabled,
	role = "button",
	style,
	accessibilityLabel,
	onLayout,
	testID,
}: {
	label: string;
	note?: string | null;
	/** 「残りわずか」のように、選ぶ前に気づいてほしい補足 */
	isNoteStrong?: boolean;
	onPress: () => void;
	isSelected?: boolean;
	isDisabled?: boolean;
	role?: "button" | "radio" | "checkbox";
	style?: StyleProp<ViewStyle>;
	accessibilityLabel?: string;
	onLayout?: (event: LayoutChangeEvent) => void;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { selectionChanged } = useHaptics();
	return (
		<Pressable
			onPress={() => {
				selectionChanged();
				onPress();
			}}
			disabled={isDisabled}
			accessibilityRole={role}
			accessibilityState={{ disabled: isDisabled }}
			// react-native-web は accessibilityState.checked を DOM へ渡さない（SelectableChip と同じ対応）
			aria-checked={role === "button" ? undefined : Boolean(isSelected)}
			accessibilityLabel={accessibilityLabel ?? (note ? `${label} ${note}` : label)}
			onLayout={onLayout}
			testID={testID}
			style={({ pressed }) => [
				styles.chip,
				isSelected && styles.selected,
				isDisabled && styles.disabled,
				pressed && styles.pressed,
				style,
			]}>
			<Text style={[styles.chipLabel, isSelected && styles.chipLabelSelected]}>{label}</Text>
			{note ? <Text style={[styles.chipNote, isNoteStrong && styles.chipNoteStrong]}>{note}</Text> : null}
			{isSelected ? <CheckBadge /> : null}
		</Pressable>
	);
}

/** 目立たせない操作（電話・キャンセル・取り消し）。押せる高さは 44 */
export function TextLink({
	label,
	tone,
	onPress,
	testID,
}: {
	label: string;
	tone?: "danger";
	onPress: () => void;
	testID: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { lightImpact } = useHaptics();
	return (
		<Pressable
			onPress={() => {
				lightImpact();
				onPress();
			}}
			accessibilityRole="button"
			accessibilityLabel={label}
			style={({ pressed }) => [styles.link, pressed && styles.pressed]}
			testID={testID}>
			<Text style={[styles.linkText, tone === "danger" && styles.linkDanger]}>{label}</Text>
		</Pressable>
	);
}

/** 主ボタンの次に押す操作。白地に枠線 */
export function SecondaryButton({
	label,
	icon: Icon,
	onPress,
	isDisabled,
	tone = "plain",
	style,
	testID,
}: {
	label: string;
	icon?: LucideIcon;
	onPress: () => void;
	isDisabled?: boolean;
	/** danger は「取り消す」だけ。枠は付けず、文字だけ赤にする */
	tone?: "plain" | "danger";
	style?: StyleProp<ViewStyle>;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { lightImpact } = useHaptics();
	return (
		<Pressable
			onPress={() => {
				lightImpact();
				onPress();
			}}
			disabled={isDisabled}
			accessibilityRole="button"
			accessibilityState={{ disabled: isDisabled }}
			accessibilityLabel={label}
			testID={testID}
			style={({ pressed }) => [
				styles.secondary,
				tone === "danger" && styles.secondaryDanger,
				isDisabled && styles.disabled,
				pressed && styles.pressed,
				style,
			]}>
			{Icon ? <Icon size={18} color={colors.textPrimaryAlt} /> : null}
			<Text style={[styles.secondaryLabel, tone === "danger" && styles.dangerText]}>{label}</Text>
		</Pressable>
	);
}

/** 見出しの外に出す案内。warn（黄）は確認や対応が必要な場合、danger（赤）は失敗した場合、success は完了した場合に使う */
export function Notice({
	children,
	tone = "warn",
	testID,
}: {
	children: ReactNode;
	tone?: "warn" | "danger" | "success";
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const isDone = tone === "success";
	return (
		<View
			style={[styles.notice, tone === "danger" && styles.noticeDanger, isDone && styles.noticeDone]}
			accessibilityLiveRegion="polite"
			accessibilityRole={tone === "danger" ? "alert" : undefined}
			testID={testID}>
			{isDone ? <CircleCheck size={20} color={colors.textPrimaryAlt} /> : null}
			{typeof children === "string" ? (
				<ProseText style={[styles.noticeText, tone === "danger" && styles.dangerText, isDone && styles.noticeDoneText]}>
					{children}
				</ProseText>
			) : (
				children
			)}
		</View>
	);
}

export function Field({
	label,
	requirement,
	isOptional,
	error,
	hint,
	children,
	onLayout,
}: {
	label: string;
	requirement?: Requirement;
	isOptional?: boolean;
	error?: string | null;
	hint?: string | null;
	children: ReactNode;
	onLayout?: (event: LayoutChangeEvent) => void;
}) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.field} onLayout={onLayout}>
			<View style={styles.blockHeader}>
				<Text style={styles.fieldLabel}>{label}</Text>
				{requirement ? <Required value={requirement} /> : null}
				{isOptional ? <Text style={styles.aside}>{i18n.t("Booking.optional")}</Text> : null}
			</View>
			{children}
			{error ? <FieldError>{error}</FieldError> : null}
			{hint ? <ProseText style={styles.hint}>{hint}</ProseText> : null}
		</View>
	);
}

export function Input({ hasError, style, ...props }: TextInputProps & { hasError?: boolean }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	return (
		<TextInput
			placeholderTextColor={colors.textTertiary}
			{...props}
			style={[styles.input, props.multiline && styles.inputMultiline, hasError && styles.inputError, style]}
		/>
	);
}

/** 名前と中身の組。中身が無い行は渡さない */
export type Fact = {
	label: string;
	value: string;
	/** 値の下に添える補足 */
	note?: string;
	/** 補足の下に書く、来店した時に行うこと */
	todo?: string;
	/** 日時 */
	isStrong?: boolean;
	/** 店舗で提示する内容など、ほかの項目より目立たせるもの */
	isBold?: boolean;
	testID?: string;
};
export function Facts({ items }: { items: readonly Fact[] }) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	return (
		<View style={styles.facts}>
			{items.map(({ label, value, note, todo, isStrong, isBold, testID }) => (
				<View
					key={label}
					style={styles.fact}
					accessible
					accessibilityLabel={[label, value, note, todo].filter(Boolean).join(" ")}
					testID={testID}>
					<Text {...localeTextProps(locale, styles.factLabel)}>{label}</Text>
					<View style={styles.factBody}>
						<Text
							{...localeTextProps(locale, [
								styles.factValue,
								isStrong && styles.factStrong,
								isBold && styles.factBold,
							])}>
							{value}
						</Text>
						{note ? <ProseText {...localeTextProps(locale, styles.factNote)}>{note}</ProseText> : null}
						{todo ? <ProseText {...localeTextProps(locale, styles.factTodo)}>{todo}</ProseText> : null}
					</View>
				</View>
			))}
		</View>
	);
}

const fixed = StyleSheet.create({
	panel: { margin: -16 },
	panelBody: { gap: 20 },
	badge: {
		position: "absolute",
		top: -6,
		right: -6,
		alignItems: "center",
		justifyContent: "center",
		borderWidth: 1.5,
		borderColor: FixedColors.badgeBorder,
		backgroundColor: FixedColors.badgeBackground,
	},
});

const createStyles = (c: Palette) =>
	StyleSheet.create({
		block: { gap: 16 },
		blockHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
		blockTitle: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "700", color: c.textPrimary },
		// 見出しとの間隔を詰めて、見出しの説明であることを示す
		blockNote: { marginTop: -10, fontSize: 13, lineHeight: 19, color: c.textSecondary },
		aside: { fontSize: 13, color: c.textSecondary },
		required: { backgroundColor: c.dangerTint, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12 },
		requiredText: { fontSize: 10, fontWeight: "600", color: c.danger },
		chip: {
			minHeight: 44,
			minWidth: 44,
			alignItems: "center",
			justifyContent: "center",
			paddingHorizontal: 14,
			paddingVertical: 4,
			borderRadius: 24,
			borderWidth: 2,
			borderColor: c.border,
			backgroundColor: c.surfaceMuted,
			overflow: "visible",
		},
		selected: { borderColor: c.borderContrast, backgroundColor: c.surfaceSelected },
		chipLabel: { fontSize: 14, lineHeight: 19, fontWeight: "600", color: c.textStrong },
		chipLabelSelected: { fontWeight: "800" },
		chipNote: { fontSize: 10, lineHeight: 13, color: c.textSecondary },
		chipNoteStrong: { fontWeight: "600", color: c.warningText },
		pressed: { opacity: 0.6 },
		// 文字の幅だけを押せる範囲にする
		link: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
		linkText: { fontSize: 13, lineHeight: 19, color: c.textSecondary, textDecorationLine: "underline" },
		linkDanger: { color: c.dangerEmphasis },
		disabled: { opacity: 0.5 },
		secondary: {
			minHeight: 44,
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "center",
			gap: 8,
			paddingHorizontal: 16,
			paddingVertical: 8,
			borderRadius: 8,
			borderWidth: 1,
			borderColor: c.border,
			backgroundColor: c.surface,
		},
		secondaryDanger: { borderColor: "transparent", backgroundColor: "transparent" },
		secondaryLabel: { flexShrink: 1, fontSize: 15, fontWeight: "600", color: c.textPrimaryAlt, textAlign: "center" },
		dangerText: { color: c.dangerEmphasis },
		notice: { gap: 10, padding: 14, borderRadius: 16, backgroundColor: c.warningTint },
		noticeDanger: { backgroundColor: c.dangerTintSoft },
		noticeDone: { flexDirection: "row", backgroundColor: c.surfaceSubtle },
		noticeDoneText: { flex: 1, color: c.textPrimaryAlt },
		noticeText: { fontSize: 14, lineHeight: 21, color: c.warningText },
		field: { gap: 8 },
		fieldLabel: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "700", color: c.textPrimary },
		fieldError: { fontSize: 13, lineHeight: 19, fontWeight: "600", color: c.dangerEmphasis },
		hint: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		input: {
			minHeight: 52,
			paddingHorizontal: 16,
			paddingVertical: 12,
			borderRadius: 16,
			borderWidth: 1,
			borderColor: c.border,
			backgroundColor: c.surface,
			// 16 未満だと、iOS のブラウザが入力のたびに画面を拡大する
			fontSize: 16,
			color: c.textPrimaryAlt,
		},
		inputMultiline: { minHeight: 88, textAlignVertical: "top" },
		inputError: { borderWidth: 2, borderColor: c.dangerEmphasis },
		facts: { gap: 10 },
		fact: { flexDirection: "row", gap: 12 },
		factLabel: { width: 88, fontSize: 13, lineHeight: 22, color: c.textSecondary },
		factBody: { flex: 1, gap: 2 },
		factValue: { fontSize: 15, lineHeight: 22, color: c.textPrimaryAlt },
		factStrong: { fontSize: 17, lineHeight: 24, fontWeight: "700" },
		factBold: { fontWeight: "600" },
		factNote: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		factTodo: { fontSize: 13, lineHeight: 19, color: c.textPrimaryAlt },
	});
