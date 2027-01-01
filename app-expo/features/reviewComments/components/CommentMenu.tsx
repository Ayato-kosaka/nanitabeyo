import { Ban, Flag, Trash2, type LucideIcon } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, TouchableOpacity } from "react-native";

import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps, withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import { useLocale } from "@/hooks/useLocale";
import { useSheetBottomPadding } from "@/hooks/useSheetBottomPadding";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

export type CommentMenuActions = {
	report?: { label: string; onPress: () => void };
	onBlock?: () => void;
	onDelete?: () => void;
};

/**
 * コメントとレビューの「…」。見た目は、投稿の「…」（DishMediaMoreMenu）と同じにする。
 * コメントの画面（Modal）の中に描く。Modal を重ねると、iOS では閉じる途中に次の確認を開けない。
 */
export function CommentMenu({
	title,
	actions,
	onClose,
}: {
	title: string;
	actions: CommentMenuActions;
	onClose: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { locale } = useLocale();
	const paddingBottom = useSheetBottomPadding(32);

	const row = (Icon: LucideIcon, label: string, testID: string, onPress?: () => void, isDanger = false) =>
		onPress ? (
			<TouchableOpacity
				style={styles.row}
				onPress={() => {
					onClose();
					onPress();
				}}
				accessibilityRole="button"
				testID={testID}>
				<Icon size={20} color={isDanger ? colors.danger : colors.textPrimaryAlt} />
				<Text {...localeTextProps(locale, [styles.rowText, isDanger && styles.danger])}>{label}</Text>
			</TouchableOpacity>
		) : null;

	return (
		<Pressable style={styles.backdrop} onPress={onClose}>
			{/* シートの余白を押しても閉じない */}
			<Pressable
				{...withWritingDirection(isRtlLocale(locale) ? "rtl" : "ltr", [styles.sheet, { paddingBottom }])}
				onPress={() => {}}
				testID="review-comment-menu">
				<Text {...localeTextProps(locale, styles.title)}>{title}</Text>
				{row(Flag, actions.report?.label ?? "", "review-comment-menu-report", actions.report?.onPress)}
				{row(Ban, i18n.t("UserBlock.action"), "review-comment-menu-block", actions.onBlock)}
				{row(Trash2, i18n.t("ReviewComments.delete"), "review-comment-menu-delete", actions.onDelete, true)}
				<TouchableOpacity
					style={styles.cancel}
					onPress={onClose}
					accessibilityRole="button"
					testID="review-comment-menu-cancel">
					<Text style={styles.cancelText}>{i18n.t("Common.cancel")}</Text>
				</TouchableOpacity>
			</Pressable>
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		backdrop: {
			...StyleSheet.absoluteFillObject,
			justifyContent: "flex-end",
			backgroundColor: "rgba(0,0,0,0.5)",
		},
		sheet: {
			paddingHorizontal: 20,
			paddingTop: 16,
			borderTopLeftRadius: 16,
			borderTopRightRadius: 16,
			backgroundColor: c.surface,
		},
		title: { marginBottom: 8, fontSize: 14, fontWeight: "600", color: c.textSecondary },
		row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14 },
		rowText: { flexShrink: 1, fontSize: 16, fontWeight: "500", color: c.textPrimaryAlt },
		danger: { color: c.danger },
		cancel: {
			alignItems: "center",
			paddingVertical: 14,
			borderTopWidth: StyleSheet.hairlineWidth,
			borderTopColor: c.borderMuted,
		},
		cancelText: { fontSize: 16, fontWeight: "500", color: c.textSecondary },
	});
