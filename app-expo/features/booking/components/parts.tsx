import type { LucideIcon } from "lucide-react-native";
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
import { type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/**
 * #2194 予約の画面だけで使う小さな部品。
 *
 * 赤は各画面の主ボタン 1 つだけ（docs/design-guidelines.md §1）。選んでいるものは黒い枠と太字で示す
 * （時刻・日・コース・席が同じ画面に並ぶので、全部を赤で示すと主ボタンが埋もれる）。
 */

/** 1 まとまり。見出しは消さない */
export function Block({
	title,
	aside,
	action,
	children,
	onLayout,
	testID,
}: {
	title: string;
	aside?: string;
	action?: ReactNode;
	children: ReactNode;
	onLayout?: (event: LayoutChangeEvent) => void;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	return (
		<View style={styles.block} onLayout={onLayout} testID={testID}>
			<View style={styles.blockHeader}>
				<View style={styles.blockTitleRow}>
					<Text {...localeTextProps(locale, styles.blockTitle)} accessibilityRole="header">
						{title}
					</Text>
					{aside ? <Text style={styles.aside}>{aside}</Text> : null}
				</View>
				{action}
			</View>
			{children}
		</View>
	);
}

/** 押すと決まる・選べるボタン */
export function Chip({
	label,
	note,
	onPress,
	isSelected,
	isDisabled,
	isOneLine,
	role = "button",
	style,
	accessibilityLabel,
	testID,
}: {
	label: string;
	note?: string | null;
	onPress: () => void;
	isSelected?: boolean;
	isDisabled?: boolean;
	/** 途中で改行しない */
	isOneLine?: boolean;
	role?: "button" | "radio" | "checkbox";
	style?: StyleProp<ViewStyle>;
	accessibilityLabel?: string;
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
			accessibilityState={role === "button" ? { disabled: isDisabled } : { checked: isSelected, disabled: isDisabled }}
			accessibilityLabel={accessibilityLabel ?? (note ? `${label} ${note}` : label)}
			testID={testID}
			style={({ pressed }) => [
				styles.chip,
				isSelected && styles.chipSelected,
				isDisabled && styles.chipDisabled,
				pressed && styles.pressed,
				style,
			]}>
			<Text
				numberOfLines={isOneLine ? 1 : undefined}
				style={[styles.chipLabel, isSelected && styles.chipLabelSelected, isDisabled && styles.chipLabelDisabled]}>
				{label}
			</Text>
			{note ? <Text style={[styles.chipNote, isDisabled && styles.chipLabelDisabled]}>{note}</Text> : null}
		</Pressable>
	);
}

/** 主ボタンの次に押してほしいもの。灰の地（赤は使わない） */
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
	/** danger は «取り消す» だけ。地は付けず、文字だけ赤にする */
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

export function Notice({
	children,
	tone = "warn",
	testID,
}: {
	children: ReactNode;
	tone?: "warn" | "danger";
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	return (
		<View
			style={[styles.notice, tone === "danger" && styles.noticeDanger]}
			accessibilityLiveRegion="polite"
			accessibilityRole={tone === "danger" ? "alert" : undefined}
			testID={testID}>
			{typeof children === "string" ? (
				<Text style={[styles.noticeText, tone === "danger" && styles.noticeDangerText]}>{children}</Text>
			) : (
				children
			)}
		</View>
	);
}

export function Field({
	label,
	isRequired,
	isOptional,
	error,
	hint,
	children,
	onLayout,
}: {
	label: string;
	isRequired?: boolean;
	isOptional?: boolean;
	error?: string | null;
	hint?: string | null;
	children: ReactNode;
	onLayout?: (event: LayoutChangeEvent) => void;
}) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.field} onLayout={onLayout}>
			<View style={styles.blockTitleRow}>
				<Text style={styles.fieldLabel}>{label}</Text>
				{isRequired ? <Text style={styles.required}>{i18n.t("Booking.required")}</Text> : null}
				{isOptional ? <Text style={styles.aside}>{i18n.t("Booking.optional")}</Text> : null}
			</View>
			{children}
			{error ? (
				<Text style={styles.fieldError} accessibilityLiveRegion="polite" accessibilityRole="alert">
					{error}
				</Text>
			) : null}
			{hint ? <Text style={styles.hint}>{hint}</Text> : null}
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
export function Facts({ items }: { items: readonly { label: string; value: string; isStrong?: boolean }[] }) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	return (
		<View style={styles.facts}>
			{items.map(({ label, value, isStrong }) => (
				<View key={label} style={styles.fact} accessible accessibilityLabel={`${label} ${value}`}>
					<Text {...localeTextProps(locale, styles.factLabel)}>{label}</Text>
					<Text {...localeTextProps(locale, [styles.factValue, isStrong && styles.factStrong])}>{value}</Text>
				</View>
			))}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		block: { gap: 10 },
		blockHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
		blockTitleRow: { flexDirection: "row", alignItems: "baseline", flexShrink: 1, flexWrap: "wrap", gap: 8 },
		blockTitle: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		aside: { fontSize: 13, color: c.textSecondary },
		chip: {
			minHeight: 44,
			minWidth: 44,
			alignItems: "center",
			justifyContent: "center",
			paddingHorizontal: 14,
			paddingVertical: 4,
			borderRadius: 12,
			borderWidth: 1,
			borderColor: c.borderNeutral,
			backgroundColor: c.surface,
		},
		// 枠が太くなった分だけ中を詰め、選んでも文字が動かないようにする
		chipSelected: {
			borderWidth: 2,
			paddingHorizontal: 13,
			paddingVertical: 3,
			borderColor: c.borderContrast,
			backgroundColor: c.surfaceSubtle,
		},
		chipDisabled: { borderColor: c.divider, backgroundColor: c.surfaceSubtle },
		chipLabel: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: c.textPrimaryAlt },
		chipLabelSelected: { fontWeight: "700" },
		chipLabelDisabled: { color: c.textSecondary, fontWeight: "400" },
		chipNote: { fontSize: 11, lineHeight: 15, color: c.textSecondary },
		pressed: { opacity: 0.6 },
		disabled: { opacity: 0.5 },
		secondary: {
			minHeight: 48,
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "center",
			gap: 8,
			paddingHorizontal: 16,
			paddingVertical: 8,
			borderRadius: 12,
			backgroundColor: c.surfaceSubtle,
		},
		secondaryDanger: { backgroundColor: "transparent" },
		secondaryLabel: { flexShrink: 1, fontSize: 15, fontWeight: "600", color: c.textPrimaryAlt, textAlign: "center" },
		dangerText: { color: c.dangerEmphasis },
		notice: { gap: 10, padding: 14, borderRadius: 12, backgroundColor: c.warningTint },
		noticeDanger: { backgroundColor: c.dangerTintSoft },
		noticeText: { fontSize: 14, lineHeight: 21, color: c.warningText },
		noticeDangerText: { color: c.dangerEmphasis },
		field: { gap: 6 },
		fieldLabel: { fontSize: 14, fontWeight: "700", color: c.textPrimaryAlt },
		required: { fontSize: 12, fontWeight: "700", color: c.dangerEmphasis },
		fieldError: { fontSize: 13, fontWeight: "600", color: c.dangerEmphasis },
		hint: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		input: {
			minHeight: 48,
			paddingHorizontal: 12,
			paddingVertical: 10,
			borderRadius: 8,
			borderWidth: 1,
			borderColor: c.trackMuted,
			// 16 未満だと、iOS のブラウザが入力のたびに画面を拡大する
			fontSize: 16,
			color: c.textPrimaryAlt,
		},
		inputMultiline: { minHeight: 88, textAlignVertical: "top" },
		inputError: { borderWidth: 2, borderColor: c.dangerEmphasis },
		facts: { gap: 10 },
		fact: { flexDirection: "row", gap: 12 },
		factLabel: { width: 92, fontSize: 13, lineHeight: 22, color: c.textSecondary },
		factValue: { flex: 1, fontSize: 15, lineHeight: 22, color: c.textPrimaryAlt },
		factStrong: { fontSize: 17, fontWeight: "700" },
	});
